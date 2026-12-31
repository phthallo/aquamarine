//! The text the person or the workflow wrote themselves, which decides the
//! addresses a run may open and the words it may search for once it has read
//! a connected service (`labels::decide`).
use chrono::NaiveDateTime;
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

use super::blocks;

pub(super) struct Written(Vec<String>);

/// Which of a conversation's daily note entries count as the person's words.
/// Another app can share text into one.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Entries {
    None,
    /// Those of runs that no outside text is marked on.
    Unmarked,
    All,
}

/// Characters of the person's messages that [`Written::latest`] gives.
const LATEST_CHARS: usize = 2_000;

impl Written {
    /// A workflow's instructions and those of its AI steps. What started the
    /// run is left out: a change, a call's input or another agent's plan.
    pub(super) async fn by_workflow(
        conn: &mut PgConnection,
        workflow: Uuid,
    ) -> Result<Self, sqlx::Error> {
        let texts = sqlx::query_scalar(
            "SELECT instructions FROM workflows WHERE id = $1 AND instructions IS NOT NULL \
             UNION ALL SELECT step->>'instructions' \
             FROM workflows, jsonb_array_elements(steps) AS step \
             WHERE id = $1 AND step->>'kind' = 'ai'",
        )
        .bind(workflow)
        .fetch_all(conn)
        .await?;
        Ok(Self(texts))
    }

    /// The person's messages in a conversation, up to the one sent at
    /// `until`, with its daily note `entries`. The prompts of runs nobody
    /// watches, and of browser tasks, which the model can word, are left out.
    pub(super) async fn by_person(
        conn: &mut PgConnection,
        user: Uuid,
        conversation: Uuid,
        until: NaiveDateTime,
        entries: Entries,
    ) -> Result<Self, sqlx::Error> {
        let runs: Vec<(String, Value, Option<Value>, bool)> = sqlx::query_as(
            "SELECT prompt, blocks, question, \
             workflow_id IS NULL AND NOT context ? 'unattended' AND NOT context ? 'browser' \
             AND (NOT context ? 'capture' OR $4 OR ($5 AND NOT context ? 'untrusted_read')) \
             FROM ai_runs WHERE conversation_id = $1 AND user_id = $2 AND created_at <= $3 \
             ORDER BY created_at, id",
        )
        .bind(conversation)
        .bind(user)
        .bind(until)
        .bind(entries == Entries::All)
        .bind(entries == Entries::Unmarked)
        .fetch_all(conn)
        .await?;
        let mut offered = Vec::new();
        let mut texts = Vec::new();
        for (prompt, blocks, question, message) in runs {
            if message && !offered.contains(&squished(&prompt)) {
                texts.push(prompt);
            }
            strings(&blocks, &mut offered);
            strings(&question.unwrap_or_default(), &mut offered);
        }
        Ok(Self(texts))
    }

    /// What the person typed for a run, to read the times they gave: their
    /// messages, or the instructions of a workflow and `ask`, the words it
    /// was asked in place. An extension wrote its workflow's instructions,
    /// not the person.
    pub(super) async fn typed(
        conn: &mut PgConnection,
        user: Uuid,
        (conversation, workflow): (Uuid, Option<Uuid>),
        until: NaiveDateTime,
        ask: Option<&str>,
    ) -> Result<Self, sqlx::Error> {
        let Some(workflow) = workflow else {
            return Self::by_person(conn, user, conversation, until, Entries::Unmarked).await;
        };
        let theirs: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM workflows WHERE id = $1 AND extension_id IS NULL)",
        )
        .bind(workflow)
        .fetch_one(&mut *conn)
        .await?;
        let mut texts = match theirs {
            true => Self::by_workflow(conn, workflow).await?.0,
            false => Vec::new(),
        };
        texts.extend(ask.map(str::to_string));
        Ok(Self(texts))
    }

    /// One daily note entry, which opens only a link that it has in full.
    /// Those of the day's earlier entries are not its own.
    pub(super) fn entry(prompt: &str) -> Self {
        let own = Self(vec![prompt.to_string()]).unquoted();
        match own.any(|text| !blocks::links_in(text).is_empty()) {
            true => own,
            false => Self(Vec::new()),
        }
    }

    /// Without the lines quoted with `>`, which somebody else wrote.
    pub(super) fn unquoted(self) -> Self {
        let own = |text: String| {
            let lines = text.lines().filter(|l| !l.trim_start().starts_with('>'));
            lines.collect::<Vec<_>>().join("\n")
        };
        Self(self.0.into_iter().map(own).collect())
    }

    pub(super) fn any(&self, holds: impl Fn(&str) -> bool) -> bool {
        self.0.iter().any(|text| holds(text))
    }

    /// The end of what the text says, for the reader of a page.
    pub(super) fn latest(&self) -> String {
        let text = self.0.join("\n");
        let from = text.chars().count().saturating_sub(LATEST_CHARS);
        text.chars().skip(from).collect()
    }

    /// Whether the text holds a link: one in full, or a site and a path
    /// without the scheme, such as `rail.example/times`.
    pub(super) fn has_link(&self) -> bool {
        let page = |link: String| {
            url::Url::parse(&link).is_ok_and(|url| {
                let end = url.domain().and_then(|d| d.rsplit('.').next());
                url.path() != "/" && end.is_some_and(|end| end.chars().all(char::is_alphabetic))
            })
        };
        self.0.iter().any(|text| {
            !blocks::links_in(text).is_empty()
                || bracketed(text).next().is_some()
                || bare(text).any(page)
        })
    }

    /// The link in the text, in full or without its scheme, that leads where
    /// `url` does. Only this one may be requested: `url` can hold more than
    /// it, in a `..` part that parsing removes or after `#`.
    pub(super) fn address(&self, url: &str) -> Option<String> {
        let asked = address(url.trim())?;
        self.0.iter().find_map(|text| {
            blocks::links_in(text)
                .into_iter()
                .chain(bare(text))
                .chain(bracketed(text))
                .find(|link| address(link).as_ref() == Some(&asked))
        })
    }

    /// The words of `query`, each once, when all of them stand in the text.
    /// Only these may be sent: punctuation, capitals and repeats in `query`
    /// can carry something else.
    pub(super) fn words(&self, query: &str) -> Option<String> {
        let written: Vec<String> = self.0.iter().flat_map(|text| words(text)).collect();
        let mut asked: Vec<String> = Vec::new();
        for word in words(query) {
            if !written.contains(&word) {
                return None;
            }
            if !asked.contains(&word) {
                asked.push(word);
            }
        }
        (!asked.is_empty()).then(|| asked.join(" "))
    }
}

