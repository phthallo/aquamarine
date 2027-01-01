//! URLs users type that the server sends requests to (Rails'
//! `OutboundUrl`): webhooks, model providers and web search, and the URLs a
//! workflow's `web_fetch` requests. Loopback,
//! private and link-local addresses are refused unless
//! `AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS` is true (webhooks:
//! `AQUAMARINE_WEBHOOKS_ALLOW_PRIVATE_HOSTS`), and a request connects to
//! the addresses that passed the check, so the name cannot resolve
//! somewhere else in between. A URL a model chose ([`chosen`]) is checked
//! whatever either variable says.
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde_json::Value;

/// `OutboundUrl.private_hosts_allowed?`: `AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS`
/// cast as an ActiveModel boolean, for model providers, web search, MCP
/// servers and integrations. Unset means off.
pub fn private_hosts_allowed() -> bool {
    flag("AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS")
}

/// Whether webhooks may be saved for and delivered to private and local
/// addresses: `AQUAMARINE_WEBHOOKS_ALLOW_PRIVATE_HOSTS`, off when unset.
pub fn webhook_private_hosts_allowed() -> bool {
    flag("AQUAMARINE_WEBHOOKS_ALLOW_PRIVATE_HOSTS")
}

fn flag(name: &str) -> bool {
    std::env::var(name)
        .ok()
        .and_then(|v| crate::params::boolean(&Value::String(v)))
        .unwrap_or(false)
}

/// The longest wait that [`retry_after`] answers, whatever a service asks.
const LONGEST_WAIT: Duration = Duration::from_secs(24 * 60 * 60);

/// How long a service asks to wait, from a `Retry-After` header or a field like
/// it: whole seconds, or an HTTP date. None for zero, a time that is over and
/// anything else, where the usual wait applies.
pub fn retry_after(said: &str, now: DateTime<Utc>) -> Option<Duration> {
    let said = said.trim();
    let wait = if !said.is_empty() && said.bytes().all(|b| b.is_ascii_digit()) {
        // More digits than fit are a long wait too.
        Duration::from_secs(said.parse().unwrap_or(u64::MAX))
    } else {
        let at = DateTime::parse_from_rfc2822(said).ok()?;
        (at.to_utc() - now).to_std().ok()?
    };
    (!wait.is_zero()).then(|| wait.min(LONGEST_WAIT))
}

/// [`retry_after`] of an answer's headers.
pub fn asked_wait(headers: &ureq::http::HeaderMap) -> Option<Duration> {
    retry_after(headers.get("retry-after")?.to_str().ok()?, Utc::now())
}

/// How Ruby's `URI.parse` (RFC 3986 parser) reads a string.
#[derive(Debug, PartialEq)]
pub enum Uri<'a> {
    /// `URI::HTTP` or `URI::HTTPS` with a host.
    Http {
        scheme: &'a str,
        host: &'a str,
        /// A non-empty user name or password.
        userinfo: bool,
    },
    /// Parses, but is something else.
    Other,
    /// Raises `URI::InvalidURIError`.
    Invalid,
}

pub fn parse(text: &str) -> Uri<'_> {
    if !text.is_ascii() {
        return Uri::Invalid;
    }
    if let Some((scheme, authority)) = absolute(text) {
        let http = scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https");
        return match authority {
            Some((host, userinfo)) if http && !host.is_empty() => Uri::Http {
                scheme,
                host,
                userinfo,
            },
            _ => Uri::Other,
        };
    }
    if relative(text) {
        Uri::Other
    } else {
        Uri::Invalid
    }
}

/// The length of the longest run of `allowed` bytes and `%XX` escapes at
/// the start of `s`.
fn run(s: &str, allowed: fn(u8) -> bool) -> usize {
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            if i + 2 < b.len() && b[i + 1].is_ascii_hexdigit() && b[i + 2].is_ascii_hexdigit() {
                i += 3;
                continue;
            }
            break;
        }
        if !allowed(b[i]) {
            break;
        }
        i += 1;
    }
    i
}

/// `[!$&-.0-9;=A-Z_a-z~]`: unreserved and sub-delims.
fn plain(c: u8) -> bool {
    c.is_ascii_alphanumeric() || b"!$&'()*+,-.;=_~".contains(&c)
}

fn userinfo(c: u8) -> bool {
    plain(c) || c == b':'
}

