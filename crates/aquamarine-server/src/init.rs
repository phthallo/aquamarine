//! `aquamarine-server init`: writes the `aquamarine.env` that
//! docker/compose.yml reads, with new keys and the database settings that
//! match the compose file's `db` service. It never prompts, so an agent can
//! run it.
use std::fmt::Write as _;
use std::fs::OpenOptions;
use std::io::Write as _;
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::process::ExitCode;

const FILE_NAME: &str = "aquamarine.env";
const DATABASE_USER: &str = "aquamarine";
const DATABASE_NAME: &str = "aquamarine_production";

const USAGE: &str = "usage: aquamarine-server init --host <https://your.domain> [--out <dir>]
       [--github-client-id <id> --github-client-secret <secret>]
       [--google-client-id <id> --google-client-secret <secret>]
       [--smtp-address <host> [--smtp-port <port>] [--smtp-user <user>] [--smtp-password <password>]]

Writes <dir>/aquamarine.env (default /out) with new keys. Refuses to replace
an existing file, because new keys would make the stored data unreadable.";

const SIGN_IN_PLACEHOLDER: &str = "# Nobody can sign in until one of these is set.
# GitHub: an OAuth app with callback URL <origin>/session/github
# and Device Flow on. Google: a Web application OAuth client with
# redirect URI <origin>/session/google. Email: an SMTP server.
# AQUAMARINE_GITHUB_CLIENT_ID=
# AQUAMARINE_GITHUB_CLIENT_SECRET=
# AQUAMARINE_GOOGLE_CLIENT_ID=
# AQUAMARINE_GOOGLE_CLIENT_SECRET=
# AQUAMARINE_SMTP_ADDRESS=
# AQUAMARINE_SMTP_PORT=587
# AQUAMARINE_SMTP_USER=
# AQUAMARINE_SMTP_PASSWORD=
";

#[derive(Debug, Default, PartialEq)]
struct Options {
    host: String,
    out: PathBuf,
    github_client_id: Option<String>,
    github_client_secret: Option<String>,
    google_client_id: Option<String>,
    google_client_secret: Option<String>,
    smtp_address: Option<String>,
    smtp_port: Option<String>,
    smtp_user: Option<String>,
    smtp_password: Option<String>,
}

#[derive(Debug)]
enum Error {
    Exists(PathBuf),
    Usage(String),
    Io(String),
}

