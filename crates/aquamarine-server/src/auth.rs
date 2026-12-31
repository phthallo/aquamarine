//! Who is asking and in which workspace, as `Api::V1::BaseController` and
//! the `Authentication` concern decide it, from the `sessions` rows Rails
//! writes. The API reads only `Authorization: Bearer`; the browser
//! controllers also read the signed `session_token` cookie
//! ([`browser_session`]).
use std::collections::HashMap;
use std::marker::PhantomData;
use std::net::{IpAddr, SocketAddr};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::extract::{ConnectInfo, FromRequestParts, Query};
use axum::http::request::Parts;
use axum::http::{HeaderMap, Method, StatusCode, header};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{NaiveDateTime, TimeDelta, Utc};
use chrono_tz::Tz;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool, Row};
use unicode_general_category::{GeneralCategory, get_general_category};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

use crate::key_ring::TokenSecret;
use crate::routes::sealed;
use crate::{ApiError, AppState, preferences, time};

/// `ApiScope::READ`, in `ApiScope::FAMILIES` order.
pub const READ_SCOPES: &[&str] = &[
    "read:notes",
    "read:tasks",
    "read:projects",
    "read:routines",
    "read:tags",
    "read:calendar",
    "read:focus",
    "read:notifications",
    "read:workspace",
    "read:settings",
    "read:extensions",
];

/// `ApiScope::ALL`.
pub const ALL_SCOPES: &[&str] = &[
    "read:notes",
    "write:notes",
    "read:tasks",
    "write:tasks",
    "read:projects",
    "write:projects",
    "read:routines",
    "write:routines",
    "read:tags",
    "write:tags",
    "read:calendar",
    "write:calendar",
    "read:focus",
    "write:focus",
    "read:notifications",
    "write:notifications",
    "read:workspace",
    "write:workspace",
    "read:settings",
    "write:settings",
    "read:extensions",
    "write:extensions",
    "publish:notes",
    "run:workflows",
    "propose:workflows",
    "browser:tasks",
    "suggest:notes",
    "suggest:tasks",
    "suggest:projects",
    "suggest:routines",
    "suggest:calendar",
    "suggest:extensions",
    "suggest:publishing",
];

/// Scopes for an outside client of the member's: an extension never
/// declares them, so neither its token nor its workflows hold them.
pub const OUTSIDE_SCOPES: &[&str] = &["run:workflows", "propose:workflows", "browser:tasks"];

/// Whether an extension may not declare `scope`: one of [`OUTSIDE_SCOPES`],
/// or a suggestion, which only an MCP client makes, or an exception to one.
pub fn outside_scope(scope: &str) -> bool {
    OUTSIDE_SCOPES.contains(&scope)
        || scope.starts_with("suggest:")
        || scope.starts_with(EXCEPT_EXTENSION)
}

/// The scope that lets a token suggest what `change` lets one do; `None`
/// where nothing can wait as a suggestion. It never covers `change`, so a
/// check that knows nothing of suggestions refuses the write.
pub fn suggest_scope(change: &str) -> Option<String> {
    match change {
        "publish:notes" => return Some("suggest:publishing".into()),
        "run:workflows" => return Some("propose:workflows".into()),
        _ => {}
    }
    let scope = format!("suggest:{}", change.strip_prefix("write:")?);
    known_scope(&scope).then_some(scope)
}

/// What a token may do where a tool needs a scope.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Grant {
    Denied,
    /// The write waits for the member.
    Suggest,
    Allowed,
}

/// The broad extension scopes, each of which may be narrowed to one
/// extension as `<scope>:<extension id>`.
const EXTENSION_SCOPES: &[&str] = &["read:extensions", "write:extensions", "suggest:extensions"];

/// `except:extensions:<id>`: the token's broad extension scopes don't reach
/// this extension, only its narrow ones do.
pub const EXCEPT_EXTENSION: &str = "except:extensions:";

/// An extension's `theme.save`, which the app runs itself: no route takes
/// it, so a token holding it can change nothing on the server.
pub const THEME_SCOPE: &str = "write:settings:theme";

/// A scope in `ALL_SCOPES`, `THEME_SCOPE`, or one of `EXTENSION_SCOPES` or
/// `except:extensions` narrowed to one extension's records.
pub fn known_scope(scope: &str) -> bool {
    ALL_SCOPES.contains(&scope)
        || scope == THEME_SCOPE
        || narrowed(scope).is_some()
        || scope
            .strip_prefix(EXCEPT_EXTENSION)
            .is_some_and(crate::routes::extensions::routable)
}

/// The broad scope of a narrow extension scope.
fn narrowed(scope: &str) -> Option<&'static str> {
    EXTENSION_SCOPES.iter().copied().find(|broad| {
        scope
            .strip_prefix(broad)
            .and_then(|rest| rest.strip_prefix(':'))
            .is_some_and(crate::routes::extensions::routable)
    })
}

/// The scope that covers one extension's records only.
pub fn extension_scope(broad: &str, extension_id: &str) -> String {
    format!("{broad}:{extension_id}")
}

/// Whether a token with `scopes` holds `wanted`. A broad extension scope is
/// held only where no `except:extensions:<id>` takes something away from it.
pub fn holds(scopes: &[String], wanted: &str) -> bool {
    let mut excepted = scopes
        .iter()
        .filter_map(|scope| scope.strip_prefix(EXCEPT_EXTENSION));
    if let Some(broad) = narrowed(wanted) {
        let own = excepted.any(|id| extension_scope(broad, id) == wanted);
        return scopes.iter().any(|granted| {
            covers(granted, wanted) && !(own && EXTENSION_SCOPES.contains(&granted.as_str()))
        });
    }
    scopes.iter().any(|granted| covers(granted, wanted))
        && (!EXTENSION_SCOPES.contains(&wanted)
            || excepted.all(|id| holds(scopes, &extension_scope(wanted, id))))
}

/// Scopes that hold nothing which `a` and `b` do not both hold.
pub(crate) fn common(a: &[String], b: &[String]) -> Vec<String> {
    let mut both: Vec<String> = Vec::new();
    for (own, other) in [(a, b), (b, a)] {
        for scope in own {
            let kept = scope.starts_with(EXCEPT_EXTENSION) || holds(other, scope);
            if kept && !both.contains(scope) {
                both.push(scope.clone());
            }
        }
    }
    both
}

/// Whether `granted` covers `wanted`: the same scope, or a broad extension
/// scope covering a narrow one. A narrow scope never covers the broad one.
/// A scope that changes also covers suggesting the same change.
pub fn covers(granted: &str, wanted: &str) -> bool {
    let direct = |wanted: &str| granted == wanted || narrowed(wanted) == Some(granted);
    direct(wanted)
        || match wanted.strip_prefix("suggest:") {
            Some("publishing") => direct("publish:notes"),
            Some(area) => direct(&format!("write:{area}")),
            None => false,
        }
}

/// "Scopes must be from …", naming the narrow extension scopes too.
pub fn scopes_message() -> String {
    format!(
        "Scopes must be from {}, read:extensions:<id>, suggest:extensions:<id>, write:extensions:<id> or except:extensions:<id>",
        ALL_SCOPES.join(", ")
    )
}

pub(crate) const BROWSER_LIFETIME: TimeDelta = TimeDelta::days(30);
/// `Session::WEB_APP_NAME`: the device session `/:account_id/app` hands the
/// web app.
pub(crate) const WEB_APP_NAME: &str = "Web app";

/// A token's name as a device or an MCP client sent it: without control
/// characters, bidi controls and the zero-width space, word joiner and
/// byte order mark, trimmed and cut to 60 characters. Joiners and emoji tag
/// characters stay: emoji sequences, flags and Persian and Indic names need
/// them. Refused when nothing is left, or, as a courtesy, when it reads
/// "Workflow:"; what marks a workflow's task is `tasks.created_by_kind`.
pub(crate) fn token_name(raw: &str) -> Result<String, &'static str> {
    let cleaned: String = raw.chars().filter(|c| !stripped(*c)).collect();
    let cut = cleaned.trim().chars().count() > 60;
    let name: String = cleaned.trim().chars().take(60).collect();
    // A cut inside an emoji sequence can leave a joiner, variation selector
    // or tag character with nothing after it. Uncut, these end whole
    // sequences, such as a heart's selector or a flag's cancel tag.
    let name = if cut {
        name.trim_end_matches(|c: char| {
            matches!(c, '\u{200D}' | '\u{FE00}'..='\u{FE0F}' | '\u{E0020}'..='\u{E007F}' | '\u{E0100}'..='\u{E01EF}')
        })
    } else {
        &name
    };
    let name = name.trim_end().to_string();
    if name.is_empty() {
        return Err("Name can't be blank");
    }
    if passes_for_workflow(&name) {
        return Err("A token's name can't start with \"Workflow:\"");
    }
    Ok(name)
}

