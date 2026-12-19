//! Rails' mailers (`MagicLinkMailer`, `InvitationMailer`, `ReportMailer`)
//! and how mail leaves the server.
//!
//! - Production sends over SMTP from `AQUAMARINE_SMTP_*`, as
//!   `Aquamarine.smtp` configures Action Mailer. Without
//!   `AQUAMARINE_SMTP_ADDRESS` a message is dropped with a warning.
//! - Elsewhere nothing is sent. With `AQUAMARINE_MAIL_DIR` set, each message
//!   is appended to a file named after its recipient in that directory, as
//!   Action Mailer's `:file` delivery writes it. Without it, the log records
//!   that a message was made, never its recipient, subject or body: a
//!   sign-in code's subject and body carry the code.
//!
//! Job arguments hold record ids only; the code is read from its row when
//! the message is made.
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;

use chrono::NaiveDate;
use lettre::message::{Mailbox, Message, MultiPart};
use lettre::transport::smtp::SmtpTransport;
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::transport::smtp::client::{Tls, TlsParameters};
use serde_json::Value;
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::auth::Account;
use crate::browser::esc;
use crate::queue::Failure;
use crate::routes::tasks::Ws;
use crate::{encryption, jobs, preferences, reports, site, time};

/// One email, as the text and HTML templates render it.
struct Mail {
    to: String,
    subject: String,
    text: String,
    /// The template's HTML, which the mailer layout wraps.
    html: String,
}

/// Whether `AQUAMARINE_SMTP_ADDRESS` is set (`Aquamarine.smtp.present?`).
pub(crate) fn smtp_configured() -> bool {
    std::env::var("AQUAMARINE_SMTP_ADDRESS").is_ok_and(|a| !a.trim().is_empty())
}

/// Renders and delivers one `deliver_later` message.
pub(crate) async fn deliver(pool: &PgPool, kind: &str, args: &Value) -> Result<(), Failure> {
    let mail = match kind {
        jobs::MAGIC_LINK_MAIL => sign_in(pool, args).await?,
        jobs::INVITATION_MAIL => invite(pool, args).await?,
        jobs::DAILY_REPORT_MAIL => daily(pool, args).await?,
        jobs::WEEKLY_REPORT_MAIL => weekly(pool, args).await?,
        _ => None,
    };
    // A record deleted before the job ran: Rails fails to load it and
    // discards the message.
    let Some(mail) = mail else {
        return Ok(());
    };
    let message = build(&mail)?;
    if site::production() {
        if !smtp_configured() {
            tracing::warn!(kind, "mail not sent: AQUAMARINE_SMTP_ADDRESS is not set");
            return Ok(());
        }
        return tokio::task::spawn_blocking(move || send_smtp(&message))
            .await
            .unwrap_or_else(|_| Err(Failure::Fail("the mail sender panicked".into())));
    }
    match std::env::var("AQUAMARINE_MAIL_DIR") {
        Ok(dir) if !dir.trim().is_empty() => {
            let to = mail.to.clone();
            tokio::task::spawn_blocking(move || write_file(&dir, &to, &message))
                .await
                .unwrap_or_else(|_| Err(Failure::Fail("the mail writer panicked".into())))?;
            tracing::info!(kind, "mail written to AQUAMARINE_MAIL_DIR, not sent");
        }
        _ => tracing::info!(
            kind,
            "mail made, not sent; set AQUAMARINE_MAIL_DIR to keep it"
        ),
    }
    Ok(())
}

/// `Aquamarine.mail_from`.
fn mail_from() -> String {
    std::env::var("AQUAMARINE_MAIL_FROM")
        .unwrap_or_else(|_| format!("Aquamarine <no-reply@{}>", site::host()))
}

/// The layout Rails wraps each HTML template in (layouts/mailer.html.erb).
fn layout(body: &str) -> String {
    format!(
        "<!DOCTYPE html>\n<html>\n  <head>\n    \
         <meta http-equiv=\"Content-Type\" content=\"text/html; charset=utf-8\">\n    \
         <style>\n      /* Email styles need to be inline */\n    </style>\n  </head>\n\n  \
         <body>\n    {body}\n  </body>\n</html>\n"
    )
}

