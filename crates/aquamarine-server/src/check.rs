//! `aquamarine-server check`: checks the settings, the database, its
//! migrations, SMTP, the server's `/up` and the public address, and prints
//! one line for each. It exits 1 when any check fails, so an agent setting
//! up a server can run it as the last step. Secret settings are reported
//! only as "set" or "missing", and their values are removed from any error
//! text before it is printed.
use std::fmt::Write as _;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::process::ExitCode;
use std::time::Duration;

use sqlx::postgres::PgPoolOptions;

const USAGE: &str = "usage: aquamarine-server check

Reads the same settings as the server, then checks the database, its
migrations, SMTP, the server's /up and the public address. Exits 1 if any
check fails.";

const DOCS: &str = "/docs/self-hosting";
const TIMEOUT: Duration = Duration::from_secs(10);

/// Settings whose values are never printed.
const SECRETS: [&str; 7] = [
    "SECRET_KEY_BASE",
    "AQUAMARINE_ENCRYPTION_PRIMARY_KEY",
    "AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT",
    "AQUAMARINE_DATABASE_PASSWORD",
    "AQUAMARINE_GITHUB_CLIENT_SECRET",
    "AQUAMARINE_GOOGLE_CLIENT_SECRET",
    "AQUAMARINE_SMTP_PASSWORD",
];

#[derive(Debug, PartialEq)]
enum Status {
    Pass,
    Fail,
    Skip,
}

#[derive(Debug)]
struct Line {
    status: Status,
    name: String,
    detail: String,
    next: Option<String>,
}

impl Line {
    fn pass(name: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            status: Status::Pass,
            name: name.into(),
            detail: detail.into(),
            next: None,
        }
    }

    fn fail(name: impl Into<String>, detail: impl Into<String>, next: impl Into<String>) -> Self {
        Self {
            status: Status::Fail,
            name: name.into(),
            detail: detail.into(),
            next: Some(next.into()),
        }
    }

    fn skip(name: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            status: Status::Skip,
            name: name.into(),
            detail: detail.into(),
            next: None,
        }
    }

    fn failed(&self) -> bool {
        self.status == Status::Fail
    }

    /// The printed line, with every secret value in the detail replaced.
    fn render(&self, secrets: &Secrets) -> String {
        let label = match self.status {
            Status::Pass => "ok  ",
            Status::Fail => "FAIL",
            Status::Skip => "skip",
        };
        let mut text = format!("{label}  {}: {}", self.name, secrets.hide(&self.detail));
        if let Some(next) = &self.next {
            // Fixed text, so a secret that equals a common word can't be
            // guessed from which words turn into [hidden].
            let _ = write!(text, "\n      Next: {next}");
        }
        text
    }
}

/// The values of the secret settings, longest first, so that a value that
/// contains another is hidden whole.
struct Secrets(Vec<String>);

impl Secrets {
    fn from(var: &impl Fn(&str) -> Option<String>) -> Self {
        let mut values: Vec<String> = SECRETS.iter().filter_map(|name| var(name)).collect();
        if let Some(url) = var("DATABASE_URL") {
            if let Ok(parsed) = url::Url::parse(&url)
                && let Some(password) = parsed.password()
            {
                values.push(password.to_string());
                if let Ok(decoded) = percent_decode(password) {
                    values.push(decoded);
                }
            }
            values.push(url);
        }
        values.retain(|value| !value.is_empty());
        values.sort_by_key(|value| std::cmp::Reverse(value.len()));
        Self(values)
    }

    fn hide(&self, text: &str) -> String {
        self.0.iter().fold(text.to_string(), |text, value| {
            text.replace(value, "[hidden]")
        })
    }
}

fn percent_decode(text: &str) -> Result<String, std::string::FromUtf8Error> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = bytes
            .get(i + 1..i + 3)
            .and_then(|pair| std::str::from_utf8(pair).ok())
            .and_then(|pair| u8::from_str_radix(pair, 16).ok());
        match (bytes[i], hex) {
            (b'%', Some(byte)) => {
                out.push(byte);
                i += 3;
            }
            (byte, _) => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8(out)
}