/// The [`token_name`] of a token that someone makes. The web app's own token
/// is known by its name, so no other takes it.
pub(crate) fn new_token_name(raw: &str) -> Result<String, &'static str> {
    let name = token_name(raw)?;
    if name.eq_ignore_ascii_case(WEB_APP_NAME) {
        return Err("A token's name can't be \"Web app\"");
    }
    Ok(name)
}

/// The characters [`token_name`] takes out of a name.
pub(crate) fn stripped(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{061c}'
                | '\u{200b}'
                | '\u{200e}'
                | '\u{200f}'
                | '\u{202a}'..='\u{202e}'
                | '\u{2060}'
                | '\u{2066}'..='\u{2069}'
                | '\u{feff}'
        )
}

/// Whether `name` reads "workflow", optional spaces and a colon once
/// compatibility-folded (full-width forms), lower-cased and stripped of
/// invisible format characters and marks and of the Cyrillic, Greek and
/// other look-alikes in [`look_alike`]. Only a courtesy: it cannot know
/// every look-alike.
fn passes_for_workflow(name: &str) -> bool {
    let folded: String = name
        .nfkc()
        .filter(|c| {
            !matches!(
                get_general_category(*c),
                GeneralCategory::Format | GeneralCategory::NonspacingMark
            ) && !matches!(c, '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{2800}')
        })
        .flat_map(char::to_lowercase)
        .map(look_alike)
        .collect();
    folded
        .strip_prefix("workflow")
        .is_some_and(|rest| rest.trim_start().starts_with(':'))
}

/// The ASCII letter or colon a character is drawn like, for the letters
/// of "workflow:" after NFKC and lower-casing; NFKC already folds the
/// full-width and mathematical forms.
fn look_alike(c: char) -> char {
    match c {
        // Cyrillic and Greek omega, Cyrillic we, small capital w.
        'ѡ' | 'ω' | 'ԝ' | 'ᴡ' => 'w',
        // Cyrillic, Greek and Armenian o, small capital o, and the zero of
        // the Latin, Arabic, N'Ko, Indic, Thai, Lao, Tibetan, Myanmar, Khmer
        // and Mongolian digits.
        'о' | 'ο' | 'օ' | 'ᴏ' | '0' | '٠' | '۰' | '߀' | '०' | '০' | '੦' | '૦' | '୦' | '௦' | '౦'
        | '೦' | '൦' | '๐' | '໐' | '༠' | '၀' | '០' | '᠐' => 'o',
        // Cyrillic ghe, small capital r.
        'г' | 'ʀ' => 'r',
        // Cyrillic ka, Greek kappa, small capital k.
        'к' | 'κ' | 'ᴋ' => 'k',
        // Greek digamma, small capital f.
        'ϝ' | 'ꜰ' => 'f',
        // Cyrillic palochka and i, Greek iota (a capital lowered), dental
        // click, dotless i, a capital I lowered, small capital l, the digit
        // one and the vertical bar.
        'ӏ' | 'і' | 'ι' | 'ǀ' | 'ı' | 'i' | 'ʟ' | '1' | '|' => 'l',
        // Ratio, modifier colons, Armenian full stop, Hebrew sof pasuq,
        // Syriac, runic and Ethiopic colons, presentation colon.
        '∶' | '꞉' | '˸' | 'ː' | '։' | '׃' | '܃' | '܄' | '᛬' | '፥' | '︓' => ':',
        other => other,
    }
}
const MARK_USED_EVERY: TimeDelta = TimeDelta::minutes(10);

/// The days without use after which a new agent's token is signed out.
pub(crate) const IDLE_DAYS: i32 = 90;
/// What the member may pick instead; 0 is never.
pub(crate) const IDLE_CHOICES: &[i32] = &[30, 90, 365, 0];
/// Whether the `sessions` row was unused for its `idle_days` at `$1`, as
/// [`Session::idle`] decides it. One never used counts from when it was made.
pub(crate) const IDLE_SQL: &str = "(kind = 'device' AND NOT interactive AND extension_id IS NULL \
     AND scopes IS NOT NULL AND COALESCE(idle_days, 0) > 0 \
     AND COALESCE(last_used_at, created_at) <= $1::timestamp - make_interval(days => idle_days))";

/// Whether `email` runs this server: listed, comma-separated, in
/// `AQUAMARINE_OPERATOR_EMAILS`. Every stored identity email was proven
/// by a sign-in code, GitHub's verified primary address, or a Google
/// account (for an operator address, only one Google is authoritative for:
/// `sessions::google_match`), and none is ever changed afterwards, so the
/// address can stand for the person.
pub(crate) fn operator(email: &str) -> bool {
    operator_in(
        std::env::var("AQUAMARINE_OPERATOR_EMAILS").ok().as_deref(),
        email,
    )
}

fn operator_in(list: Option<&str>, email: &str) -> bool {
    let email = email.trim();
    !email.is_empty()
        && list.is_some_and(|list| {
            list.split(',')
                .map(str::trim)
                .any(|entry| entry.eq_ignore_ascii_case(email))
        })
}

/// What a scoped token needs for one verb of a controller (`ApiScope::RULES`).
pub enum Rule {
    /// Every one of these scopes.
    All(&'static [&'static str]),
    /// Any read scope; the controller trims its answer.
    AnyRead,
    /// No rule: every scoped token is refused.
    Refused,
    /// The controller skips `require_scope` and checks the token itself
    /// (`ExtensionDataAccess`).
    Own,
}

/// A controller under api/v1, for the scope check.
pub trait Controller {
    /// Its path under api/v1, as the refusals name it.
    const PATH: &'static str;
    const READ: Rule;
    const WRITE: Rule;
    /// Whether a key-carrying (aqm_) token reaches it
    /// (`Session::KEY_TOKEN_CONTROLLERS`).
    const KEY_TOKENS: bool = false;
    const STORAGE: Storage = Storage::Plain;
    /// What a self-hosted runner's session reaches here, by verb: `Own`
    /// lets it in for the handler to check further, anything else refuses
    /// it. It holds no scopes, so `READ` and `WRITE` never apply to it.
    const RUNNER_READ: Rule = Rule::Refused;
    const RUNNER_WRITE: Rule = Rule::Refused;
    /// Whether the capture box's token may write here. It reaches nothing
    /// else, whatever `READ` and `WRITE` say.
    const CAPTURE_WRITE: bool = false;
}

/// `sessions.kind` of a self-hosted runner.
pub const RUNNER: &str = "runner";

/// `sessions.kind` of the phone's capture box.
pub const CAPTURE: &str = "capture";

/// How a controller's writes keep their text, for [`refuse_plain_copy`].
pub enum Storage {
    Plain,
    /// End-to-end encrypted, or checked by the controller itself.
    Sealed,
    /// Encrypted while this core collection is.
    SealedWhen(&'static str),
}

/// Counts failed aqm_ token checks per address (`TokenThrottle`), in
/// memory: a restart clears it, as a Rails cache restart would.
#[derive(Default)]
pub struct Throttle {
    failures: Mutex<HashMap<IpAddr, (u32, Instant)>>,
}

impl Throttle {
    const LIMIT: u32 = 20;
    const WINDOW: Duration = Duration::from_secs(600);

    fn blocked(&self, ip: Option<IpAddr>) -> bool {
        let Some(ip) = ip else { return false };
        let mut failures = self.failures.lock().unwrap_or_else(|e| e.into_inner());
        match failures.get(&ip) {
            Some((_, since)) if since.elapsed() >= Self::WINDOW => {
                failures.remove(&ip);
                false
            }
            Some((count, _)) => *count >= Self::LIMIT,
            None => false,
        }
    }

