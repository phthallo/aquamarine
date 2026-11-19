//! TXT lookups for publishing domains, as `PublishingDomain.txt_records`
//! makes them with Ruby's `Resolv::DNS`: a query to each nameserver in
//! /etc/resolv.conf in turn, 3 seconds each, over TCP when the UDP answer
//! is truncated, following CNAMEs within the answer. Any failure reads as
//! no records. The search list is not applied, so a name never verifies
//! through a local search domain.
//!
//! The name looked up comes from the user, but the only addresses contacted
//! are the configured nameservers, so the outbound address checks in
//! `webhooks` do not apply.
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream, UdpSocket};
use std::time::{Duration, Instant};

const TIMEOUT: Duration = Duration::from_secs(3);
const TYPE_TXT: u16 = 16;
const TYPE_CNAME: u16 = 5;
const CLASS_IN: u16 = 1;

/// The strings of the TXT records at `name`, each on its own.
pub fn txt_records(name: &str) -> Vec<Vec<u8>> {
    let mut id = [0u8; 2];
    if getrandom::getrandom(&mut id).is_err() {
        return Vec::new();
    }
    let id = u16::from_be_bytes(id);
    let Some(query) = query(id, name) else {
        return Vec::new();
    };
    for server in nameservers() {
        match ask(server, id, &query) {
            Asked::Reply(reply) => return answers(&reply, name).unwrap_or_default(),
            Asked::Timeout => continue,
            Asked::Failed => return Vec::new(),
        }
    }
    Vec::new()
}

enum Asked {
    Reply(Vec<u8>),
    Timeout,
    Failed,
}

fn nameservers() -> Vec<SocketAddr> {
    let conf = std::fs::read_to_string("/etc/resolv.conf").unwrap_or_default();
    let servers: Vec<SocketAddr> = conf
        .lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            (words.next() == Some("nameserver")).then(|| words.next())?
        })
        .filter_map(|ip| ip.split('%').next()?.parse::<IpAddr>().ok())
        .map(|ip| SocketAddr::new(ip, 53))
        .collect();
    if servers.is_empty() {
        vec![SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 53)]
    } else {
        servers
    }
}

/// A recursive query for the TXT records at `name`; `None` when it is not
/// a name DNS can carry.
fn query(id: u16, name: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(name.len() + 18);
    out.extend_from_slice(&id.to_be_bytes());
    out.extend_from_slice(&[0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0]);
    let name = name.strip_suffix('.').unwrap_or(name);
    if name.is_empty() || name.len() > 253 {
        return None;
    }
    for label in name.split('.') {
        if label.is_empty() || label.len() > 63 {
            return None;
        }
        out.push(label.len() as u8);
        out.extend_from_slice(label.as_bytes());
    }
    out.push(0);
    out.extend_from_slice(&TYPE_TXT.to_be_bytes());
    out.extend_from_slice(&CLASS_IN.to_be_bytes());
    Some(out)
}

fn ask(server: SocketAddr, id: u16, query: &[u8]) -> Asked {
    let reply = match udp(server, id, query) {
        Ok(Some(reply)) => reply,
        Ok(None) => return Asked::Timeout,
        Err(_) => return Asked::Failed,
    };
    let truncated = reply.get(2).is_some_and(|flags| flags & 0x02 != 0);
    if !truncated {
        return Asked::Reply(reply);
    }
    match tcp(server, query) {
        Ok(reply) => Asked::Reply(reply),
        Err(e) if is_timeout(&e) => Asked::Timeout,
        Err(_) => Asked::Failed,
    }
}

fn is_timeout(error: &std::io::Error) -> bool {
    matches!(
        error.kind(),
        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
    )
}

/// The reply to `id`, or `None` when none came in time.
fn udp(server: SocketAddr, id: u16, query: &[u8]) -> std::io::Result<Option<Vec<u8>>> {
    let local: SocketAddr = if server.is_ipv4() {
        "0.0.0.0:0".parse().expect("an address")
    } else {
        "[::]:0".parse().expect("an address")
    };
    let socket = UdpSocket::bind(local)?;
    socket.connect(server)?;
    socket.send(query)?;
    let deadline = Instant::now() + TIMEOUT;
    let mut buf = [0u8; 512];
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Ok(None);
        }
        socket.set_read_timeout(Some(left))?;
        match socket.recv(&mut buf) {
            Ok(len) if len >= 12 && u16::from_be_bytes([buf[0], buf[1]]) == id => {
                return Ok(Some(buf[..len].to_vec()));
            }
            Ok(_) => continue,
            Err(e) if is_timeout(&e) => return Ok(None),
            Err(e) => return Err(e),
        }
    }
}

fn tcp(server: SocketAddr, query: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut stream = TcpStream::connect_timeout(&server, TIMEOUT)?;
    stream.set_read_timeout(Some(TIMEOUT))?;
    stream.set_write_timeout(Some(TIMEOUT))?;
    let mut framed = (query.len() as u16).to_be_bytes().to_vec();
    framed.extend_from_slice(query);
    stream.write_all(&framed)?;
    let mut len = [0u8; 2];
    stream.read_exact(&mut len)?;
    let mut reply = vec![0u8; usize::from(u16::from_be_bytes(len))];
    stream.read_exact(&mut reply)?;
    Ok(reply)
}

