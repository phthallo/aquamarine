//! Entries in the Journal section of a daily note, as the capture chat and
//! the Today tray write them (`journalEntry` and `withJournalEntry` in
//! `clients/app/src/journal.ts`). The fixtures in `tests/note_write/` pin
//! these against the client.

/// A clock time on the workspace's calendar.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Clock {
    pub hour: u32,
    pub minute: u32,
    pub second: u32,
}

fn is_section(line: &str) -> bool {
    line.strip_prefix("##")
        .filter(|rest| rest.starts_with(char::is_whitespace))
        .is_some_and(|rest| rest.trim().eq_ignore_ascii_case("journal"))
}

/// `#` or `##` and a space: a heading that ends the Journal section.
fn is_heading(line: &str) -> bool {
    let rest = line
        .strip_prefix("##")
        .or_else(|| line.strip_prefix('#'))
        .unwrap_or(line);
    rest.len() < line.len() && rest.starts_with(char::is_whitespace)
}

/// The `HH:MM` or `HH:MM:SS` stamp an entry starts with: `**HH:MM**` or
/// `**HH:MM · Name**`, then whitespace.
fn anchor(line: &str) -> Option<&str> {
    let rest = line.strip_prefix("**")?;
    let end = rest.find("**")?;
    let (inside, after) = (&rest[..end], &rest[end + 2..]);
    if !after.starts_with(char::is_whitespace) {
        return None;
    }
    let (time, name) = match inside.split_once(" · ") {
        Some((time, name)) => (time, Some(name)),
        None => (inside, None),
    };
    if name.is_some_and(|n| n.is_empty() || n.contains('\n')) {
        return None;
    }
    let digits = |s: &str| s.len() == 2 && s.bytes().all(|b| b.is_ascii_digit());
    let parts: Vec<&str> = time.split(':').collect();
    (matches!(parts.len(), 2 | 3) && parts.iter().all(|p| digits(p))).then_some(time)
}

/// The stamps of the entries in the Journal section that have words, on
/// their first line or the lines under it up to a blank line.
fn anchors(body: &str) -> Vec<&str> {
    let mut lines = body.split('\n');
    if !lines.by_ref().any(is_section) {
        return Vec::new();
    }
    // Each entry's stamp, and whether it has words yet.
    let mut entries: Vec<(&str, bool)> = Vec::new();
    let mut open = false;
    for line in lines {
        if is_heading(line) {
            break;
        }
        if let Some(stamp) = anchor(line) {
            // `anchor` found the closing `**` after the opening one.
            let words = line[2..].split_once("**").map_or("", |(_, w)| w);
            entries.push((stamp, !words.trim().is_empty()));
            open = true;
        } else if line.trim().is_empty() || line.starts_with('>') {
            open = false;
        } else if open && let Some(last) = entries.last_mut() {
            last.1 |= !line.trim().is_empty();
        }
    }
    entries
        .into_iter()
        .filter_map(|(stamp, words)| words.then_some(stamp))
        .collect()
}

/// The user's words after the time they were sent. Tasks link to an entry
/// by its stamp, so one in a minute `body` already has gets the seconds
/// too, moved on until the stamp is free. `author`: the writer's name, in a
/// workspace with other members.
pub fn entry(at: Clock, text: &str, body: &str, author: Option<&str>) -> String {
    let minute = format!("{:02}:{:02}", at.hour, at.minute);
    let used = anchors(body);
    let mut time = minute.clone();
    let mut s = at.second;
    while used.contains(&time.as_str()) && s < 60 {
        time = format!("{minute}:{s:02}");
        s += 1;
    }
    let name = author
        .map(|a| a.replace(['*', '\n'], ""))
        .map(|a| a.trim().to_string())
        .filter(|a| !a.is_empty());
    match name {
        Some(name) => format!("**{time} · {name}** {}", text.trim()),
        None => format!("**{time}** {}", text.trim()),
    }
}

/// `body` with `entry` at the end of its Journal section, which is added at
/// the end of the note when missing.
pub fn with_entry(body: &str, entry: &str) -> String {
    let lines: Vec<&str> = body.split('\n').collect();
    let Some(start) = lines.iter().position(|l| is_section(l)) else {
        let kept = body.trim_end();
        let before = if kept.is_empty() {
            String::new()
        } else {
            format!("{kept}\n\n")
        };
        return format!("{before}## Journal\n\n{entry}\n");
    };
    let end = lines
        .iter()
        .enumerate()
        .position(|(i, l)| i > start && is_heading(l))
        .unwrap_or(lines.len());
    let mut last = end;
    while last > start + 1 && lines[last - 1].trim().is_empty() {
        last -= 1;
    }
    let after = &lines[end..];
    let mut out: Vec<&str> = lines[..last].to_vec();
    out.push("");
    out.push(entry);
    if after.is_empty() {
        out.push("");
    } else {
        out.push("");
        out.extend_from_slice(after);
    }
    out.join("\n")
}

/// `body` without `entry` and the blank line before it, or `None` when it
/// is no longer there as written.
pub fn without_entry(body: &str, entry: &str) -> Option<String> {
    if entry.is_empty() {
        return None;
    }
    // The newest copy as whole lines, since a later entry can repeat one.
    let at = body.rmatch_indices(entry).map(|(i, _)| i).find(|&i| {
        let end = i + entry.len();
        (i == 0 || body[..i].ends_with('\n'))
            && (end == body.len() || body[end..].starts_with('\n'))
    })?;
    let from = body[..at].trim_end_matches('\n').len();
    let rest = &body[at + entry.len()..];
    Some(if from == 0 {
        rest.trim_start_matches('\n').to_string()
    } else if rest.starts_with('\n') {
        format!("{}{rest}", &body[..from])
    } else {
        format!("{}\n{rest}", &body[..from])
    })
}