    fn failed(&self, ip: Option<IpAddr>) {
        let Some(ip) = ip else { return };
        let mut failures = self.failures.lock().unwrap_or_else(|e| e.into_inner());
        failures.retain(|_, (_, since)| since.elapsed() < Self::WINDOW);
        failures.entry(ip).or_insert((0, Instant::now())).0 += 1;
    }
}

type RateKey = (&'static str, Option<IpAddr>, Option<Uuid>);

/// Rails' `rate_limit`: requests counted per limit name and address in a
/// window that opens with the first one (`cache.increment` with
/// `expires_in`). In memory, like [`Throttle`].
#[derive(Default)]
pub struct RateLimits {
    counts: Mutex<HashMap<RateKey, (u32, Instant)>>,
}

impl RateLimits {
    /// Counts this request; true when it is over `to` in `within`.
    pub fn exceeded(
        &self,
        name: &'static str,
        ip: Option<IpAddr>,
        to: u32,
        within: Duration,
    ) -> bool {
        self.exceeded_for(name, ip, None, to, within)
    }

    /// [`Self::exceeded`], counted per address and record, as a `by:` of
    /// `"#{ip}:#{record.id}"` does.
    pub fn exceeded_for(
        &self,
        name: &'static str,
        ip: Option<IpAddr>,
        record: Option<Uuid>,
        to: u32,
        within: Duration,
    ) -> bool {
        let mut counts = self.counts.lock().unwrap_or_else(|e| e.into_inner());
        counts.retain(|(limit, _, _), (_, since)| *limit != name || since.elapsed() < within);
        let entry = counts
            .entry((name, ip, record))
            .or_insert((0, Instant::now()));
        entry.0 += 1;
        entry.0 > to
    }
}

pub struct Session {
    pub id: Uuid,
    pub identity_id: Uuid,
    kind: String,
    name: Option<String>,
    scopes: Option<Vec<String>>,
    account_id: Option<Uuid>,
    extension_id: Option<String>,
    secret_digest: Option<String>,
    expires_at: Option<NaiveDateTime>,
    created_at: NaiveDateTime,
    last_used_at: Option<NaiveDateTime>,
    last_used_ip: Option<String>,
    /// `sessions.interactive`: made by the person signing in.
    interactive: bool,
    /// `sessions.idle_days`: null where it never ends for lack of use.
    idle_days: Option<i32>,
    /// `sessions.client`: the client whose token made this one.
    client: Option<String>,
    /// An aqm_ token's secret, which opens the keys it carries.
    secret: Option<TokenSecret>,
    /// The plain token this request signed in with.
    presented: Option<String>,
    /// Read with the session row, so an extractor needs no second query.
    email_address: String,
    user: Option<User>,
}

impl Session {
    /// What the member's own agent `id` may do beside their outside agents: as much as
    /// one signed in with the level Change and no more (`access.rs`), so not publish,
    /// start workflows, use the browser or see the workspace and settings. It signs in
    /// nowhere, so only channels ask it.
    pub(crate) fn own_agent(id: Uuid, name: &str, account: Uuid) -> Self {
        let scopes = ALL_SCOPES.iter().filter(|scope| {
            (scope.starts_with("read:") || scope.starts_with("write:"))
                && !scope.ends_with(":workspace")
                && !scope.ends_with(":settings")
        });
        Self {
            id,
            identity_id: Uuid::nil(),
            kind: "agent".into(),
            name: Some(name.to_string()),
            scopes: Some(scopes.map(|scope| scope.to_string()).collect()),
            account_id: Some(account),
            extension_id: None,
            secret_digest: None,
            expires_at: None,
            created_at: NaiveDateTime::default(),
            last_used_at: None,
            last_used_ip: None,
            interactive: false,
            idle_days: None,
            client: None,
            secret: None,
            presented: None,
            email_address: String::new(),
            user: None,
        }
    }

    /// The identity's email address and its user, `None` before the profile
    /// is set up. Empty once taken.
    fn take_identity(&mut self) -> (String, Option<User>) {
        (std::mem::take(&mut self.email_address), self.user.take())
    }

    pub(crate) fn token_secret(&self) -> Option<&TokenSecret> {
        self.secret.as_ref()
    }

    pub fn kind(&self) -> &str {
        &self.kind
    }

    /// `web_app?`: the device session the web app was handed.
    pub fn web_app(&self) -> bool {
        self.kind == "device" && self.name.as_deref() == Some(WEB_APP_NAME)
    }

    /// `token_extension_id`: the extension an extension's own token acts as.
    pub fn token_extension_id(&self) -> Option<&str> {
        (self.kind == "extension")
            .then_some(self.extension_id.as_deref())
            .flatten()
    }

    /// A self-hosted runner's session, which reaches only what a device
    /// workflow run needs ([`Controller::RUNNER_READ`]).
    pub fn runner(&self) -> bool {
        self.kind == RUNNER
    }

    /// The token of the phone's capture box ([`Controller::CAPTURE_WRITE`]).
    pub fn capture(&self) -> bool {
        self.kind == CAPTURE
    }

    /// The app's own session: made by signing in (the desktop app, the web
    /// app or a browser), with every scope and not for an extension. A token
    /// the member made in Settings > Devices or over OAuth is not one, even
    /// without scopes.
    pub fn app(&self) -> bool {
        self.interactive
            && self.full()
            && !self.key_token()
            && self.kind != "extension"
            && self.extension_id.is_none()
    }

    /// Whether a program that is not the app, its runner or its capture box
    /// holds this session.
    pub(crate) fn outside(&self) -> bool {
        !self.app() && !self.runner() && !self.capture()
    }

    pub(crate) fn interactive(&self) -> bool {
        self.interactive
    }

    /// Whether the member's outside agent with this token may ask them for more access
    /// (`routes/agent_access.rs`): not one with keys, an extension's or one that
    /// another token made, which could go around a no that way.
    pub(crate) fn asks(&self) -> bool {
        self.kind == "device"
            && !self.interactive
            && self.scopes.is_some()
            && self.extension_id.is_none()
            && self.client.is_none()
            && !self.key_token()
    }

    /// This session with `also` too, for one call that was checked to stay in what its
    /// member allowed. It has no secret, and must not become a [`Self::writer`]: a
    /// workflow that the call starts reaches only what the token does.
    pub(crate) fn lent(&self, also: &[String]) -> Self {
        let mut scopes = self.scopes.clone().unwrap_or_default();
        scopes.extend(also.iter().cloned());
        Self {
            id: self.id,
            identity_id: self.identity_id,
            kind: self.kind.clone(),
            name: self.name.clone(),
            scopes: Some(scopes),
            account_id: self.account_id,
            extension_id: self.extension_id.clone(),
            secret_digest: self.secret_digest.clone(),
            expires_at: self.expires_at,
            created_at: self.created_at,
            last_used_at: self.last_used_at,
            last_used_ip: self.last_used_ip.clone(),
            interactive: self.interactive,
            idle_days: self.idle_days,
            client: self.client.clone(),
            secret: None,
            presented: None,
            email_address: String::new(),
            user: None,
        }
    }

    /// Whether this is an aqm_ token, which carries collection keys.
    pub fn key_token(&self) -> bool {
        self.secret_digest.as_deref().is_some_and(|d| !d.is_empty())
    }

    pub fn scopes(&self) -> Option<&[String]> {
        self.scopes.as_deref()
    }

    /// The workspace a scoped token is bound to.
    pub fn account_id(&self) -> Option<Uuid> {
        self.account_id
    }

    /// The name the tasks this token makes are marked with, or `fallback`
    /// when it has none; `None` for the person's own app or browser session
    /// and for extension tokens.
    pub fn agent_name<'a>(&'a self, fallback: &'a str) -> Option<&'a str> {
        (!self.unrestricted() && self.extension_id.is_none()).then(|| {
            self.name
                .as_deref()
                .filter(|n| !n.trim().is_empty())
                .unwrap_or(fallback)
        })
    }

    /// The name the changes this session makes over MCP are recorded under.
    pub(crate) fn client_name(&self) -> &str {
        self.name
            .as_deref()
            .filter(|n| !n.trim().is_empty())
            .unwrap_or("MCP client")
    }

    /// The client this session's changes count for, whatever name it gave a
    /// token that it made.
    pub(crate) fn client(&self) -> &str {
        self.client.as_deref().unwrap_or(self.client_name())
    }

    /// The extension a token was made for, whatever its kind.
    pub fn extension_id(&self) -> Option<&str> {
        self.extension_id.as_deref()
    }

    fn expired(&self, now: NaiveDateTime) -> bool {
        self.expires_at.is_some_and(|at| at <= now)
            || (self.kind == "browser" && self.created_at < now - BROWSER_LIFETIME)
            || self.idle(now)
    }

    /// An outside agent's token that nobody used for its `idle_days`.
    fn idle(&self, now: NaiveDateTime) -> bool {
        let agent = self.kind == "device"
            && !self.interactive
            && self.extension_id.is_none()
            && self.scopes.is_some();
        let days = self.idle_days.filter(|days| agent && *days > 0);
        days.is_some_and(|days| {
            self.last_used_at.unwrap_or(self.created_at) <= now - TimeDelta::days(days.into())
        })
    }

    /// When this session stops working, if it ever does.
    pub(crate) fn ends_at(&self) -> Option<NaiveDateTime> {
        let lifetime = (self.kind == "browser").then(|| self.created_at + BROWSER_LIFETIME);
        match (self.expires_at, lifetime) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
    }

    /// The plain token this request signed in with, for a plain token.
    pub(crate) fn presented(&self) -> Option<&str> {
        self.presented.as_deref()
    }

    /// Whether this is the member's own full session: no scope list, and not
    /// an extension's or a key token. Its writes start full runs of the
    /// member's workflows, and only it may choose the clients that do too.
    pub fn members_own(&self) -> bool {
        self.full() && self.extension_id.is_none() && !self.key_token()
    }

    /// The session as the changes it makes keep it. An extension's token
    /// reaches its own extension's records whatever its scopes say. What the
    /// member wrote in the capture box counts as their own, as it does when
    /// the open app sends it.
    pub fn writer(&self) -> crate::changes::Writer {
        let scopes = (!self.members_own() && !self.capture()).then(|| {
            let mut scopes = match &self.scopes {
                Some(scopes) => scopes.clone(),
                None => ALL_SCOPES.iter().map(|s| s.to_string()).collect(),
            };
            if let Some(extension) = self.token_extension_id() {
                for broad in ["read:extensions", "write:extensions"] {
                    scopes.push(extension_scope(broad, extension));
                }
            }
            scopes
        });
        crate::changes::Writer {
            id: self.id,
            identity: self.identity_id,
            scopes,
            app: self.app(),
            call: self.outside().then(|| crate::changes::Call {
                id: Uuid::new_v4(),
                client: self.client().to_string(),
            }),
        }
    }

    /// A token without a scope list has every scope.
    pub fn full(&self) -> bool {
        self.scopes.is_none()
    }

    /// Every scope, in every workspace, and not made for an extension.
    pub fn unrestricted(&self) -> bool {
        self.full() && self.account_id.is_none() && self.extension_id.is_none()
    }

    pub fn allows(&self, scope: &str) -> bool {
        self.scopes
            .as_ref()
            .is_none_or(|scopes| holds(scopes, scope))
    }

    /// A scope that this token holds and `other` doesn't, if there is one.
    pub(crate) fn beyond(&self, other: &Session) -> Option<String> {
        // Each extension that either names, and one that neither does.
        let mut extensions = vec!["another"];
        for scope in [self, other]
            .iter()
            .filter_map(|s| s.scopes.as_ref())
            .flatten()
        {
            let named = scope.strip_prefix(EXCEPT_EXTENSION);
            let narrow = || scope.strip_prefix(narrowed(scope)?)?.strip_prefix(':');
            extensions.extend(named.or_else(narrow));
        }
        let narrow = extensions.iter().flat_map(|id| {
            let of = |broad: &&str| extension_scope(broad, id);
            EXTENSION_SCOPES.iter().map(of).collect::<Vec<_>>()
        });
        let all = ALL_SCOPES.iter().map(|scope| scope.to_string());
        all.chain(narrow)
            .find(|scope| self.allows(scope) && !other.allows(scope))
    }

    /// What this token may do with a tool that needs `scope`. Of the scopes
    /// with a suggest form, `run:workflows` is left out: a workflow's
    /// proposal has a tool of its own.
    pub fn grant(&self, scope: &str) -> Grant {
        if self.allows(scope) {
            Grant::Allowed
        } else if scope != "run:workflows"
            && suggest_scope(scope).is_some_and(|suggest| self.allows(&suggest))
        {
            Grant::Suggest
        } else {
            Grant::Denied
        }
    }

    /// The refusal of a REST request without the scopes `missing`. A write
    /// that this token may only suggest names the way that can wait.
    pub fn refusal(&self, missing: &[&str]) -> ApiError {
        let suggests = missing.iter().any(|s| self.grant(s) == Grant::Suggest);
        let (error, code) = if suggests {
            (
                "Nothing was changed. This token can only suggest changes here, and this request can't wait as a suggestion. Suggest it with an MCP tool."
                    .to_string(),
                "suggest_only",
            )
        } else {
            (
                format!("scope {} required", missing.join(" ")),
                "scope_required",
            )
        };
        ApiError::with(
            StatusCode::FORBIDDEN,
            json!({ "error": error, "code": code, "scopes": missing }),
        )
    }

    /// For routes that act on whole workspaces (making or deleting one): a
    /// token bound to a workspace, limited to scopes or made for an
    /// extension is refused, whichever workspace it names.
    pub(crate) fn require_unrestricted(&self) -> Result<(), ApiError> {
        if self.unrestricted() {
            Ok(())
        } else {
            Err(ApiError::forbidden(
                "only the app's own sessions can create or delete a workspace",
            ))
        }
    }
}

pub struct User {
    pub id: Uuid,
    pub name: String,
    pub ai_enabled: bool,
}

pub struct Account {
    pub id: Uuid,
    pub name: String,
    /// For a request, the workspace's keys merged with the signed-in
    /// member's own ([`preferences::merge`]); for a job, the workspace's.
    pub preferences: Value,
    pub onboarded_at: Option<NaiveDateTime>,
}

/// A request that passed authentication, found its workspace and holds the
/// scopes controller `C` needs.
pub struct Ctx<C> {
    pub session: Session,
    pub email_address: String,
    pub user: User,
    pub account: Account,
    /// The workspace's zone, which times in answers are written in.
    pub zone: Tz,
    controller: PhantomData<C>,
}

impl<C: Controller> FromRequestParts<AppState> for Ctx<C> {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        refuse_token_in_query(parts)?;
        let mut session = authenticate(parts, state, remote_ip(parts)).await?;
        let (email_address, user) = session.take_identity();
        let user = user.ok_or_else(|| ApiError::forbidden("profile incomplete"))?;

        let requested = requested_account(parts);
        let account = workspace_for(&state.pool, &session, user.id, requested.as_deref())
            .await?
            .ok_or_else(|| ApiError::forbidden("no workspace"))?;
        require_scope::<C>(&session, &parts.method)?;
        if matches!(parts.method, Method::POST | Method::PUT | Method::PATCH) {
            refuse_plain_copy::<C>(&state.pool, &session, account.id).await?;
        }

        crate::activity::record(
            &state.pool,
            &session,
            user.id,
            crate::activity::platform(parts),
        )
        .await;

        let zone = time::zone_of(&account.preferences);
        Ok(Self {
            session,
            email_address,
            user,
            account,
            zone,
            controller: PhantomData,
        })
    }
}

/// A signed-in request to a controller that skips `set_account` (signing
/// out, the profile, workspaces): the session and its user, if the identity
/// has one yet, after the scope check.
pub struct Signed<C> {
    pub session: Session,
    pub email_address: String,
    pub user: Option<User>,
    controller: PhantomData<C>,
}

impl<C: Controller> FromRequestParts<AppState> for Signed<C> {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        refuse_token_in_query(parts)?;
        let mut session = authenticate(parts, state, remote_ip(parts)).await?;
        let (email_address, user) = session.take_identity();
        require_scope::<C>(&session, &parts.method)?;
        Ok(Self {
            session,
            email_address,
            user,
            controller: PhantomData,
        })
    }
}