fn build(mail: &Mail) -> Result<Message, Failure> {
    let from: Mailbox = mail_from()
        .parse()
        .map_err(|_| Failure::Fail("AQUAMARINE_MAIL_FROM is not an email address".into()))?;
    let to: Mailbox = mail
        .to
        .parse()
        .map_err(|_| Failure::Fail("the recipient is not an email address".into()))?;
    Message::builder()
        .from(from)
        .to(to)
        .subject(mail.subject.clone())
        .message_id(None)
        .multipart(MultiPart::alternative_plain_html(
            mail.text.clone(),
            layout(&mail.html),
        ))
        .map_err(|_| Failure::Fail("the message could not be built".into()))
}

/// `delivery_method :smtp` with `Aquamarine.smtp`: STARTTLS, required
/// unless the server is this machine, and PLAIN auth when a user is set.
fn send_smtp(message: &Message) -> Result<(), Failure> {
    use lettre::Transport;
    let transport = smtp_transport(&|name| std::env::var(name).ok(), None)
        .map_err(|error| Failure::Fail(error.into()))?;
    transport.send(message).map(|_| ()).map_err(|error| {
        // The error carries the server's reply, never the credentials.
        let text = format!("SMTP delivery failed: {error}");
        if error.is_permanent() {
            Failure::Fail(text)
        } else {
            Failure::Retry(text)
        }
    })
}

/// The transport [`send_smtp`] sends with, from `AQUAMARINE_SMTP_*` as
/// `var` reads them. `timeout` replaces lettre's default when given.
pub(crate) fn smtp_transport(
    var: &impl Fn(&str) -> Option<String>,
    timeout: Option<std::time::Duration>,
) -> Result<SmtpTransport, &'static str> {
    let address = var("AQUAMARINE_SMTP_ADDRESS").unwrap_or_default();
    let port = var("AQUAMARINE_SMTP_PORT")
        .and_then(|p| p.trim().parse().ok())
        .unwrap_or(587);
    let tls =
        TlsParameters::new(address.clone()).map_err(|_| "the SMTP TLS settings are invalid")?;
    // Optional STARTTLS can be stripped on the way, which would send the
    // password and the sign-in codes in the clear.
    let local = address == "localhost"
        || address
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    let tls = if local {
        Tls::Opportunistic(tls)
    } else {
        Tls::Required(tls)
    };
    let mut builder = SmtpTransport::builder_dangerous(&address)
        .port(port)
        .tls(tls);
    if timeout.is_some() {
        builder = builder.timeout(timeout);
    }
    let user = var("AQUAMARINE_SMTP_USER").unwrap_or_default();
    if !user.trim().is_empty() {
        let password = var("AQUAMARINE_SMTP_PASSWORD").unwrap_or_default();
        builder = builder
            .credentials(Credentials::new(user, password))
            .authentication(vec![Mechanism::Plain]);
    }
    Ok(builder.build())
}

/// Action Mailer's `:file` delivery: the encoded message and a blank line,
/// appended to `<dir>/<recipient>`.
fn write_file(dir: &str, to: &str, message: &Message) -> Result<(), Failure> {
    if to.contains('/') || to.starts_with('.') {
        return Err(Failure::Fail("the recipient cannot name a file".into()));
    }
    let failed = |_| Failure::Fail("the mail file could not be written".into());
    std::fs::create_dir_all(dir).map_err(failed)?;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(PathBuf::from(dir).join(to))
        .map_err(failed)?;
    let mut bytes = message.formatted();
    bytes.extend_from_slice(b"\r\n\r\n");
    file.write_all(&bytes).map_err(failed)
}

fn id(args: &Value, key: &str) -> Result<Uuid, Failure> {
    args[key]
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(|| Failure::Fail("bad arguments".into()))
}