/// Runs `init` with the arguments after the subcommand. Exits 1 when the
/// file exists or cannot be written, 2 on a usage error.
pub fn main(args: impl Iterator<Item = String>) -> ExitCode {
    let result = parse(args).and_then(|options| write(&options).map(|path| (options, path)));
    match result {
        Ok((options, path)) => {
            println!("Wrote {}", path.display());
            if !options.signs_in() {
                println!(
                    "No sign-in method was given, so nobody can sign in yet. Before starting \
                     the server, uncomment and fill in the GitHub, Google or SMTP lines at the end of \
                     that file."
                );
            }
            ExitCode::SUCCESS
        }
        Err(Error::Exists(path)) => {
            eprintln!(
                "{} already exists. It holds the encryption keys for the stored data, so init \
                 will not replace it.",
                path.display()
            );
            ExitCode::FAILURE
        }
        Err(Error::Usage(message)) => {
            eprintln!("{message}\n\n{USAGE}");
            ExitCode::from(2)
        }
        Err(Error::Io(message)) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

impl Options {
    fn signs_in(&self) -> bool {
        self.github_client_id.is_some()
            || self.google_client_id.is_some()
            || self.smtp_address.is_some()
    }
}

fn parse(mut args: impl Iterator<Item = String>) -> Result<Options, Error> {
    let mut options = Options {
        out: PathBuf::from("/out"),
        ..Options::default()
    };
    let mut host = None;
    while let Some(arg) = args.next() {
        let (flag, inline) = match arg.split_once('=') {
            Some((flag, value)) if flag.starts_with("--") => (flag.to_string(), Some(value.into())),
            _ => (arg, None),
        };
        if flag == "--help" || flag == "-h" {
            return Err(Error::Usage("aquamarine-server init".into()));
        }
        let value = match inline.or_else(|| args.next()) {
            Some(value) if !value.is_empty() => value,
            _ => return Err(Error::Usage(format!("{flag} needs a value"))),
        };
        if value.contains(['\n', '\r', '\'']) {
            return Err(Error::Usage(format!(
                "{flag} cannot contain a line break or a single quote"
            )));
        }
        let slot = match flag.as_str() {
            "--host" => &mut host,
            "--out" => {
                options.out = PathBuf::from(value);
                continue;
            }
            "--github-client-id" => &mut options.github_client_id,
            "--github-client-secret" => &mut options.github_client_secret,
            "--google-client-id" => &mut options.google_client_id,
            "--google-client-secret" => &mut options.google_client_secret,
            "--smtp-address" => &mut options.smtp_address,
            "--smtp-port" => &mut options.smtp_port,
            "--smtp-user" => &mut options.smtp_user,
            "--smtp-password" => &mut options.smtp_password,
            _ => return Err(Error::Usage(format!("unknown argument: {flag}"))),
        };
        *slot = Some(value);
    }
    let Some(host) = host else {
        return Err(Error::Usage("--host is required".into()));
    };
    options.host = host;
    if options.github_client_id.is_some() != options.github_client_secret.is_some() {
        return Err(Error::Usage(
            "--github-client-id and --github-client-secret go together".into(),
        ));
    }
    if options.google_client_id.is_some() != options.google_client_secret.is_some() {
        return Err(Error::Usage(
            "--google-client-id and --google-client-secret go together".into(),
        ));
    }
    let smtp_details = options.smtp_port.is_some()
        || options.smtp_user.is_some()
        || options.smtp_password.is_some();
    if smtp_details && options.smtp_address.is_none() {
        return Err(Error::Usage(
            "--smtp-port, --smtp-user and --smtp-password need --smtp-address".into(),
        ));
    }
    if let Some(port) = &options.smtp_port
        && port.parse::<u16>().is_err()
    {
        return Err(Error::Usage(format!("--smtp-port is not a port: {port}")));
    }
    Ok(options)
}

/// `AQUAMARINE_SCHEME`, `AQUAMARINE_HOST` and, when it is not the scheme's
/// default, `AQUAMARINE_PORT`. A bare domain means https.
fn origin(host: &str) -> Result<(String, String, Option<u16>), Error> {
    let bad = || {
        Error::Usage(format!(
            "--host must be an http or https address with no path, such as \
             https://notes.example.com: {host}"
        ))
    };
    let full = if host.contains("://") {
        host.to_string()
    } else {
        format!("https://{host}")
    };
    let url = url::Url::parse(&full).map_err(|_| bad())?;
    let plain = matches!(url.scheme(), "http" | "https")
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none();
    match url.host_str() {
        Some(name) if plain => Ok((url.scheme().into(), name.into(), url.port())),
        _ => Err(bad()),
    }
}

fn random_hex(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    getrandom::getrandom(&mut buffer).expect("the system random source failed");
    buffer.iter().fold(String::new(), |mut hex, byte| {
        let _ = write!(hex, "{byte:02x}");
        hex
    })
}

/// A value as both `docker compose` and `docker run --env-file` read it
/// when it needs no quotes; otherwise single-quoted, which compose reads
/// literally (no `$` interpolation).
fn value(text: &str) -> String {
    let plain = text
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "._-@:/+,".contains(c));
    if plain {
        text.into()
    } else {
        format!("'{text}'")
    }
}

fn contents(options: &Options) -> Result<String, Error> {
    let (scheme, host, port) = origin(&options.host)?;
    let database_password = random_hex(24);
    let mut env = String::from(
        "# Written by `aquamarine-server init`. Keep a copy: the server cannot read its\n\
         # stored data without the keys below, and running init again makes new ones.\n\n",
    );
    let _ = writeln!(env, "AQUAMARINE_SCHEME={scheme}");
    let _ = writeln!(env, "AQUAMARINE_HOST={host}");
    if let Some(port) = port {
        let _ = writeln!(env, "AQUAMARINE_PORT={port}");
    }
    let _ = writeln!(env, "\nSECRET_KEY_BASE={}", random_hex(64));
    let _ = writeln!(env, "AQUAMARINE_ENCRYPTION_PRIMARY_KEY={}", random_hex(32));
    let _ = writeln!(
        env,
        "AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT={}",
        random_hex(32)
    );
    let _ = write!(
        env,
        "\n# The db service in compose.yml reads the POSTGRES_ lines.\n\
         AQUAMARINE_DATABASE_HOST=db\n\
         AQUAMARINE_DATABASE_PORT=5432\n\
         AQUAMARINE_DATABASE_USER={DATABASE_USER}\n\
         AQUAMARINE_DATABASE_PASSWORD={database_password}\n\
         AQUAMARINE_DATABASE_NAME={DATABASE_NAME}\n\
         POSTGRES_USER={DATABASE_USER}\n\
         POSTGRES_PASSWORD={database_password}\n\
         POSTGRES_DB={DATABASE_NAME}\n\n"
    );
    let lines = [
        ("AQUAMARINE_GITHUB_CLIENT_ID", &options.github_client_id),
        (
            "AQUAMARINE_GITHUB_CLIENT_SECRET",
            &options.github_client_secret,
        ),
        ("AQUAMARINE_GOOGLE_CLIENT_ID", &options.google_client_id),
        (
            "AQUAMARINE_GOOGLE_CLIENT_SECRET",
            &options.google_client_secret,
        ),
        ("AQUAMARINE_SMTP_ADDRESS", &options.smtp_address),
        ("AQUAMARINE_SMTP_PORT", &options.smtp_port),
        ("AQUAMARINE_SMTP_USER", &options.smtp_user),
        ("AQUAMARINE_SMTP_PASSWORD", &options.smtp_password),
    ];
    if options.signs_in() {
        for (name, setting) in lines {
            if let Some(setting) = setting {
                let _ = writeln!(env, "{name}={}", value(setting));
            }
        }
    } else {
        env.push_str(&SIGN_IN_PLACEHOLDER.replace(
            "<origin>",
            &match port {
                Some(port) => format!("{scheme}://{host}:{port}"),
                None => format!("{scheme}://{host}"),
            },
        ));
    }
    Ok(env)
}

fn write(options: &Options) -> Result<PathBuf, Error> {
    let env = contents(options)?;
    let path = options.out.join(FILE_NAME);
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::AlreadyExists => Error::Exists(path.clone()),
            _ => Error::Io(format!("cannot create {}: {error}", path.display())),
        })?;
    file.write_all(env.as_bytes())
        .map_err(|error| Error::Io(format!("cannot write {}: {error}", path.display())))?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::{Error, Options, parse, write};

    fn scratch() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("aquamarine-init-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        dir
    }

    fn options(args: &[&str], out: &std::path::Path) -> Options {
        let mut args: Vec<String> = args.iter().map(|a| (*a).to_string()).collect();
        args.extend(["--out".into(), out.display().to_string()]);
        parse(args.into_iter()).unwrap()
    }

    fn settings(dir: &std::path::Path) -> HashMap<String, String> {
        std::fs::read_to_string(dir.join("aquamarine.env"))
            .unwrap()
            .lines()
            .filter(|line| !line.starts_with('#'))
            .filter_map(|line| line.split_once('='))
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect()
    }

    #[test]
    fn each_run_writes_new_hex_keys_and_matching_database_passwords() {
        let (a, b) = (scratch(), scratch());
        for dir in [&a, &b] {
            write(&options(&["--host", "https://notes.example.com"], dir)).unwrap();
        }
        let (first, second) = (settings(&a), settings(&b));
        for (name, hex_len) in [
            ("SECRET_KEY_BASE", 128),
            ("AQUAMARINE_ENCRYPTION_PRIMARY_KEY", 64),
            ("AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT", 64),
            ("AQUAMARINE_DATABASE_PASSWORD", 48),
        ] {
            let key = &first[name];
            assert_eq!(key.len(), hex_len, "{name}");
            assert!(key.chars().all(|c| c.is_ascii_hexdigit()), "{name}");
            assert_ne!(key, &second[name], "{name}");
        }
        assert_eq!(
            first["POSTGRES_PASSWORD"],
            first["AQUAMARINE_DATABASE_PASSWORD"]
        );
        assert_eq!(first["POSTGRES_USER"], first["AQUAMARINE_DATABASE_USER"]);
        assert_eq!(first["POSTGRES_DB"], first["AQUAMARINE_DATABASE_NAME"]);
        for dir in [a, b] {
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn an_existing_file_is_left_unchanged() {
        let dir = scratch();
        let options = options(&["--host", "https://notes.example.com"], &dir);
        write(&options).unwrap();
        let before = std::fs::read(dir.join("aquamarine.env")).unwrap();
        assert!(matches!(write(&options), Err(Error::Exists(_))));
        assert_eq!(std::fs::read(dir.join("aquamarine.env")).unwrap(), before);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn host_sets_scheme_host_and_port() {
        let cases: [(&str, &str, &str, Option<&str>); 5] = [
            (
                "https://notes.example.com",
                "https",
                "notes.example.com",
                None,
            ),
            ("notes.example.com", "https", "notes.example.com", None),
            (
                "https://notes.example.com:443/",
                "https",
                "notes.example.com",
                None,
            ),
            ("http://localhost:8080", "http", "localhost", Some("8080")),
            ("localhost:8443", "https", "localhost", Some("8443")),
        ];
        for (host, scheme, name, port) in cases {
            let dir = scratch();
            write(&options(&["--host", host], &dir)).unwrap();
            let env = settings(&dir);
            assert_eq!(env["AQUAMARINE_SCHEME"], scheme, "{host}");
            assert_eq!(env["AQUAMARINE_HOST"], name, "{host}");
            assert_eq!(
                env.get("AQUAMARINE_PORT").map(String::as_str),
                port,
                "{host}"
            );
            std::fs::remove_dir_all(dir).unwrap();
        }
        for host in [
            "ftp://notes.example.com",
            "https://notes.example.com/app",
            "https://a@notes.example.com",
        ] {
            let dir = scratch();
            let result = write(&options(&["--host", host], &dir));
            assert!(matches!(result, Err(Error::Usage(_))), "{host}");
            std::fs::remove_dir_all(dir).unwrap();
        }
    }
}