/// A request to an action that allows unauthenticated access. Rails still
/// resumes any session it carries, which marks the session used and counts
/// a failed aqm_ token, but the action does not use it.
pub struct Visitor {
    pub ip: Option<IpAddr>,
    pub user_agent: Option<String>,
}

impl FromRequestParts<AppState> for Visitor {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        refuse_token_in_query(parts)?;
        let ip = remote_ip(parts);
        let _ = authenticate(parts, state, ip).await;
        let user_agent = parts
            .headers
            .get("user-agent")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        Ok(Self { ip, user_agent })
    }
}

/// `Authentication#resume_session` for the browser controllers under
/// `ApplicationController`: a plain bearer token, else the signed
/// `session_token` cookie. A request that sends a bearer token is signed in
/// by that token alone, so a scoped, extension or key token is never
/// widened to the cookie the browser sends along. Only an unrestricted
/// token signs in here. An aqm_ token is not counted as a failed check.
pub(crate) async fn browser_session(
    parts: &Parts,
    state: &AppState,
) -> Result<Option<Session>, ApiError> {
    let ip = remote_ip(parts).map(|ip| ip.to_string());
    if let Some(token) = bearer_token(&parts.headers) {
        if token.starts_with("aqm_") {
            return Ok(None);
        }
        // The browser routes link sign-in methods and make workspaces, so a
        // token limited to scopes, a workspace or an extension stays out.
        let session = resume(&state.pool, token, ip.as_deref()).await?;
        return Ok(session.filter(Session::unrestricted));
    }
    let Some(token) = crate::browser::signed_session_token(&parts.headers) else {
        return Ok(None);
    };
    resume(&state.pool, &token, ip.as_deref()).await
}