/// `MagicLinkMailer#sign_in`.
async fn sign_in(pool: &PgPool, args: &Value) -> Result<Option<Mail>, Failure> {
    let magic_link = id(args, "magic_link_id")?;
    let row = sqlx::query(
        "SELECT magic_links.code, identities.email_address FROM magic_links \
         JOIN identities ON identities.id = magic_links.identity_id WHERE magic_links.id = $1",
    )
    .bind(magic_link)
    .fetch_optional(pool)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let code = encryption::decrypt_or_plain(&row.try_get::<String, _>("code")?).map_err(|e| {
        Failure::Fail(match e {
            encryption::Error::NoKey => "the encryption key is not set".into(),
            encryption::Error::Decryption => "the magic link code did not decrypt".into(),
        })
    })?;
    let to: String = row.try_get("email_address")?;
    let proof = crate::routes::sessions::link_proof(magic_link)
        .map_err(|_| Failure::Fail("the encryption key is not set".into()))?;
    let url = format!(
        "{}/session/magic_link/{code}?{}",
        site::origin(),
        form_urlencoded::Serializer::new(String::new())
            .append_pair("email", &to)
            .append_pair("proof", &proof)
            .finish()
    );
    Ok(Some(Mail {
        to,
        subject: format!("Your Aquamarine sign-in code: {code}"),
        text: format!(
            "Your sign-in code is {code}.\n\nOpen Aquamarine: {url}\n\n\
             The code works once and expires in 15 minutes. If you did not ask for it, ignore this email.\n"
        ),
        html: format!(
            "<p>Your sign-in code is <strong>{}</strong>.</p>\n\
             <p><a href=\"{}\">Open Aquamarine</a></p>\n\
             <p>The code works once and expires in 15 minutes. If you did not ask for it, ignore this email.</p>\n",
            esc(&code),
            esc(&url)
        ),
    }))
}

/// `InvitationMailer#invite`.
async fn invite(pool: &PgPool, args: &Value) -> Result<Option<Mail>, Failure> {
    let row = sqlx::query(
        "SELECT invitations.email_address, accounts.name FROM invitations \
         JOIN accounts ON accounts.id = invitations.account_id WHERE invitations.id = $1",
    )
    .bind(id(args, "invitation_id")?)
    .fetch_optional(pool)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let email: String = row.try_get("email_address")?;
    let name: String = row.try_get("name")?;
    let query: String = form_urlencoded::Serializer::new(String::new())
        .append_pair("email", &email)
        .finish();
    let url = format!("{}/session/new?{query}", site::origin());
    Ok(Some(Mail {
        to: email,
        subject: format!("You're invited to {name} on Aquamarine"),
        text: format!(
            "You were invited to the workspace {name}.\n\n\
             Sign in to Aquamarine with this email address: {url}\n\
             If you already use Aquamarine, choose Join under Workspaces.\n"
        ),
        html: format!(
            "<p>You were invited to the workspace <strong>{}</strong>.</p>\n\
             <p><a href=\"{}\">Sign in to Aquamarine</a> with this email address. If you already use Aquamarine, choose Join under Workspaces.</p>\n",
            esc(&name),
            esc(&url)
        ),
    }))
}

/// The report's recipient, workspace and date, or `None` once either
/// record is gone.
async fn report_target(
    pool: &PgPool,
    args: &Value,
) -> Result<Option<(String, Account, Ws, NaiveDate)>, Failure> {
    let date = args["date"]
        .as_str()
        .and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
        .ok_or_else(|| Failure::Fail("bad arguments".into()))?;
    let email: Option<String> = sqlx::query_scalar(
        "SELECT identities.email_address FROM users \
         JOIN identities ON identities.id = users.identity_id WHERE users.id = $1",
    )
    .bind(id(args, "user_id")?)
    .fetch_optional(pool)
    .await?;
    let row = sqlx::query("SELECT id, name, preferences, onboarded_at FROM accounts WHERE id = $1")
        .bind(id(args, "account_id")?)
        .fetch_optional(pool)
        .await?;
    let (Some(email), Some(row)) = (email, row) else {
        return Ok(None);
    };
    let account = Account {
        id: row.try_get("id")?,
        name: row.try_get("name")?,
        preferences: row.try_get("preferences")?,
        onboarded_at: row.try_get("onboarded_at")?,
    };
    let zone = time::zone(&preferences::text(&preferences::get(
        &account.preferences,
        "timezone",
    )));
    let ws = Ws::new(&account, zone);
    Ok(Some((email, account, ws, date)))
}

/// `account_app_url(account, anchor:)`.
fn app_url(account: Uuid, anchor: &str) -> String {
    format!("{}/{account}/app#{anchor}", site::origin())
}