/// Runs `check` with the arguments after the subcommand. Exits 1 when a
/// check fails, 2 on a usage error.
pub async fn main(mut args: impl Iterator<Item = String>) -> ExitCode {
    if let Some(arg) = args.next() {
        let help = arg == "--help" || arg == "-h";
        if help {
            println!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        eprintln!("unknown argument: {arg}\n\n{USAGE}");
        return ExitCode::from(2);
    }
    let _ = rustls::crypto::ring::default_provider().install_default();
    let var = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
    let secrets = Secrets::from(&var);
    let mut failed = 0;
    let mut total = 0;
    let mut print = |line: Line| {
        total += 1;
        if line.failed() {
            failed += 1;
        }
        println!("{}", line.render(&secrets));
    };

    for line in settings(&var) {
        print(line);
    }
    match crate::database_url(var) {
        Ok(url) => {
            let (connected, migrated) = database(&url).await;
            print(connected);
            print(migrated);
        }
        Err(_) => {
            print(Line::skip(
                "Database",
                "the database settings are incomplete",
            ));
            print(Line::skip(
                "Migrations",
                "the database settings are incomplete",
            ));
        }
    }
    print(blocking(move || smtp(&var)).await);
    let bind = var("AQUAMARINE_BIND").unwrap_or_else(|| "127.0.0.1:3000".into());
    print(match local_up(&bind) {
        Ok(url) => blocking(move || up("Server", &url, START_NEXT)).await,
        Err(line) => line,
    });
    let origin = crate::site::origin();
    print(match public_up(&origin) {
        Ok(url) => {
            // Plain http is allowed only for this machine, which has no proxy.
            let next = if url.starts_with("https:") {
                PROXY_NEXT
            } else {
                START_NEXT
            };
            blocking(move || up("Public address", &url, next)).await
        }
        Err(line) => line,
    });

    if failed == 0 {
        println!("\nAll {total} checks passed.");
        ExitCode::SUCCESS
    } else {
        let checks = if failed == 1 { "check" } else { "checks" };
        println!("\n{failed} {checks} failed. Fix the first one, then run check again.");
        ExitCode::FAILURE
    }
}

async fn blocking(probe: impl FnOnce() -> Line + Send + 'static) -> Line {
    tokio::task::spawn_blocking(probe)
        .await
        .unwrap_or_else(|_| Line::fail("Check", "a probe stopped early", "Run check again."))
}

fn production(var: &impl Fn(&str) -> Option<String>) -> bool {
    var("AQUAMARINE_ENV").as_deref() == Some("production")
}

/// The settings lines, from `var`. Outside production a missing key or
/// host falls back to a development value, as the server does.
fn settings(var: &impl Fn(&str) -> Option<String>) -> Vec<Line> {
    let production = production(var);
    let mut lines = vec![if production {
        Line::pass("AQUAMARINE_ENV", "production")
    } else {
        let env = var("AQUAMARINE_ENV").unwrap_or_else(|| "development".into());
        Line::pass(
            "AQUAMARINE_ENV",
            format!("{env}, so missing keys and host use development values"),
        )
    }];
    for name in &SECRETS[..3] {
        lines.push(match var(name) {
            Some(_) => Line::pass(*name, "set"),
            None if production => Line::fail(
                *name,
                "missing",
                "Copy it back from your backup of aquamarine.env. If this server has no data \
                 yet, run `aquamarine-server init` instead. New keys make stored data unreadable.",
            ),
            None => Line::pass(*name, "missing, using the development key"),
        });
    }
    lines.push(match crate::database_url(var) {
        Ok(_) => Line::pass("Database settings", "set"),
        Err(error) => Line::fail(
            "Database settings",
            error,
            "Set DATABASE_URL, or AQUAMARINE_DATABASE_HOST, AQUAMARINE_DATABASE_USER and \
             AQUAMARINE_DATABASE_PASSWORD.",
        ),
    });
    lines.push(match var("AQUAMARINE_HOST") {
        Some(host) => Line::pass("AQUAMARINE_HOST", host),
        None if production => Line::fail(
            "AQUAMARINE_HOST",
            "missing",
            "Add AQUAMARINE_HOST=<your domain> to aquamarine.env, then restart the server.",
        ),
        None => Line::pass("AQUAMARINE_HOST", "missing, using localhost"),
    });
    lines.push(sign_in(var, production));
    lines
}

fn sign_in(var: &impl Fn(&str) -> Option<String>, production: bool) -> Line {
    let mut methods = Vec::new();
    for (method, id, secret) in [
        (
            "GitHub",
            "AQUAMARINE_GITHUB_CLIENT_ID",
            "AQUAMARINE_GITHUB_CLIENT_SECRET",
        ),
        (
            "Google",
            "AQUAMARINE_GOOGLE_CLIENT_ID",
            "AQUAMARINE_GOOGLE_CLIENT_SECRET",
        ),
    ] {
        match (var(id).is_some(), var(secret).is_some()) {
            (true, true) => methods.push(method),
            (false, false) => {}
            (set, _) => {
                let (present, absent) = if set { (id, secret) } else { (secret, id) };
                return Line::fail(
                    "Sign-in",
                    format!("{present} is set but {absent} is missing"),
                    format!("Set both, or remove both. See Sign-in in {DOCS}."),
                );
            }
        }
    }
    if var("AQUAMARINE_SMTP_ADDRESS").is_some() {
        methods.push("emailed codes");
    }
    if !methods.is_empty() {
        Line::pass("Sign-in", methods.join(", "))
    } else if production {
        Line::fail(
            "Sign-in",
            "no sign-in method is set, so nobody can sign in",
            format!("Add the GitHub, Google or SMTP lines described under Sign-in in {DOCS}."),
        )
    } else {
        Line::pass("Sign-in", "none set, so sign-in codes are only logged")
    }
}

/// Connects once, then compares the migrations the database has run with
/// the ones this server has. Applies nothing.
async fn database(url: &str) -> (Line, Line) {
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .acquire_timeout(TIMEOUT)
        .connect(url)
        .await;
    let pool = match pool {
        Ok(pool) => pool,
        Err(error) => {
            return (
                Line::fail(
                    "Database",
                    format!("cannot connect: {error}"),
                    "Check that Postgres is running and that the database settings match it. \
                     With compose, `docker compose ps db` shows it.",
                ),
                Line::skip("Migrations", "the database could not be reached"),
            );
        }
    };
    let applied: Result<Vec<String>, sqlx::Error> =
        sqlx::query_scalar("SELECT version FROM schema_migrations")
            .fetch_all(&pool)
            .await;
    let applied = match applied {
        Ok(versions) => versions,
        Err(sqlx::Error::Database(error)) if error.code().as_deref() == Some("42P01") => Vec::new(),
        Err(error) => {
            return (
                Line::pass("Database", "connected"),
                Line::fail(
                    "Migrations",
                    format!("cannot read schema_migrations: {error}"),
                    "Check that the database user may read the server's tables.",
                ),
            );
        }
    };
    pool.close().await;
    let known: Vec<&str> = crate::migrate::versions().collect();
    (
        Line::pass("Database", "connected"),
        migrations(&known, &applied),
    )
}

fn migrations(known: &[&str], applied: &[String]) -> Line {
    let unknown = applied
        .iter()
        .filter(|version| !known.contains(&version.as_str()))
        .count();
    let pending = known
        .iter()
        .filter(|version| !applied.iter().any(|done| done == *version))
        .count();
    if unknown > 0 {
        Line::fail(
            "Migrations",
            format!(
                "the database has {unknown} migrations this server doesn't know, so a newer \
                 version ran on it"
            ),
            "Run the newer version again (`docker compose pull && docker compose up -d`). \
             Going back to an older version isn't supported.",
        )
    } else if pending > 0 {
        Line::fail(
            "Migrations",
            format!("{pending} of {} have not run", known.len()),
            "Start the server; it applies them when it starts. If it stops, its log names the \
             migration that failed.",
        )
    } else {
        Line::pass("Migrations", format!("all {} applied", known.len()))
    }
}

fn smtp(var: &impl Fn(&str) -> Option<String>) -> Line {
    let Some(address) = var("AQUAMARINE_SMTP_ADDRESS") else {
        return Line::pass("SMTP", "not set, so emailed sign-in codes are off");
    };
    let port = var("AQUAMARINE_SMTP_PORT").unwrap_or_else(|| "587".into());
    let next = "Check AQUAMARINE_SMTP_ADDRESS, AQUAMARINE_SMTP_PORT, AQUAMARINE_SMTP_USER and \
                AQUAMARINE_SMTP_PASSWORD, and that this server may connect out on that port.";
    let tested = crate::mailer::smtp_transport(var, Some(TIMEOUT))
        .map_err(|error| error.to_string())
        .and_then(|transport| transport.test_connection().map_err(|e| e.to_string()));
    match tested {
        Ok(true) => Line::pass("SMTP", format!("{address}:{port} answered")),
        Ok(false) => Line::fail(
            "SMTP",
            format!("{address}:{port} closed the connection"),
            next,
        ),
        Err(error) => Line::fail("SMTP", format!("{address}:{port}: {error}"), next),
    }
}

const START_NEXT: &str = "Start the server (with compose, `docker compose up -d`), then read its \
                          log (`docker compose logs aquamarine`) for why it stopped.";
const PROXY_NEXT: &str = "Check that the reverse proxy serves this domain over HTTPS and forwards \
                          it to the server, as in step 4 of the install.";

/// `/up` on `AQUAMARINE_BIND`, with an unspecified address read as this
/// machine.
fn local_up(bind: &str) -> Result<String, Line> {
    let Ok(mut address) = bind.parse::<SocketAddr>() else {
        return Err(Line::fail(
            "Server",
            format!("AQUAMARINE_BIND is not an address: {bind}"),
            "Set AQUAMARINE_BIND to an address and port, such as 0.0.0.0:80.",
        ));
    };
    if address.ip().is_unspecified() {
        address.set_ip(match address.ip() {
            IpAddr::V4(_) => Ipv4Addr::LOCALHOST.into(),
            IpAddr::V6(_) => Ipv6Addr::LOCALHOST.into(),
        });
    }
    Ok(format!("http://{address}/up"))
}

/// `/up` at the public origin. Plain http is accepted only for this
/// machine's own names, since passkeys and GitHub sign-in need HTTPS.
fn public_up(origin: &str) -> Result<String, Line> {
    let Ok(url) = url::Url::parse(origin) else {
        return Err(Line::fail(
            "Public address",
            format!("{origin} is not an address"),
            "Set AQUAMARINE_HOST to the domain alone, such as notes.example.com.",
        ));
    };
    let local = match url.host() {
        Some(url::Host::Domain(name)) => name == "localhost" || name.ends_with(".localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    };
    if url.scheme() != "https" && !local {
        return Err(Line::fail(
            "Public address",
            format!("{origin} is not HTTPS, which passkeys and GitHub sign-in need"),
            "Set AQUAMARINE_SCHEME=https and serve the domain through a reverse proxy with \
             HTTPS, as in step 4 of the install.",
        ));
    }
    Ok(format!("{}/up", origin.trim_end_matches('/')))
}

fn up(name: &str, url: &str, next: &str) -> Line {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(0)
        .timeout_global(Some(TIMEOUT))
        .build()
        .into();
    match agent.get(url).call() {
        Ok(response) if response.status() == 200 => Line::pass(name, format!("{url} answered")),
        Ok(response) => Line::fail(
            name,
            format!("{url} answered {}", response.status().as_u16()),
            next,
        ),
        Err(error) => Line::fail(name, format!("{url}: {error}"), next),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    use super::*;

    fn vars(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> + use<> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect();
        move |name| map.get(name).cloned()
    }

    const PRODUCTION: [(&str, &str); 9] = [
        ("AQUAMARINE_ENV", "production"),
        ("SECRET_KEY_BASE", "test-secret-key-base-value"),
        (
            "AQUAMARINE_ENCRYPTION_PRIMARY_KEY",
            "test-primary-key-value",
        ),
        (
            "AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT",
            "test-salt-value",
        ),
        ("AQUAMARINE_DATABASE_HOST", "db"),
        ("AQUAMARINE_DATABASE_USER", "aquamarine"),
        ("AQUAMARINE_DATABASE_PASSWORD", "test-db-password"),
        ("AQUAMARINE_HOST", "notes.example.com"),
        ("AQUAMARINE_SMTP_ADDRESS", "smtp.example.com"),
    ];

    fn without(name: &str) -> Vec<(&'static str, &'static str)> {
        PRODUCTION
            .iter()
            .copied()
            .filter(|(n, _)| *n != name)
            .collect()
    }

    fn failures(var: &impl Fn(&str) -> Option<String>) -> Vec<String> {
        settings(var)
            .iter()
            .filter(|line| line.failed())
            .map(|line| line.name.clone())
            .collect()
    }

    #[test]
    fn a_complete_production_setup_passes() {
        assert_eq!(failures(&vars(&PRODUCTION)), Vec::<String>::new());
    }

    #[test]
    fn each_missing_production_setting_fails_with_its_name() {
        for (name, line) in [
            ("SECRET_KEY_BASE", "SECRET_KEY_BASE"),
            (
                "AQUAMARINE_ENCRYPTION_PRIMARY_KEY",
                "AQUAMARINE_ENCRYPTION_PRIMARY_KEY",
            ),
            ("AQUAMARINE_DATABASE_PASSWORD", "Database settings"),
            ("AQUAMARINE_HOST", "AQUAMARINE_HOST"),
            ("AQUAMARINE_SMTP_ADDRESS", "Sign-in"),
        ] {
            assert_eq!(failures(&vars(&without(name))), vec![line], "{name}");
        }
    }

    #[test]
    fn half_a_client_pair_fails_and_development_tolerates_missing_settings() {
        let mut half = PRODUCTION.to_vec();
        half.push(("AQUAMARINE_GITHUB_CLIENT_ID", "github-id"));
        assert_eq!(failures(&vars(&half)), vec!["Sign-in"]);

        let development = vars(&[("DATABASE_URL", "postgres://u:p@h/d")]);
        assert_eq!(failures(&development), Vec::<String>::new());
    }

    #[test]
    fn migrations_pass_only_when_both_lists_match() {
        let known = ["1", "2"];
        let applied =
            |versions: &[&str]| -> Vec<String> { versions.iter().map(|v| v.to_string()).collect() };
        assert!(!migrations(&known, &applied(&["1", "2"])).failed());
        let pending = migrations(&known, &applied(&["1"]));
        assert!(pending.failed());
        assert_eq!(pending.detail, "1 of 2 have not run");
        let newer = migrations(&known, &applied(&["1", "2", "3"]));
        assert!(newer.failed());
        assert!(
            newer
                .detail
                .contains("1 migrations this server doesn't know")
        );
    }

    #[test]
    fn plain_http_is_refused_except_on_this_machine() {
        assert_eq!(
            public_up("https://notes.example.com").unwrap(),
            "https://notes.example.com/up"
        );
        assert_eq!(
            public_up("http://localhost:3000").unwrap(),
            "http://localhost:3000/up"
        );
        assert!(public_up("http://127.0.0.1:8080").is_ok());
        assert!(public_up("http://notes.example.com").unwrap_err().failed());
        assert_eq!(local_up("0.0.0.0:80").unwrap(), "http://127.0.0.1:80/up");
        assert_eq!(local_up("[::]:80").unwrap(), "http://[::1]:80/up");
        assert!(local_up("port 80").unwrap_err().failed());
    }

    /// A one-request HTTP server answering with `status`.
    fn answer_once(status: &str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let reply = format!("HTTP/1.1 {status}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
        std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream);
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap() > 2 {
                line.clear();
            }
            reader.get_mut().write_all(reply.as_bytes()).unwrap();
        });
        format!("http://{address}/up")
    }

    fn closed_port() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    }

    #[test]
    fn up_passes_on_200_and_fails_otherwise() {
        assert!(!up("Server", &answer_once("200 OK"), START_NEXT).failed());
        let error = up("Server", &answer_once("502 Bad Gateway"), START_NEXT);
        assert!(error.failed());
        assert!(error.detail.ends_with("answered 502"));
        let closed = format!("http://127.0.0.1:{}/up", closed_port());
        assert!(up("Server", &closed, START_NEXT).failed());
    }

    /// A fake SMTP server that greets, takes EHLO and NOOP, and says bye.
    fn smtp_server() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream);
            reader.get_mut().write_all(b"220 test ESMTP\r\n").unwrap();
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 0 {
                let reply: &[u8] = if line.starts_with("QUIT") {
                    b"221 bye\r\n"
                } else {
                    b"250 ok\r\n"
                };
                if reader.get_mut().write_all(reply).is_err() || line.starts_with("QUIT") {
                    break;
                }
                line.clear();
            }
        });
        port
    }

    #[test]
    fn smtp_passes_when_the_server_answers_and_fails_when_nothing_listens() {
        assert!(!smtp(&vars(&[])).failed());
        for (port, passes) in [(smtp_server(), true), (closed_port(), false)] {
            let port = port.to_string();
            let var = vars(&[
                ("AQUAMARINE_SMTP_ADDRESS", "127.0.0.1"),
                ("AQUAMARINE_SMTP_PORT", port.as_str()),
            ]);
            assert_eq!(smtp(&var).failed(), !passes, "{port}");
        }
    }

    #[test]
    fn secret_values_never_reach_the_output() {
        let secrets = [
            ("SECRET_KEY_BASE", "secret-key-base-1"),
            ("AQUAMARINE_ENCRYPTION_PRIMARY_KEY", "primary-key-2"),
            ("AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT", "salt-3"),
            ("AQUAMARINE_DATABASE_PASSWORD", "db-password-4"),
            ("AQUAMARINE_GITHUB_CLIENT_SECRET", "github-secret-5"),
            ("AQUAMARINE_GOOGLE_CLIENT_SECRET", "google-secret-6"),
            ("AQUAMARINE_SMTP_PASSWORD", "smtp-password-7"),
            ("DATABASE_URL", "postgres://u:url%40password-8@h/d"),
        ];
        let var = vars(&secrets);
        let hidden = Secrets::from(&var);
        let mut lines = settings(&var);
        // Error text from a probe that echoed every value back.
        let echoed: Vec<&str> = secrets.iter().map(|(_, value)| *value).collect();
        lines.push(Line::fail("Database", echoed.join(" "), "x"));
        lines.push(Line::fail("Database", "url@password-8", "x"));
        let printed: String = lines.iter().map(|line| line.render(&hidden)).collect();
        for value in echoed.iter().chain(&["url@password-8", "url%40password-8"]) {
            assert!(!printed.contains(value), "{value} was printed");
        }
        assert!(printed.contains("SECRET_KEY_BASE: set"));
    }
}