/// [`browser_session`]'s user: `Some(user)` for a signed-in request, the
/// user being `None` before the profile is set up.
pub(crate) async fn resume_browser(
    parts: &Parts,
    state: &AppState,
) -> Result<Option<Option<User>>, ApiError> {
    let Some(mut session) = browser_session(parts, state).await? else {
        return Ok(None);
    };
    Ok(Some(session.take_identity().1))
}

/// The `Authorization: Bearer` token, if one is sent.
pub(crate) fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .filter(|t| !t.is_empty())
}

/// A key-carrying token in a URL ends up in proxy and browser logs, so it is
/// refused before it is checked. Only a parameter whose decoded value starts
/// with the token prefix counts: a ciphertext may hold `aqm_` by chance.
pub(crate) fn refuse_token_in_query(parts: &Parts) -> Result<(), ApiError> {
    let carries_token = parts.uri.query().is_some_and(|q| {
        form_urlencoded::parse(q.as_bytes()).any(|(_, value)| value.starts_with("aqm_"))
    });
    if carries_token {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "send the token in the Authorization header, not the URL",
        ));
    }
    Ok(())
}

/// The identity's email address and its user, `None` before the profile
/// is set up.
pub(crate) async fn identity_user(
    pool: &PgPool,
    identity_id: Uuid,
) -> Result<(String, Option<User>), ApiError> {
    let row = sqlx::query(&format!(
        "SELECT {IDENTITY_COLUMNS} FROM identities i \
         LEFT JOIN users u ON u.identity_id = i.id WHERE i.id = $1"
    ))
    .bind(identity_id)
    .fetch_one(pool)
    .await?;
    Ok((row.try_get("email_address")?, user_from(&row)?))
}

const IDENTITY_COLUMNS: &str =
    "i.email_address, u.id AS user_id, u.name AS user_name, u.ai_enabled";

/// The user [`IDENTITY_COLUMNS`] read, `None` before the profile is set up.
fn user_from(row: &sqlx::postgres::PgRow) -> Result<Option<User>, sqlx::Error> {
    let Some(id) = row.try_get::<Option<Uuid>, _>("user_id")? else {
        return Ok(None);
    };
    Ok(Some(User {
        id,
        name: row.try_get("user_name")?,
        ai_enabled: row.try_get("ai_enabled")?,
    }))
}

/// `ActionDispatch::RemoteIp` with Rails' default trusted proxies: the
/// nearest address in `X-Forwarded-For` and `Client-Ip` that is not a
/// proxy, else the farthest one, else the peer. Rails' spoofing check, which
/// raises when the two headers disagree, is not ported. The headers count
/// only when a proxy sent the request: anyone connecting directly could
/// write them, and the rate limits count by this address.
pub fn remote_ip(parts: &Parts) -> Option<IpAddr> {
    let peer = parts
        .extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ConnectInfo(addr)| addr.ip());
    if let Some(direct) = peer.filter(|ip| !trusted_proxy(ip)) {
        return Some(direct);
    }
    let header_ips = |name: &str| -> Vec<IpAddr> {
        parts
            .headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(|v| {
                v.split([',', ' ', '\t'])
                    .filter_map(|ip| ip.parse().ok())
                    .collect()
            })
            .unwrap_or_default()
    };
    let mut ips: Vec<IpAddr> = header_ips("x-forwarded-for").into_iter().rev().collect();
    ips.extend(header_ips("client-ip").into_iter().rev());
    ips.iter()
        .chain(peer.iter())
        .find(|ip| !trusted_proxy(ip))
        .or(ips.last())
        .copied()
        .or(peer)
}

/// `ActionDispatch::RemoteIp::TRUSTED_PROXIES`.
fn trusted_proxy(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
        IpAddr::V6(v6) => {
            let first = v6.segments()[0];
            v6.is_loopback() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
        }
    }
}

/// `X-Aquamarine-Extension`: the id of the extension whose code asked the
/// app for this write, credited in Activity. Only the member's own session
/// may say so, since it could write the same itself.
fn made_for(headers: &axum::http::HeaderMap) -> Option<String> {
    let id = headers.get("x-aquamarine-extension")?.to_str().ok()?.trim();
    let valid = !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'));
    valid.then(|| id.to_string())
}

pub(crate) async fn authenticate(
    parts: &Parts,
    state: &AppState,
    ip: Option<IpAddr>,
) -> Result<Session, ApiError> {
    let Some(token) = bearer_token(&parts.headers) else {
        return Err(ApiError::unauthenticated());
    };
    let ip_text = ip.map(|ip| ip.to_string());
    if !token.starts_with("aqm_") {
        let session = resume(&state.pool, token, ip_text.as_deref())
            .await?
            .ok_or_else(ApiError::unauthenticated)?;
        crate::changes::set_writer(session.writer());
        if session.members_own()
            && let Some(extension) = made_for(&parts.headers)
        {
            crate::changes::set_made_for(extension);
        }
        return Ok(session);
    }
    if state.throttle.blocked(ip) {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "too many failed token checks; try again later",
        ));
    }
    match resume_key_token(&state.pool, token, ip_text.as_deref()).await? {
        Some(session) => {
            crate::changes::set_writer(session.writer());
            Ok(session)
        }
        None => {
            state.throttle.failed(ip);
            Err(ApiError::unauthenticated())
        }
    }
}

/// A session with its identity and user: the extractors need all three.
fn session_query(condition: &str) -> String {
    format!(
        "SELECT s.id, s.identity_id, s.kind, s.name, s.scopes, s.account_id, s.extension_id, \
         s.secret_digest, s.expires_at, s.created_at, s.last_used_at, s.last_used_ip, \
         s.interactive, s.idle_days, s.client, {IDENTITY_COLUMNS} FROM sessions s JOIN identities i ON i.id = s.identity_id \
         LEFT JOIN users u ON u.identity_id = i.id WHERE {condition}"
    )
}

fn session_from(row: &sqlx::postgres::PgRow) -> Result<Session, sqlx::Error> {
    let kind: String = row.try_get("kind")?;
    let scopes: Option<Vec<String>> = row.try_get("scopes")?;
    // A token made for an extension before its scopes were required, of
    // either kind, has none stored; it reaches only its own extension's
    // records, as one made with an empty list does, and never every scope.
    let extension_id: Option<String> = row.try_get("extension_id")?;
    let scopes = if kind == "extension" || extension_id.is_some() {
        Some(scopes.unwrap_or_default())
    } else {
        scopes
    };
    // A token named before names were checked is read as `token_name` would
    // have saved it, and as unnamed when that refuses it, so that the label
    // on its tasks, proposals and asks does not read like a workflow's.
    // What marks a workflow's task is `tasks.created_by_kind`.
    let name = row
        .try_get::<Option<String>, _>("name")?
        .and_then(|name| token_name(&name).ok());
    Ok(Session {
        id: row.try_get("id")?,
        identity_id: row.try_get("identity_id")?,
        kind,
        name,
        scopes,
        account_id: row.try_get("account_id")?,
        extension_id,
        secret_digest: row.try_get("secret_digest")?,
        expires_at: row.try_get("expires_at")?,
        created_at: row.try_get("created_at")?,
        last_used_at: row.try_get("last_used_at")?,
        last_used_ip: row.try_get("last_used_ip")?,
        interactive: row.try_get("interactive")?,
        idle_days: row.try_get("idle_days")?,
        client: row.try_get("client")?,
        secret: None,
        presented: None,
        email_address: row.try_get("email_address")?,
        user: user_from(row)?,
    })
}