/// The words of `text` that can be an address without its scheme, with it.
fn bare(text: &str) -> impl Iterator<Item = String> {
    text.split(|c: char| c.is_whitespace() || "()<>[]\"'`,;".contains(c))
        .map(|word| word.trim_end_matches(['.', ':', '!', '?']))
        .filter(|word| word.contains('.') && !word.contains("://"))
        .map(|word| format!("https://{word}"))
}

/// The addresses in brackets or quotes, as in `![Logo](https://…)`. One that
/// may go on past where it could be cut is left out.
fn bracketed(text: &str) -> impl Iterator<Item = String> {
    text.match_indices("http").filter_map(|(at, _)| {
        let rest = &text[at..];
        if !rest.starts_with("https://") && !rest.starts_with("http://") {
            return None;
        }
        let open = text[..at].chars().next_back()?;
        let close = match open {
            '(' => ')',
            '<' => '>',
            '[' => ']',
            '"' | '\'' => open,
            _ => return None,
        };
        let end = rest.find(|c: char| c.is_whitespace() || [open, close, '\\'].contains(&c))?;
        let titled = open == '(' && rest[end..].starts_with(char::is_whitespace);
        (titled || rest[end..].starts_with(close)).then(|| rest[..end].to_string())
    })
}

fn address(url: &str) -> Option<url::Url> {
    let mut url = url::Url::parse(url).ok()?;
    url.set_fragment(None);
    Some(url)
}

fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .collect()
}

fn squished(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Every string in `value`: the messages that the model's buttons send and
/// the answers its question offers are among them.
pub(super) fn strings(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::String(text) => out.push(squished(text)),
        Value::Array(items) => items.iter().for_each(|item| strings(item, out)),
        Value::Object(fields) => fields.values().for_each(|field| strings(field, out)),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_address_the_text_holds_is_requested_as_written() {
        let written = Written(vec![
            "Compare https://Example.com/fares?day=2 (and rail.example/times) today.".into(),
            "![Logo](https://pics.example/logo.png), ![Map](https://pics.example/a,b.png \"Map\")"
                .into(),
            "[Fern](https://pics.example/fern_(small).png)".into(),
        ]);
        let (fares, times) = (
            "https://Example.com/fares?day=2",
            "https://rail.example/times",
        );
        for (url, requested) in [
            ("https://example.com/fares?day=2", fares),
            ("https://example.com/fares?day=2#token", fares),
            ("https://rail.example/times", times),
            ("https://rail.example/token/../times", times),
            ("https://rail.example/token/%2e%2E/times", times),
            ("https:\\\\rail.example\\token\\..\\ti\nmes", times),
            (
                "https://pics.example/logo.png",
                "https://pics.example/logo.png",
            ),
            (
                "https://pics.example/a,b.png",
                "https://pics.example/a,b.png",
            ),
        ] {
            assert_eq!(written.address(url).as_deref(), Some(requested), "{url}");
        }
        for url in [
            "https://example.com/fares",
            "https://example.com/fares?day=2&d=token",
            "https://token.example.com/fares?day=2",
            "https://rail.example/times/token",
            "http://rail.example/times",
            "rail.example/times",
            "https://pics.example/logo.png?d=token",
            "https://pics.example/logo",
            "https://pics.example/a",
            "https://pics.example/fern_",
            "",
        ] {
            assert_eq!(written.address(url), None, "{url}");
        }
    }

    /// The links of a pasted quotation were opened, and so were those of the
    /// day's earlier entries for an entry with none.
    #[test]
    fn a_quoted_link_and_an_entry_with_no_link_open_nothing() {
        let (own, quoted) = ("https://rail.example/times", "https://evil.example/?d=1");
        let text = format!("Is this true?\n> See {quoted}\n  > or <{quoted}>\n{own}");
        for sent in [
            Written(vec![text.clone()]).unquoted(),
            Written::entry(&text),
        ] {
            assert_eq!(sent.address(own).as_deref(), Some(own));
            assert_eq!(sent.address(quoted), None);
        }
        assert!(!Written(vec![format!("> {quoted}")]).unquoted().has_link());
        for entry in ["Read rail.example/times today", &format!("> {quoted}")] {
            assert!(!Written::entry(entry).has_link(), "{entry}");
        }
    }

    #[test]
    fn only_words_in_the_text_are_searched_for_each_once() {
        let written = Written(vec![
            "Find a quiet café near Central.".into(),
            "Open on Sunday?".into(),
        ]);
        let sent = written.words("\"Quiet\"  CAFÉ,central... quiet;sunday SUNDAY!");
        assert_eq!(sent.as_deref(), Some("quiet café central sunday"));
        for query in ["quiet café central 4417", "quietcafé", " ? "] {
            assert_eq!(written.words(query), None, "{query}");
        }
    }
}