/// `ReportMailer#daily`.
async fn daily(pool: &PgPool, args: &Value) -> Result<Option<Mail>, Failure> {
    let Some((to, account, ws, date)) = report_target(pool, args).await? else {
        return Ok(None);
    };
    let mut conn = pool.acquire().await?;
    let day = reports::day(&mut conn, &ws, date).await?;
    drop(conn);
    let url = app_url(account.id, "/today");
    let heading = date.format("%A %-d %B").to_string();
    let counts = format!(
        "{} tasks done, {} minutes in focus sessions.",
        day.done.len(),
        day.focus_minutes
    );
    let label = |(title, project): &(String, Option<String>)| match project {
        Some(project) => format!("{title} ({project})"),
        None => title.clone(),
    };

    let mut text = format!("{heading}\n\n{counts}\n");
    for task in &day.done {
        text.push_str(&format!("- {}\n", label(task)));
    }
    text.push_str(&format!("\n{url}\n"));

    let mut html = format!("<h2>{}</h2>\n<p>{}</p>\n", esc(&heading), esc(&counts));
    if !day.done.is_empty() {
        html.push_str("  <ul>\n");
        for task in &day.done {
            html.push_str(&format!("      <li>{}</li>\n", esc(&label(task))));
        }
        html.push_str("  </ul>\n");
    }
    if !day.still_open.is_empty() {
        html.push_str(&format!(
            "  <p>Still open: {}.</p>\n",
            esc(&day.still_open.join(", "))
        ));
    }
    html.push_str(&format!(
        "<p><a href=\"{}\">Open today</a></p>\n",
        esc(&url)
    ));

    Ok(Some(Mail {
        to,
        subject: format!(
            "{}: {} done, {} min focused",
            date.format("%A"),
            day.done.len(),
            day.focus_minutes
        ),
        text,
        html,
    }))
}

/// `ReportMailer#weekly`.
async fn weekly(pool: &PgPool, args: &Value) -> Result<Option<Mail>, Failure> {
    let Some((to, account, ws, date)) = report_target(pool, args).await? else {
        return Ok(None);
    };
    let mut conn = pool.acquire().await?;
    let week = reports::week(&mut conn, &ws, &account.preferences, date).await?;
    drop(conn);
    let url = app_url(account.id, "/report");
    let heading = format!("Week of {}", week.start.format("%-d %B"));
    let counts = format!(
        "{} focus sessions of 25 min or more, {} minutes in focus sessions, {} tasks done.",
        week.flow_sessions(),
        week.focus_minutes(),
        week.completed.len()
    );
    let line = |p: &crate::reports::ProjectTime| {
        let marks: Vec<String> = [
            p.project.keyword.as_ref().map(|k| format!("#{k}")),
            p.project.archived.then(|| "archived".to_string()),
        ]
        .into_iter()
        .flatten()
        .collect();
        let name = if marks.is_empty() {
            p.project.name.clone()
        } else {
            format!("{} ({})", p.project.name, marks.join(", "))
        };
        format!("{name}: {} tasks, {} min", p.tasks, p.minutes)
    };

    let mut text = format!("{heading}\n\n{counts}\n");
    for project in &week.by_project {
        text.push_str(&format!("- {}\n", line(project)));
    }
    text.push_str(&format!("\n{url}\n"));

    let mut html = format!("<h2>{}</h2>\n<p>{}</p>\n", esc(&heading), esc(&counts));
    if let Some(peak) = week.peak_day {
        html.push_str(&format!("  <p>Peak day: {}.</p>\n", peak.format("%A")));
    }
    if !week.by_project.is_empty() {
        html.push_str("  <ul>\n");
        for project in &week.by_project {
            html.push_str(&format!("      <li>{}</li>\n", esc(&line(project))));
        }
        html.push_str("  </ul>\n");
    }
    html.push_str(&format!(
        "<p><a href=\"{}\">Open the report</a></p>\n",
        esc(&url)
    ));

    Ok(Some(Mail {
        to,
        subject: format!(
            "Your week: {} focus sessions, {} tasks done",
            week.flow_sessions(),
            week.completed.len()
        ),
        text,
        html,
    }))
}