/// What `sessions.token` stores for a plain token: its SHA-256, in hex.
pub(crate) fn token_digest(token: &str) -> String {
    hex(&Sha256::digest(token.as_bytes()))
}

/// `Session.resume` for a plain token. A key-carrying session answers only
/// to its aqm_ token.
async fn resume(pool: &PgPool, token: &str, ip: Option<&str>) -> Result<Option<Session>, ApiError> {
    let row = sqlx::query(&session_query("s.token = $1"))
        .bind(token_digest(token))
        .fetch_optional(pool)
        .await?;
    let Some(row) = row else { return Ok(None) };
    let mut session = session_from(&row)?;
    let now = Utc::now().naive_utc();
    if session.key_token() || session.expired(now) {
        return Ok(None);
    }
    mark_used(pool, &session, ip, now).await?;
    session.presented = Some(token.to_string());
    Ok(Some(session))
}

/// `Session.resume_key_token`: `aqm_<session id>.<secret>`, where the
/// session keeps the SHA-256 of the secret.
async fn resume_key_token(
    pool: &PgPool,
    token: &str,
    ip: Option<&str>,
) -> Result<Option<Session>, ApiError> {
    let Some((id, encoded)) = token.strip_prefix("aqm_").and_then(|t| t.split_once('.')) else {
        return Ok(None);
    };
    let well_formed = id.len() == 36
        && encoded.len() == 43
        && encoded
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    let (true, Ok(id)) = (well_formed, Uuid::parse_str(id)) else {
        return Ok(None);
    };
    let row = sqlx::query(&session_query("s.id = $1"))
        .bind(id)
        .fetch_optional(pool)
        .await?;
    let Some(row) = row else { return Ok(None) };
    let mut session = session_from(&row)?;
    let now = Utc::now().naive_utc();
    if !session.key_token() || session.expired(now) {
        return Ok(None);
    }
    let Ok(secret) = URL_SAFE_NO_PAD.decode(encoded) else {
        return Ok(None);
    };
    let secret = TokenSecret::new(secret);
    let digest = hex(&Sha256::digest(secret.bytes()));
    if !constant_time_eq(
        digest.as_bytes(),
        session.secret_digest.as_deref().unwrap_or("").as_bytes(),
    ) {
        return Ok(None);
    }
    session.secret = Some(secret);
    mark_used(pool, &session, ip, now).await?;
    Ok(Some(session))
}

/// The session `id`; `None` once it is signed out. Doesn't count as its use.
pub(crate) async fn session_of(
    conn: &mut PgConnection,
    id: Uuid,
) -> Result<Option<Session>, sqlx::Error> {
    let row = sqlx::query(&session_query("s.id = $1"))
        .bind(id)
        .fetch_optional(conn)
        .await?;
    let session = row.as_ref().map(session_from).transpose()?;
    let now = Utc::now().naive_utc();
    Ok(session.filter(|session| !session.expired(now)))
}

/// The sign-ins of the outside agents of `user` that reach workspace `account`,
/// oldest first; none once `user` is no member there.
pub(crate) async fn agents_of(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<Vec<Session>, sqlx::Error> {
    let rows = sqlx::query(&format!(
        "{} ORDER BY s.created_at, s.id",
        session_query(
            "u.id = $1 AND (s.account_id IS NULL OR s.account_id = $2) AND EXISTS \
             (SELECT 1 FROM memberships m WHERE m.user_id = $1 AND m.account_id = $2)"
        )
    ))
    .bind(user)
    .bind(account)
    .fetch_all(conn)
    .await?;
    let now = Utc::now().naive_utc();
    let mut agents = Vec::new();
    for row in &rows {
        let session = session_from(row)?;
        if session.outside() && session.extension_id.is_none() && !session.expired(now) {
            agents.push(session);
        }
    }
    Ok(agents)
}

/// [`Session::writer`] of the session `id`; `None` once it is signed out.
pub(crate) async fn writer_of(
    conn: &mut PgConnection,
    id: Uuid,
) -> Result<Option<crate::changes::Writer>, sqlx::Error> {
    let session = session_of(conn, id).await?;
    Ok(session.map(|session| session.writer()))
}

/// Writes at most every ten minutes per address, without touching
/// `updated_at` (Rails' `update_columns`).
async fn mark_used(
    pool: &PgPool,
    session: &Session,
    ip: Option<&str>,
    now: NaiveDateTime,
) -> Result<(), ApiError> {
    let recent = session
        .last_used_at
        .is_some_and(|at| at > now - MARK_USED_EVERY);
    if recent && session.last_used_ip.as_deref() == ip {
        return Ok(());
    }
    sqlx::query("UPDATE sessions SET last_used_at = $1, last_used_ip = $2 WHERE id = $3")
        .bind(now)
        .bind(ip)
        .bind(session.id)
        .execute(pool)
        .await?;
    Ok(())
}

/// The `X-Aquamarine-Account` header, else the `account_id` parameter.
pub(crate) fn requested_account(parts: &Parts) -> Option<String> {
    let header = parts
        .headers
        .get("x-aquamarine-account")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|v| !v.is_empty());
    if let Some(header) = header {
        return Some(header.to_string());
    }
    let Query(params) = Query::<HashMap<String, String>>::try_from_uri(&parts.uri).ok()?;
    params
        .get("account_id")
        .map(|v| v.trim())
        .filter(|v| !v.is_empty())
        .map(str::to_string)
}

/// `Session#workspace_for`: the bound workspace, else the one asked for,
/// else the user's oldest. `None` when the user has none.
pub(crate) async fn workspace_for(
    pool: &PgPool,
    session: &Session,
    user_id: Uuid,
    requested: Option<&str>,
) -> Result<Option<Account>, ApiError> {
    let id = match (session.account_id, requested) {
        (Some(bound), Some(requested)) if requested != bound.to_string() => {
            return Err(ApiError::not_found());
        }
        (Some(bound), _) => Some(bound),
        (None, Some(requested)) => {
            Some(Uuid::parse_str(requested).map_err(|_| ApiError::not_found())?)
        }
        (None, None) => None,
    };
    let base = "SELECT a.id, a.name, a.preferences, m.preferences AS member_preferences, \
                a.onboarded_at FROM accounts a \
                JOIN memberships m ON m.account_id = a.id WHERE m.user_id = $1";
    let row = match id {
        Some(id) => {
            let row = sqlx::query(&format!("{base} AND a.id = $2"))
                .bind(user_id)
                .bind(id)
                .fetch_optional(pool)
                .await?;
            Some(row.ok_or_else(ApiError::not_found)?)
        }
        None => {
            sqlx::query(&format!("{base} ORDER BY a.created_at LIMIT 1"))
                .bind(user_id)
                .fetch_optional(pool)
                .await?
        }
    };
    let Some(row) = row else { return Ok(None) };
    Ok(Some(Account {
        id: row.try_get("id")?,
        name: row.try_get("name")?,
        preferences: preferences::merge(
            &row.try_get("preferences")?,
            &row.try_get("member_preferences")?,
        ),
        onboarded_at: row.try_get("onboarded_at")?,
    }))
}

/// The app hands decrypted notes to an extension with read:notes, and a
/// token that carries keys reads them on the server. Neither may then write
/// into a store the server holds as plain text.
async fn refuse_plain_copy<C: Controller>(
    pool: &PgPool,
    session: &Session,
    account: Uuid,
) -> Result<(), ApiError> {
    let when = match C::STORAGE {
        Storage::Sealed => return Ok(()),
        Storage::Plain => None,
        Storage::SealedWhen(collection) => Some(collection),
    };
    if session.full() || !session.allows("read:notes") {
        return Ok(());
    }
    let mut conn = pool.acquire().await?;
    if !reads_decrypted_notes(&mut conn, session, account).await? {
        return Ok(());
    }
    if let Some(collection) = when
        && sealed::current_version(&mut conn, account, collection)
            .await?
            .is_some()
    {
        return Ok(());
    }
    Err(ApiError::forbidden(
        "notes are end-to-end encrypted, so this token writes only to encrypted data",
    ))
}