fn segment(c: u8) -> bool {
    plain(c) || b":@/".contains(&c)
}

fn segment_nc(c: u8) -> bool {
    plain(c) || c == b'@'
}

fn fragment(c: u8) -> bool {
    segment(c) || c == b'?'
}

/// `(?:\?[^#]*)?(?:#fragment)?\z`.
fn query_and_fragment(s: &str) -> bool {
    let s = match s.strip_prefix('?') {
        Some(rest) => &rest[rest.find('#').unwrap_or(rest.len())..],
        None => s,
    };
    match s.strip_prefix('#') {
        Some(rest) => run(rest, fragment) == rest.len(),
        None => s.is_empty(),
    }
}

/// `//authority path-abempty` and what follows, answering the host and
/// whether a non-empty userinfo came before it.
fn authority(s: &str) -> Option<(&str, bool)> {
    let s = s.strip_prefix("//")?;
    let user = run(s, userinfo);
    let (s, has_user) = match s[user..].strip_prefix('@') {
        Some(rest) => (rest, user > 0),
        None => (s, false),
    };
    let host_len = if s.starts_with('[') {
        let end = s.find(']')?;
        ip_literal(&s[1..end]).then_some(end + 1)?
    } else {
        run(s, plain)
    };
    let (host, mut s) = s.split_at(host_len);
    if let Some(rest) = s.strip_prefix(':') {
        s = rest.trim_start_matches(|c: char| c.is_ascii_digit());
    }
    if s.starts_with('/') {
        s = &s[run(s, segment)..];
    }
    query_and_fragment(s).then_some((host, has_user))
}

fn ip_literal(inner: &str) -> bool {
    if let Some(future) = inner.strip_prefix('v') {
        let Some((version, rest)) = future.split_once('.') else {
            return false;
        };
        return !version.is_empty()
            && version.bytes().all(|c| c.is_ascii_hexdigit())
            && !rest.is_empty()
            && rest.bytes().all(userinfo);
    }
    inner.parse::<std::net::Ipv6Addr>().is_ok()
}

type Authority<'a> = Option<(&'a str, bool)>;

/// The scheme and (with an authority) host of an absolute URI.
fn absolute(s: &str) -> Option<(&str, Authority<'_>)> {
    let colon = s.find(':')?;
    let scheme = &s[..colon];
    let mut chars = scheme.bytes();
    if !chars.next()?.is_ascii_alphabetic()
        || !chars.all(|c| c.is_ascii_alphanumeric() || b"+-.".contains(&c))
    {
        return None;
    }
    let rest = &s[colon + 1..];
    if rest.starts_with("//") {
        return authority(rest).map(|auth| (scheme, Some(auth)));
    }
    query_and_fragment(&rest[run(rest, segment)..]).then_some((scheme, None))
}

fn relative(s: &str) -> bool {
    if s.starts_with("//") {
        return authority(s).is_some();
    }
    if s.starts_with('/') {
        return query_and_fragment(&s[run(s, segment)..]);
    }
    let mut rest = &s[run(s, segment_nc)..];
    if rest.len() < s.len() && rest.starts_with('/') {
        rest = &rest[run(rest, segment)..];
    }
    query_and_fragment(rest)
}

/// `URI#hostname`: the host without an IPv6 literal's brackets.
fn hostname(host: &str) -> &str {
    host.strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .unwrap_or(host)
}

/// Why a host is refused.
#[derive(Debug, PartialEq)]
pub enum Refused {
    NoAddress,
    Private,
}

impl Refused {
    /// The end of Rails' sentence, after "The URL" or the attribute name.
    pub fn problem(&self) -> &'static str {
        match self {
            Refused::NoAddress => "has a host that does not resolve",
            Refused::Private => "points at a private or local address",
        }
    }
}

/// `Resolv.getaddresses` for `host`, refused when there are none or any is
/// blocked. Blocks on DNS.
pub fn resolve(host: &str) -> Result<Vec<IpAddr>, Refused> {
    let addresses: Vec<IpAddr> = (hostname(host), 0)
        .to_socket_addrs()
        .map(|found| found.take(16).map(|a| a.ip()).collect())
        .unwrap_or_default();
    if addresses.is_empty() {
        return Err(Refused::NoAddress);
    }
    if addresses.iter().any(|ip| blocked(*ip)) {
        return Err(Refused::Private);
    }
    Ok(addresses)
}