/// The TXT strings a reply holds for `name` (`Resolv::DNS#extract_resources`);
/// `None` for a malformed reply or one that is not an answer.
fn answers(reply: &[u8], name: &str) -> Option<Vec<Vec<u8>>> {
    let word = |at: usize| Some(u16::from_be_bytes([*reply.get(at)?, *reply.get(at + 1)?]));
    let flags = word(2)?;
    if flags & 0x8000 == 0 {
        return None;
    }
    // NXDOMAIN, SERVFAIL and the rest end the lookup with nothing.
    if flags & 0x000f != 0 {
        return Some(Vec::new());
    }
    let questions = word(4)?;
    let count = word(6)?;
    let mut at = 12;
    for _ in 0..questions {
        at = read_name(reply, at)?.1 + 4;
    }
    let mut records = Vec::new();
    for _ in 0..count {
        let (owner, next) = read_name(reply, at)?;
        let kind = word(next)?;
        let class = word(next + 2)?;
        let len = usize::from(word(next + 8)?);
        let start = next + 10;
        let data = reply.get(start..start + len)?;
        records.push((owner, kind, class, start, data));
        at = start + len;
    }
    let mut wanted = name.trim_end_matches('.').to_ascii_lowercase();
    let mut found = Vec::new();
    for (owner, kind, class, start, data) in &records {
        if *owner != wanted {
            continue;
        }
        if *kind == TYPE_TXT && *class == CLASS_IN {
            found.extend(strings(data)?);
        } else if *kind == TYPE_CNAME {
            wanted = read_name(reply, *start)?.0;
        }
    }
    if found.is_empty() {
        for (owner, kind, class, _, data) in &records {
            if *owner == wanted && *kind == TYPE_TXT && *class == CLASS_IN {
                found.extend(strings(data)?);
            }
        }
    }
    Some(found)
}

/// The character-strings of TXT data.
fn strings(mut data: &[u8]) -> Option<Vec<Vec<u8>>> {
    let mut out = Vec::new();
    while let Some((&len, rest)) = data.split_first() {
        let len = usize::from(len);
        out.push(rest.get(..len)?.to_vec());
        data = &rest[len..];
    }
    Some(out)
}

/// A possibly compressed name at `at`, in lower case, and where the data
/// after it starts.
fn read_name(msg: &[u8], mut at: usize) -> Option<(String, usize)> {
    let mut labels: Vec<String> = Vec::new();
    let mut end = None;
    for _ in 0..128 {
        let len = *msg.get(at)?;
        match len {
            0 => return Some((labels.join("."), end.unwrap_or(at + 1))),
            l if l & 0xc0 == 0xc0 => {
                let pointer = usize::from(u16::from_be_bytes([l & 0x3f, *msg.get(at + 1)?]));
                end.get_or_insert(at + 2);
                at = pointer;
            }
            l if l & 0xc0 == 0 => {
                let label = msg.get(at + 1..at + 1 + usize::from(l))?;
                labels.push(String::from_utf8_lossy(label).to_ascii_lowercase());
                at += 1 + usize::from(l);
            }
            _ => return None,
        }
    }
    None
}

/// Ruby's `String#inspect` for a binary string, as the failure message
/// quotes records.
pub fn inspect(bytes: &[u8]) -> String {
    let mut out = String::from("\"");
    for (i, &b) in bytes.iter().enumerate() {
        let next = bytes.get(i + 1).copied();
        match b {
            b'"' => out.push_str("\\\""),
            b'\\' => out.push_str("\\\\"),
            b'#' if matches!(next, Some(b'{' | b'$' | b'@')) => out.push_str("\\#"),
            b'\n' => out.push_str("\\n"),
            b'\r' => out.push_str("\\r"),
            b'\t' => out.push_str("\\t"),
            0x0c => out.push_str("\\f"),
            0x0b => out.push_str("\\v"),
            0x08 => out.push_str("\\b"),
            0x07 => out.push_str("\\a"),
            0x1b => out.push_str("\\e"),
            0x20..=0x7e => out.push(char::from(b)),
            _ => out.push_str(&format!("\\x{b:02X}")),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(answers: &[(&[u8], u16, &[u8])]) -> Vec<u8> {
        let mut out = vec![
            0x12,
            0x34,
            0x81,
            0x80,
            0,
            1,
            0,
            answers.len() as u8,
            0,
            0,
            0,
            0,
        ];
        let q = query(0x1234, "_aquamarine.example.org").unwrap();
        out.extend_from_slice(&q[12..]);
        for (owner, kind, data) in answers {
            out.extend_from_slice(owner);
            out.extend_from_slice(&kind.to_be_bytes());
            out.extend_from_slice(&[0, 1, 0, 0, 0, 60]);
            out.extend_from_slice(&(data.len() as u16).to_be_bytes());
            out.extend_from_slice(data);
        }
        out
    }

    #[test]
    fn txt_strings_are_read_through_a_cname() {
        // 0xc00c points at the question's name.
        let target = b"\x05other\x07example\x03org\x00";
        let msg = reply(&[
            (b"\xc0\x0c", TYPE_CNAME, target),
            (target, TYPE_TXT, b"\x03one\x03two"),
        ]);
        assert_eq!(
            answers(&msg, "_aquamarine.example.org").unwrap(),
            vec![b"one".to_vec(), b"two".to_vec()]
        );
    }

    #[test]
    fn other_names_and_errors_give_nothing() {
        let msg = reply(&[(b"\x01x\x00", TYPE_TXT, b"\x03one")]);
        assert!(answers(&msg, "_aquamarine.example.org").unwrap().is_empty());
        let mut nx = reply(&[]);
        nx[3] = 0x83;
        assert!(answers(&nx, "_aquamarine.example.org").unwrap().is_empty());
        assert!(answers(&msg[..20], "_aquamarine.example.org").is_none());
    }

    #[test]
    fn inspect_quotes_like_ruby() {
        assert_eq!(inspect(b"a\"b\\c#{d}\n\xff"), r#""a\"b\\c\#{d}\n\xFF""#);
    }
}