/// Whether this token can read note text while the workspace's notes are
/// end-to-end encrypted: an extension's token with read:notes, or an aqm_
/// token with it.
pub(crate) async fn reads_decrypted_notes(
    conn: &mut PgConnection,
    session: &Session,
    account: Uuid,
) -> Result<bool, ApiError> {
    if session.full()
        || !(session.kind == "extension" || session.key_token())
        || !session.allows("read:notes")
    {
        return Ok(false);
    }
    Ok(sealed::current_version(conn, account, "pages")
        .await?
        .is_some())
}

/// `Api::V1::BaseController#require_scope`.
fn require_scope<C: Controller>(session: &Session, method: &Method) -> Result<(), ApiError> {
    if session.runner() {
        let rule = if read_verb(method) {
            C::RUNNER_READ
        } else {
            C::RUNNER_WRITE
        };
        return match rule {
            Rule::Own => Ok(()),
            _ => Err(ApiError::forbidden(format!(
                "a runner cannot use {}",
                C::PATH
            ))),
        };
    }
    if session.capture() {
        return if C::CAPTURE_WRITE && !read_verb(method) {
            Ok(())
        } else {
            Err(ApiError::forbidden(format!(
                "the capture box cannot use {}",
                C::PATH
            )))
        };
    }
    let rule = if read_verb(method) { C::READ } else { C::WRITE };
    if session.full() || matches!(rule, Rule::Own) {
        return Ok(());
    }
    if session.key_token() && !C::KEY_TOKENS {
        return Err(ApiError::forbidden(
            "a token that carries keys reaches only pages, calendar events and extension records",
        ));
    }
    match rule {
        Rule::Own => Ok(()),
        Rule::Refused => Err(ApiError::forbidden(format!(
            "this token cannot use {}",
            C::PATH
        ))),
        Rule::AnyRead if READ_SCOPES.iter().any(|s| session.allows(s)) => Ok(()),
        Rule::AnyRead => Err(ApiError::with(
            StatusCode::FORBIDDEN,
            json!({ "error": "a read scope is required", "scopes": READ_SCOPES }),
        )),
        Rule::All(required) => {
            let missing: Vec<&str> = required
                .iter()
                .copied()
                .filter(|s| !session.allows(s))
                .collect();
            if missing.is_empty() {
                Ok(())
            } else {
                Err(session.refusal(&missing))
            }
        }
    }
}

/// `SecureRandom.urlsafe_base64(bytes)`, unpadded.
pub fn random_urlsafe(bytes: usize) -> String {
    URL_SAFE_NO_PAD.encode(crate::browser::random(bytes))
}

/// `SecureRandom.hex(bytes)`.
pub fn random_hex(bytes: usize) -> String {
    hex(&crate::browser::random(bytes))
}

/// `request.get? || request.head?`.
pub fn read_verb(method: &Method) -> bool {
    method == Method::GET || method == Method::HEAD
}

/// Lowercase hex.
pub(crate) fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(char::from(DIGITS[usize::from(byte >> 4)]));
        out.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
    }
    out
}