/// `OutboundUrl.problem`: what is wrong with `url` as a sentence ending, or
/// `None` when it may be used. Blocks on DNS unless private hosts are
/// allowed.
pub fn problem(url: &str) -> Option<&'static str> {
    check(url).err()
}

/// [`problem`], keeping the addresses it resolved: `None` when private hosts
/// are allowed and nothing was resolved.
fn check(url: &str) -> Result<Option<Vec<IpAddr>>, &'static str> {
    checked(url, private_hosts_allowed())
}

/// [`check`] with `allowed` for `private_hosts_allowed`.
fn checked(url: &str, allowed: bool) -> Result<Option<Vec<IpAddr>>, &'static str> {
    let (scheme, host, userinfo) = match parse(url) {
        Uri::Http {
            scheme,
            host,
            userinfo,
        } => (scheme, host, userinfo),
        Uri::Other => return Err("must be an http or https URL"),
        Uri::Invalid => return Err("is not a valid URL"),
    };
    if scheme.eq_ignore_ascii_case("http") && !allowed {
        return Err("must use https");
    }
    if userinfo {
        return Err("must not contain a user name or password");
    }
    if allowed {
        return Ok(None);
    }
    resolve(host).map(Some).map_err(|refused| refused.problem())
}

/// Why a URL a model chose is not requested.
#[derive(Debug, PartialEq)]
pub enum Unusable {
    /// What is wrong with the URL's text, as [`problem`] says it.
    Url(&'static str),
    /// The host has no address, has a blocked one, or took longer than
    /// allowed to look up. One answer for the three, so that a model
    /// cannot learn which names exist inside the server's network.
    Host,
}

/// The addresses to connect to for `url`, a URL a model chose rather than
/// the user: https to public addresses only, and
/// `AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS` is not read. `loopback` also takes
/// http or https to a host whose every address is a loopback one, which the
/// contract suite needs. The lookup blocks for at most `within`.
pub fn chosen(url: &str, loopback: bool, within: Duration) -> Result<Vec<IpAddr>, Unusable> {
    let (scheme, host, userinfo) = match parse(url) {
        Uri::Http {
            scheme,
            host,
            userinfo,
        } => (scheme, host, userinfo),
        Uri::Other => return Err(Unusable::Url("must be an http or https URL")),
        Uri::Invalid => return Err(Unusable::Url("is not a valid URL")),
    };
    let http = scheme.eq_ignore_ascii_case("http");
    if http && !loopback {
        return Err(Unusable::Url("must use https"));
    }
    if userinfo {
        return Err(Unusable::Url("must not contain a user name or password"));
    }
    let addresses = addresses_within(hostname(host), within);
    if addresses.is_empty() {
        return Err(Unusable::Host);
    }
    if loopback && addresses.iter().all(IpAddr::is_loopback) {
        return Ok(addresses);
    }
    if http {
        return Err(Unusable::Url("must use https"));
    }
    if addresses.iter().any(|ip| blocked(*ip)) {
        return Err(Unusable::Host);
    }
    Ok(addresses)
}

/// The addresses of `host`, or none when the lookup takes longer than
/// `within`. An IP address needs no lookup. A lookup that ran out of time
/// cannot be stopped: its thread ends when the system resolver answers.
fn addresses_within(host: &str, within: Duration) -> Vec<IpAddr> {
    if let Ok(ip) = host.parse::<IpAddr>() {
        return vec![ip];
    }
    let (found, answer) = std::sync::mpsc::channel();
    let host = host.to_string();
    std::thread::spawn(move || {
        let addresses: Vec<IpAddr> = (host.as_str(), 0)
            .to_socket_addrs()
            .map(|found| found.take(16).map(|a| a.ip()).collect())
            .unwrap_or_default();
        let _ = found.send(addresses);
    });
    answer.recv_timeout(within).unwrap_or_default()
}

/// An agent for one request to `url`, after `OutboundUrl.check!` and
/// `pin!`: refused with Rails' message, or connecting only to the checked
/// addresses. Blocks on DNS.
pub fn agent(url: &str, config: ureq::config::Config) -> Result<ureq::Agent, String> {
    match check(url) {
        Err(problem) => Err(format!("The URL {problem}.")),
        Ok(addresses) => Ok(connecting(config, addresses)),
    }
}

fn connecting(config: ureq::config::Config, addresses: Option<Vec<IpAddr>>) -> ureq::Agent {
    match addresses {
        None => ureq::Agent::new_with_config(config),
        Some(addresses) => pinned(config, addresses),
    }
}

/// The agent of the last request, whose connection the next one can use. It
/// belongs to one loaded endpoint and its clones, so no other key or workspace
/// gets it, and its connection closes with the last of them.
#[derive(Clone, Default)]
pub struct Kept(Arc<Mutex<Option<KeptAgent>>>);

struct KeptAgent {
    url: String,
    addresses: Option<Vec<IpAddr>>,
    agent: ureq::Agent,
}

impl Kept {
    /// Like [`agent`], with the same check and lookup for each request. The
    /// kept connection is used only for the same URL, and only while its host
    /// resolves to the same addresses. Every call must pass an equal `config`.
    pub fn agent(&self, url: &str, config: ureq::config::Config) -> Result<ureq::Agent, String> {
        self.after(url, check(url), config)
    }