/// `ActiveSupport::SecurityUtils.secure_compare`: the lengths may differ
/// visibly, the contents only in constant time.
pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn query_refused(uri: &str) -> bool {
        let (parts, ()) = axum::http::Request::builder()
            .uri(uri)
            .body(())
            .unwrap()
            .into_parts();
        refuse_token_in_query(&parts).is_err()
    }

    #[test]
    fn common_scopes_hold_only_what_both_hold() {
        let list = |scopes: &[&str]| scopes.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        for (a, b, both) in [
            (
                &["read:tasks", "write:tasks"][..],
                &["read:tasks", "read:notes"][..],
                &["read:tasks"][..],
            ),
            (&["write:tasks"], &["suggest:tasks"], &["suggest:tasks"]),
            (
                &["read:extensions"],
                &["read:extensions:crm"],
                &["read:extensions:crm"],
            ),
            (
                &["read:extensions"],
                &["read:extensions", "except:extensions:crm"],
                &["read:extensions", "except:extensions:crm"],
            ),
            (&["read:tasks"], &[], &[]),
        ] {
            assert_eq!(common(&list(a), &list(b)), list(both), "{a:?} and {b:?}");
        }
    }

    #[test]
    fn only_a_parameter_holding_a_token_is_refused() {
        for refused in [
            "/mcp?token=aqm_anything",
            "/pages?access_token=aqm_x&q=a",
            "/pages?q=a&t=aqm%5Fencoded",
        ] {
            assert!(query_refused(refused), "{refused}");
        }
        for allowed in [
            "/attachments?id=1&ciphertext=v1.ID3aqm_KYj.AAAA&key_version=1",
            "/pages?q=aqm",
            "/pages",
        ] {
            assert!(!query_refused(allowed), "{allowed}");
        }
    }

    #[test]
    fn operators_are_matched_by_whole_address_ignoring_case() {
        let list = Some(" Owner@Example.com ,ops@example.org,");
        assert!(operator_in(list, "owner@example.com"));
        assert!(operator_in(list, "OPS@example.org"));
        assert!(!operator_in(list, "wner@example.com"));
        assert!(!operator_in(list, "owner@example.com.evil"));
        assert!(!operator_in(list, ""));
        assert!(!operator_in(Some(""), ""));
        assert!(!operator_in(None, "owner@example.com"));
    }

    /// Every `.rs` and `.sql` file under `dir`, lowercased.
    fn sources(dir: &std::path::Path, out: &mut Vec<(String, String)>) {
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                sources(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs" || e == "sql") {
                let text = std::fs::read_to_string(&path).unwrap().to_lowercase();
                out.push((path.display().to_string(), text));
            }
        }
    }

    // `operator` trusts that a stored identity email is the one its owner
    // proved at sign-in, so no statement may change it afterwards: neither an
    // UPDATE of identities nor an upsert's DO UPDATE sets email_address.
    #[test]
    fn no_statement_changes_an_identity_email() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut files = Vec::new();
        sources(&root.join("src"), &mut files);
        sources(&root.join("migrations"), &mut files);
        let mut updates = 0;
        for (file, text) in &files {
            for start in ["update identities", "into identities"] {
                for (at, _) in text.match_indices(start) {
                    // The statement runs to the end of its string literal, or
                    // of the line in a migration.
                    let rest = &text[at..];
                    let statement = &rest[..rest.find(['"', ';']).unwrap_or(rest.len())];
                    let set = if start == "update identities" {
                        updates += 1;
                        Some(statement)
                    } else {
                        statement.find("do update").map(|i| &statement[i..])
                    };
                    let set = set.map(|s| s.split(" where ").next().unwrap_or(s));
                    assert!(
                        !set.is_some_and(|s| s.contains("email_address")),
                        "{file} changes an identity email: {statement}"
                    );
                }
            }
        }
        assert!(updates > 0, "no UPDATE of identities found to check");
    }

    #[test]
    fn token_names_are_cleaned_and_cannot_pass_for_a_workflow() {
        let long = "x".repeat(70);
        let cut_family = format!("{}\u{1f468}\u{200d}\u{1f469}", "x".repeat(58));
        for (raw, name) in [
            ("  Phone\u{7} ", Ok("Phone".to_string())),
            (long.as_str(), Ok("x".repeat(60))),
            ("\u{1}\u{2}", Err("Name can't be blank")),
            (
                "  workflow: Tidy",
                Err("A token's name can't start with \"Workflow:\""),
            ),
            (
                "WORKFLOW:x",
                Err("A token's name can't start with \"Workflow:\""),
            ),
            ("Workflows", Ok("Workflows".to_string())),
            ("My workflow: x", Ok("My workflow: x".to_string())),
            // Bidi controls, the zero-width space, word joiner and byte
            // order mark go.
            (
                "\u{200b}Pho\u{202e}n\u{2066}e\u{2060}\u{feff}\u{200f}",
                Ok("Phone".to_string()),
            ),
            // Joiners and tag characters stay: a family emoji, the flag of
            // Scotland and a Persian name with a zero-width non-joiner.
            (
                "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467} laptop",
                Ok("\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467} laptop".to_string()),
            ),
            (
                "\u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f} phone",
                Ok(
                    "\u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f} phone"
                        .to_string(),
                ),
            ),
            ("گوشی\u{200c}ام", Ok("گوشی\u{200c}ام".to_string())),
            // Cut at 60 inside a sequence, the joiner left at the end goes;
            // a name that ends in a selector uncut keeps it.
            (
                cut_family.as_str(),
                Ok(format!("{}\u{1f468}", "x".repeat(58))),
            ),
            (
                "Phone \u{2764}\u{fe0f}",
                Ok("Phone \u{2764}\u{fe0f}".to_string()),
            ),
        ] {
            assert_eq!(token_name(raw), name, "{raw:?}");
        }
    }

    #[test]
    fn look_alikes_of_workflow_are_refused() {
        for raw in [
            "\u{200b}Workflow: Tidy",
            "Work\u{200d}flow: Tidy",
            "Workflow : Tidy",
            // Full-width letters and colon (NFKC).
            "Ｗｏｒｋｆｌｏｗ： Tidy",
            // Cyrillic о, к, г and Greek ο, κ.
            "Wоrkflow: Tidy",
            "Worкflow: Tidy",
            "Wогkflοw: Tidy",
            "Worκflow: Tidy",
            // Capital I and digit one for l, zero for o.
            "WorkfIow: Tidy",
            "Workf1ow: Tidy",
            "W0rkflow: Tidy",
            // Colon look-alikes.
            "Workflow∶ Tidy",
            "Workflow꞉ Tidy",
            "Workflow\u{fe55} Tidy",
            "Workflow\u{703} Tidy",
            "Workflow\u{16ec} Tidy",
            // Grapheme joiner and variation selector, which stay in the name.
            "Work\u{34f}flow: Tidy",
            "Wo\u{fe0f}rkflow: Tidy",
            // Hangul fillers and the blank braille pattern.
            "\u{3164}Workflow: Tidy",
            "Work\u{115f}flow: Tidy",
            "Workflow\u{2800}: Tidy",
            // Greek and Cyrillic capital I, small capitals, Arabic zero.
            "WorkfΙow: Tidy",
            "WorkfІow: Tidy",
            "ᴡᴏʀᴋꜰʟᴏᴡ: Tidy",
            "W٠rkflow: Tidy",
        ] {
            assert_eq!(
                token_name(raw),
                Err("A token's name can't start with \"Workflow:\""),
                "{raw:?}"
            );
        }
        for raw in [
            "Workflows",
            "Workflow tidy",
            "Workflow; Tidy",
            "My Workflow: x",
        ] {
            assert!(token_name(raw).is_ok(), "{raw:?}");
        }
    }

    fn from(peer: &str, forwarded: &str) -> Option<IpAddr> {
        let request = axum::http::Request::builder()
            .header("x-forwarded-for", forwarded)
            .extension(ConnectInfo(SocketAddr::new(peer.parse().unwrap(), 4000)))
            .body(())
            .unwrap();
        remote_ip(&request.into_parts().0)
    }

    #[test]
    fn forwarded_addresses_count_only_from_a_proxy() {
        let client: IpAddr = "203.0.113.7".parse().unwrap();
        assert_eq!(from("172.18.0.2", "203.0.113.7"), Some(client));
        assert_eq!(from("127.0.0.1", "198.51.100.1, 203.0.113.7"), Some(client));
        // Sent straight to the server, the header is the sender's own words.
        assert_eq!(from("203.0.113.7", "198.51.100.1"), Some(client));
    }

    fn session(
        scopes: Option<&[&str]>,
        account_id: Option<Uuid>,
        extension_id: Option<&str>,
    ) -> Session {
        Session {
            id: Uuid::new_v4(),
            identity_id: Uuid::new_v4(),
            kind: "device".into(),
            name: None,
            scopes: scopes.map(|s| s.iter().map(|s| s.to_string()).collect()),
            account_id,
            extension_id: extension_id.map(str::to_string),
            secret_digest: None,
            expires_at: None,
            created_at: crate::time::now(),
            last_used_at: None,
            last_used_ip: None,
            interactive: false,
            client: None,
            idle_days: None,
            secret: None,
            presented: None,
            email_address: String::new(),
            user: None,
        }
    }

    #[test]
    fn only_unrestricted_sessions_create_or_delete_workspaces() {
        let workspace_a = Uuid::new_v4();
        let refused = [
            session(None, Some(workspace_a), None),
            session(Some(&["write:workspace"]), Some(workspace_a), None),
            session(Some(&["write:workspace"]), None, None),
            session(None, None, Some("com.example.ext")),
        ];
        for s in refused {
            let error = s.require_unrestricted().unwrap_err();
            assert_eq!(error.status(), StatusCode::FORBIDDEN);
        }
        assert!(session(None, None, None).require_unrestricted().is_ok());
    }

    #[test]
    fn a_narrow_extension_scope_reaches_only_its_extension() {
        let narrow = session(
            Some(&["read:extensions:people", "write:extensions:people"]),
            None,
            None,
        );
        assert!(narrow.allows("read:extensions:people"));
        assert!(narrow.allows("write:extensions:people"));
        assert!(!narrow.allows("read:extensions"));
        assert!(!narrow.allows("read:extensions:recipes"));
        let broad = session(Some(&["read:extensions"]), None, None);
        assert!(broad.allows("read:extensions:people"));
        assert!(!broad.allows("write:extensions:people"));
        // The broad scope covers only a well-formed extension id.
        assert!(!broad.allows("read:extensions:"));
        assert!(!broad.allows("read:extensions:People"));
        assert!(!session(Some(&["read:notes"]), None, None).allows("read:notes:people"));
        // The theme scope reaches no route's `write:settings`.
        assert!(!session(Some(&[THEME_SCOPE]), None, None).allows("write:settings"));

        for (scope, known) in [
            (THEME_SCOPE, true),
            ("write:settings:notes", false),
            ("read:extensions:people", true),
            ("write:extensions:my-ext", true),
            ("read:extensions", true),
            ("read:extensions:", false),
            ("read:extensions:a", false),
            ("read:extensions:people:x", false),
            ("except:extensions:people", true),
            ("except:extensions", false),
            ("except:extensions:", false),
            ("read:notes:people", false),
            ("publish:notes:people", false),
        ] {
            assert_eq!(known_scope(scope), known, "{scope}");
        }
    }

    #[test]
    fn only_an_agent_left_unused_is_signed_out() {
        let now = Utc::now().naive_utc();
        let days = |n| TimeDelta::days(n);
        let agent = || Session {
            idle_days: Some(90),
            created_at: now - days(200),
            last_used_at: Some(now - days(91)),
            ..session(Some(&["read:notes"]), None, None)
        };
        assert!(agent().expired(now));
        let kept = [
            (
                "used",
                Session {
                    last_used_at: Some(now - days(89)),
                    ..agent()
                },
            ),
            (
                "never",
                Session {
                    idle_days: Some(0),
                    ..agent()
                },
            ),
            (
                "a year",
                Session {
                    idle_days: Some(365),
                    ..agent()
                },
            ),
            (
                "not an agent",
                Session {
                    idle_days: None,
                    ..agent()
                },
            ),
            (
                "full access",
                Session {
                    scopes: None,
                    ..agent()
                },
            ),
            (
                "an app",
                Session {
                    interactive: true,
                    ..agent()
                },
            ),
            (
                "a runner",
                Session {
                    kind: RUNNER.into(),
                    ..agent()
                },
            ),
            (
                "an extension",
                Session {
                    kind: "extension".into(),
                    ..agent()
                },
            ),
            (
                "new",
                Session {
                    created_at: now - days(89),
                    last_used_at: None,
                    ..agent()
                },
            ),
        ];
        for (name, session) in kept {
            assert!(!session.expired(now), "{name}");
        }
        // Never used counts from when it was added.
        assert!(
            Session {
                last_used_at: None,
                ..agent()
            }
            .expired(now)
        );
    }

    #[test]
    fn a_read_only_device_token_is_refused_on_a_write() {
        use crate::routes::pages::PagesController;
        let reader = session(Some(&["read:notes"]), None, None);
        assert!(require_scope::<PagesController>(&reader, &Method::GET).is_ok());
        let error = require_scope::<PagesController>(&reader, &Method::POST).unwrap_err();
        assert_eq!(error.status(), StatusCode::FORBIDDEN);
        assert_eq!(error.body()["scopes"], serde_json::json!(["write:notes"]));

        // A token made without a scope list keeps full access.
        let full = session(None, None, None);
        assert!(require_scope::<PagesController>(&full, &Method::POST).is_ok());
    }
}