    fn after(
        &self,
        url: &str,
        checked: Result<Option<Vec<IpAddr>>, &'static str>,
        config: ureq::config::Config,
    ) -> Result<ureq::Agent, String> {
        let mut kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let mut addresses = checked.map_err(|problem| {
            *kept = None;
            format!("The URL {problem}.")
        })?;
        // A resolver may answer the same addresses in another order.
        if let Some(addresses) = &mut addresses {
            addresses.sort_unstable();
        }
        if let Some(last) = &*kept
            && last.url == url
            && last.addresses == addresses
        {
            return Ok(last.agent.clone());
        }
        let agent = connecting(config, addresses.clone());
        *kept = Some(KeptAgent {
            url: url.to_string(),
            addresses,
            agent: agent.clone(),
        });
        Ok(agent)
    }
}

pub fn pinned(config: ureq::config::Config, addresses: Vec<IpAddr>) -> ureq::Agent {
    ureq::Agent::with_parts(
        config,
        ureq::unversioned::transport::DefaultConnector::default(),
        Pinned(addresses),
    )
}

/// `OutboundUrl::BLOCKED`, with IPv4-mapped addresses read as IPv4.
pub fn blocked(ip: IpAddr) -> bool {
    const V4: &[(u32, u32)] = &[
        (0x0000_0000, 8),
        (0x0A00_0000, 8),
        (0x6440_0000, 10),
        (0x7F00_0000, 8),
        (0xA9FE_0000, 16),
        (0xAC10_0000, 12),
        (0xC000_0000, 24),
        (0xC0A8_0000, 16),
        (0xC612_0000, 15),
        (0xE000_0000, 3),
    ];
    const V6: &[(u128, u32)] = &[
        (0, 128),
        (1, 128),
        (0xfc00 << 112, 7),
        (0xfe80 << 112, 10),
        (0xff00 << 112, 8),
    ];
    // NAT64 (64:ff9b::/96) and 6to4 (2002::/16) addresses carry an IPv4
    // address that a gateway forwards to.
    let ip = match ip {
        IpAddr::V6(v6) => {
            let n = u128::from(v6);
            let carried = if n >> 32 == 0x0064_ff9b << 64 {
                Some(n as u32)
            } else if n >> 112 == 0x2002 {
                Some((n >> 80) as u32)
            } else {
                None
            };
            v6.to_ipv4_mapped()
                .or(carried.map(std::net::Ipv4Addr::from))
                .map_or(ip, IpAddr::V4)
        }
        v4 => v4,
    };
    match ip {
        IpAddr::V4(v4) => {
            let n = u32::from(v4);
            V4.iter()
                .any(|&(net, len)| n >> (32 - len) == net >> (32 - len))
        }
        IpAddr::V6(v6) => {
            let n = u128::from(v6);
            V6.iter()
                .any(|&(net, len)| n >> (128 - len) == net >> (128 - len))
        }
    }
}

/// Answers the checked addresses, on the request's port.
#[derive(Debug)]
struct Pinned(Vec<IpAddr>);

impl ureq::unversioned::resolver::Resolver for Pinned {
    fn resolve(
        &self,
        uri: &ureq::http::Uri,
        _config: &ureq::config::Config,
        _timeout: ureq::unversioned::transport::NextTimeout,
    ) -> Result<ureq::unversioned::resolver::ResolvedSocketAddrs, ureq::Error> {
        let port = uri
            .port_u16()
            .unwrap_or(if uri.scheme_str() == Some("https") {
                443
            } else {
                80
            });
        let mut out = self.empty();
        for ip in &self.0 {
            out.push(SocketAddr::new(*ip, port));
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_service_says_how_long_to_wait_in_seconds_or_with_a_date() {
        let now = "2027-01-02T10:00:00Z".parse().unwrap();
        for (said, seconds) in [
            ("30", Some(30)),
            (" 30 ", Some(30)),
            ("Sat, 02 Jan 2027 10:02:00 GMT", Some(120)),
            ("0", None),
            ("-5", None),
            ("+5", None),
            ("1.5", None),
            ("", None),
            ("soon", None),
            ("Sat, 02 Jan 2027 10:00:00 GMT", None),
            ("Fri, 01 Jan 2027 10:00:00 GMT", None),
            ("604800", Some(86_400)),
            ("99999999999999999999999999", Some(86_400)),
            ("Sat, 02 Jan 2077 10:00:00 GMT", Some(86_400)),
        ] {
            let wait = retry_after(said, now).map(|wait| wait.as_secs());
            assert_eq!(wait, seconds, "{said:?}");
        }
    }

    #[test]
    fn a_kept_connection_is_used_only_while_the_host_has_the_same_allowed_addresses() {
        use std::io::{BufRead, BufReader, Write};

        // Answers each request with the number of the connection it came on.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!(
            "http://model.test:{}/",
            listener.local_addr().unwrap().port()
        );
        std::thread::spawn(move || {
            for (number, stream) in listener.incoming().enumerate() {
                let mut stream = stream.unwrap();
                std::thread::spawn(move || {
                    let mut lines = BufReader::new(stream.try_clone().unwrap()).lines();
                    while let Some(Ok(line)) = lines.next() {
                        if line.is_empty() {
                            write!(
                                stream,
                                "HTTP/1.1 200 OK\r\ncontent-length: 1\r\n\r\n{number}"
                            )
                            .unwrap();
                        }
                    }
                });
            }
        });
        let ask = |kept: &Kept, url: &str, checked| {
            let config = ureq::Agent::config_builder().proxy(None).build();
            let agent = kept.after(url, checked, config)?;
            let mut answer = agent.get(url).call().unwrap();
            Ok::<_, String>(answer.body_mut().read_to_string().unwrap())
        };
        let at = |ips: &[&str]| Ok(Some(ips.iter().map(|ip| ip.parse().unwrap()).collect()));
        let kept = Kept::default();
        let one = || at(&["127.0.0.1"]);
        assert_eq!(ask(&kept, &url, one()).unwrap(), "0");
        assert_eq!(ask(&kept.clone(), &url, one()).unwrap(), "0");
        assert_eq!(ask(&Kept::default(), &url, one()).unwrap(), "1");
        // Refused, and not used again once the name is allowed.
        assert!(ask(&kept, &url, Err(Refused::Private.problem())).is_err());
        assert_eq!(ask(&kept, &url, one()).unwrap(), "2");
        let two = || at(&["127.0.0.1", "127.0.0.2"]);
        assert_eq!(ask(&kept, &url, two()).unwrap(), "3");
        assert_eq!(
            ask(&kept, &url, at(&["127.0.0.2", "127.0.0.1"])).unwrap(),
            "3"
        );
        // Another URL of the same host opens its own.
        assert_eq!(ask(&kept, &format!("{url}other"), two()).unwrap(), "4");
    }

    // Expected readings are Ruby 3.4's `URI.parse` on the same strings.
    #[test]
    fn urls_parse_like_ruby() {
        let http = |host, userinfo| Uri::Http {
            scheme: "",
            host,
            userinfo,
        };
        let cases = [
            (
                "https://hooks.example.com/aq",
                http("hooks.example.com", false),
            ),
            (
                "HTTP://example.com:8080/a/b?x=1 2#top",
                http("example.com", false),
            ),
            ("http://user:pw@[::1]:3989/hook", http("[::1]", true)),
            ("http://@example.com", http("example.com", false)),
            ("http://exa_mple.com", http("exa_mple.com", false)),
            ("http:///path", Uri::Other),
            ("http://", Uri::Other),
            ("ftp://example.com", Uri::Other),
            ("example.com/hook", Uri::Other),
            ("", Uri::Other),
            ("mailto:a@b.c", Uri::Other),
            ("http://exa mple.com", Uri::Invalid),
            ("http://example.com/%zz", Uri::Invalid),
            ("http://[::1/hook", Uri::Invalid),
            ("http://exämple.com", Uri::Invalid),
            ("not a url", Uri::Invalid),
            ("http://[v1.x]/", http("[v1.x]", false)),
            ("http://[V1.x]/", Uri::Invalid),
            ("//host/x", Uri::Other),
        ];
        for (text, expected) in cases {
            let got = match parse(text) {
                Uri::Http { host, userinfo, .. } => http(host, userinfo),
                other => other,
            };
            assert_eq!(got, expected, "{text}");
        }
    }

    // IP literals only: they resolve without DNS.
    #[test]
    fn a_url_is_refused_unless_it_is_https_to_a_public_address() {
        let cases = [
            ("https://127.0.0.1/", "points at a private or local address"),
            (
                "https://169.254.169.254/latest/meta-data/",
                "points at a private or local address",
            ),
            (
                "https://10.0.0.5:8443/admin",
                "points at a private or local address",
            ),
            ("https://[::1]/", "points at a private or local address"),
            (
                "https://[::ffff:192.168.1.1]/",
                "points at a private or local address",
            ),
            ("http://93.184.216.34/", "must use https"),
            (
                "https://user:pw@93.184.216.34/",
                "must not contain a user name or password",
            ),
            ("file:///etc/passwd", "must be an http or https URL"),
            ("javascript:alert(1)", "must be an http or https URL"),
            ("https://exa mple.com/", "is not a valid URL"),
        ];
        for (url, problem) in cases {
            assert_eq!(checked(url, false), Err(problem), "{url}");
        }
        assert_eq!(
            checked("https://93.184.216.34/page", false),
            Ok(Some(vec!["93.184.216.34".parse().unwrap()]))
        );
        assert_eq!(checked("http://127.0.0.1:3989/mcp", true), Ok(None));
    }

    // IP literals and localhost only: they resolve without DNS.
    #[test]
    fn a_url_a_model_chose_is_checked_whatever_the_setting() {
        let host = || Err(Unusable::Host);
        let url = |problem| Err(Unusable::Url(problem));
        let public = || Ok(vec!["93.184.216.34".parse().unwrap()]);
        let local = |ip: &str| Ok(vec![ip.parse().unwrap()]);
        let cases = [
            ("https://93.184.216.34/page", false, public()),
            ("https://93.184.216.34/page", true, public()),
            ("http://93.184.216.34/page", false, url("must use https")),
            ("http://93.184.216.34/page", true, url("must use https")),
            ("https://127.0.0.1/", false, host()),
            ("https://localhost/", false, host()),
            ("http://127.0.0.1:3983/feed", false, url("must use https")),
            ("http://127.0.0.1:3983/feed", true, local("127.0.0.1")),
            ("https://[::1]/", true, local("::1")),
            ("https://10.0.0.5/", true, host()),
            ("http://10.0.0.5/", true, url("must use https")),
            ("https://169.254.169.254/latest", true, host()),
            ("https://[::ffff:127.0.0.1]/", true, host()),
            ("https://0.0.0.0/", true, host()),
            (
                "https://user:pw@127.0.0.1/",
                true,
                url("must not contain a user name or password"),
            ),
            (
                "file:///etc/passwd",
                true,
                url("must be an http or https URL"),
            ),
            ("https://exa mple.com/", true, url("is not a valid URL")),
        ];
        for (text, loopback, want) in cases {
            assert_eq!(
                chosen(text, loopback, Duration::from_secs(1)),
                want,
                "{text} with loopback {loopback}"
            );
        }
    }

    #[test]
    fn private_addresses_are_blocked() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "100.64.0.1",
            "169.254.169.254",
            "172.31.255.255",
            "192.168.1.1",
            "198.19.0.1",
            "0.0.0.0",
            "::1",
            "::",
            "fd00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "224.0.0.1",
            "64:ff9b::a9fe:a9fe",
            "2002:7f00:1::1",
        ] {
            assert!(blocked(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "64:ff9b::5db8:d822",
            "2002:5db8:d822::1",
            "93.184.216.34",
            "172.32.0.1",
            "100.128.0.1",
            "2606:4700::1111",
        ] {
            assert!(!blocked(ip.parse().unwrap()), "{ip}");
        }
    }
}
