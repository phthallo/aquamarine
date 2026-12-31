//! Sites whose pages are empty without scripts, and that give what a page
//! holds at a public address of their own, with no key. Each is asked through
//! `answered`, so every check on addresses holds, for redirects too. Only the
//! part of the address that names the post, video or document goes there.
//! What comes back is outside text like any page's.
use std::time::Duration;

use aquamarine_core::untrusted;
use chrono::NaiveDate;
use serde_json::Value;
use url::Url;

use super::{Answer, Kind, MAX_BYTES, Page, TIMEOUT, answered, body, html_text, kind};
use crate::routes::web_read::inner;

/// When the site's page is read next if this fails.
const FIRST_TIMEOUT: Duration = Duration::from_secs(5);

pub(super) struct Site {
    name: &'static str,
    hosts: &'static [&'static str],
    /// The address without what doesn't name the post, or `None` for another
    /// page of the site.
    of: fn(&Url) -> Option<String>,
    /// Where the site answers for that address.
    asks: fn(&str) -> String,
    gives: Gives,
    /// Its page says something without scripts, for when `asks` fails.
    page_helps: bool,
}

#[derive(Clone, Copy, PartialEq)]
enum Gives {
    /// oEmbed JSON whose `html` quotes a post.
    Post,
    /// oEmbed JSON with a title and an author.
    Title,
    /// The text itself.
    Text,
}

const SITES: &[Site] = &[
    Site {
        name: "X",
        hosts: &["x.com", "twitter.com"],
        of: x_post,
        asks: |post| oembed("https://publish.x.com/oembed?omit_script=1&dnt=true", post),
        gives: Gives::Post,
        page_helps: false,
    },
    Site {
        name: "Bluesky",
        hosts: &["bsky.app"],
        of: bluesky_post,
        asks: |post| oembed("https://embed.bsky.app/oembed?format=json", post),
        gives: Gives::Post,
        page_helps: true,
    },
    Site {
        name: "YouTube",
        hosts: &["youtube.com", "youtu.be"],
        of: youtube_video,
        asks: |video| oembed("https://www.youtube.com/oembed?format=json", video),
        gives: Gives::Title,
        page_helps: true,
    },
    Site {
        name: "Google Docs",
        hosts: &["docs.google.com"],
        of: google_document,
        asks: |document| format!("{document}/export?format=txt"),
        gives: Gives::Text,
        page_helps: true,
    },
];

/// A post, for every reader of `url`. `None` when `url` is no post, or its
/// page is to be read instead.
pub(super) fn post(url: &str) -> Option<Result<Page, String>> {
    read(url, |gives| gives == Gives::Post)
}

/// Whether [`post`] asks a site about `url` and no other reading would do.
pub(super) fn only_post(url: &str) -> bool {
    site_of(url).is_some_and(|(site, _)| site.gives == Gives::Post && !site.page_helps)
}

/// What the site gives of a video or a document. Only for the model: the
/// page's own tags say more to the other readers, such as its picture.
pub(super) fn text(url: &str) -> Option<Page> {
    read(url, |gives| gives != Gives::Post)?.ok()
}

fn read(url: &str, wanted: impl Fn(Gives) -> bool) -> Option<Result<Page, String>> {
    let (site, address) = site_of(url)?;
    if !wanted(site.gives) {
        return None;
    }
    let read = site.read(&address);
    // The page of a post that isn't public says nothing of that.
    let private = site.gives == Gives::Post
        && matches!(&read, Err(why) if why.contains("(401)") || why.contains("(403)"));
    (read.is_ok() || private || !site.page_helps).then_some(read)
}

fn site_of(url: &str) -> Option<(&'static Site, String)> {
    let url = Url::parse(url).ok()?;
    let plain = url.scheme() == "https" && url.port().is_none() && url.username().is_empty();
    let host = url.host_str().filter(|_| plain)?;
    let host = ["www.", "mobile.", "m."]
        .iter()
        .find_map(|sub| host.strip_prefix(sub))
        .unwrap_or(host);
    let site = SITES.iter().find(|site| site.hosts.contains(&host))?;
    Some((site, (site.of)(&url)?))
}

/// The parts of the path, without empty ones.
fn parts(url: &Url) -> Vec<&str> {
    let parts = url.path_segments().into_iter().flatten();
    parts.filter(|part| !part.is_empty()).collect()
}

/// Whether `part` is only letters, digits and the characters in `also`, so
/// that it means nothing else in an address.
fn plain(part: &str, also: &str) -> bool {
    !part.is_empty()
        && part
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || also.contains(c))
}

fn oembed(endpoint: &str, address: &str) -> String {
    let asked: String = url::form_urlencoded::byte_serialize(address.as_bytes()).collect();
    format!("{endpoint}&url={asked}")
}

fn x_post(url: &Url) -> Option<String> {
    let (name, id) = match parts(url)[..] {
        ["i", "web", "status", id, ..] => ("i", id),
        [name, "status", id, ..] => (name, id),
        _ => return None,
    };
    let number = !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit());
    (number && plain(name, "_")).then(|| format!("https://x.com/{name}/status/{id}"))
}

fn bluesky_post(url: &Url) -> Option<String> {
    match parts(url)[..] {
        ["profile", name, "post", id, ..] if plain(name, ".-:") && plain(id, "") => {
            Some(format!("https://bsky.app/profile/{name}/post/{id}"))
        }
        _ => None,
    }
}

fn youtube_video(url: &Url) -> Option<String> {
    let id = match parts(url)[..] {
        ["watch"] => url
            .query_pairs()
            .find(|(key, _)| key == "v")
            .map(|(_, id)| id.into_owned()),
        ["shorts" | "live" | "embed", id, ..] => Some(id.to_string()),
        [id] if url
            .host_str()
            .is_some_and(|host| host.ends_with("youtu.be")) =>
        {
            Some(id.to_string())
        }
        _ => None,
    };
    id.filter(|id| plain(id, "_-"))
        .map(|id| format!("https://www.youtube.com/watch?v={id}"))
}

fn google_document(url: &Url) -> Option<String> {
    let (["document", "d", id, ..] | ["document", "u", _, "d", id, ..]) = parts(url)[..] else {
        return None;
    };
    // `/d/e/` is a document published as a page, which can be read.
    (id != "e" && plain(id, "_-")).then(|| format!("https://docs.google.com/document/d/{id}"))
}

impl Site {
    fn read(&self, address: &str) -> Result<Page, String> {
        let (accept, timeout) = match self.gives {
            Gives::Text => ("text/plain", FIRST_TIMEOUT),
            _ if self.page_helps => ("application/json", FIRST_TIMEOUT),
            _ => ("application/json", TIMEOUT),
        };
        let nothing = || format!("{} gave no text of this post.", self.name);
        let answer = answered(&(self.asks)(address), accept, timeout, |_| false)
            .map_err(|problem| self.explained(problem))?;
        let Answer::Page(_, mut response) = answer else {
            return Err(nothing());
        };
        let is_text = response
            .headers()
            .get("content-type")
            .and_then(|value| kind(value.to_str().ok()?))
            == Some(Kind::Text);
        let mut bytes = body(&mut response, MAX_BYTES + 1).ok_or_else(nothing)?;
        let cut = bytes.len() as u64 > MAX_BYTES;
        bytes.truncate(MAX_BYTES as usize);
        if self.gives == Gives::Text {
            // A document that isn't public leads to a sign-in page.
            let body = String::from_utf8_lossy(&bytes).into_owned();
            return is_text
                .then(|| Page {
                    url: address.to_string(),
                    kind: Kind::Text,
                    body,
                    cut,
                    told: None,
                })
                .ok_or_else(nothing);
        }
        let said: Value = serde_json::from_slice(&bytes).map_err(|_| nothing())?;
        self.page(address, &said).ok_or_else(nothing)
    }

    /// A refusal with what it means here. Saved reads the status out of it.
    fn explained(&self, problem: String) -> String {
        let name = self.name;
        let why = if problem.contains("(404)") {
            format!(" {name} has no such post: it was deleted, or its address is wrong.")
        } else if problem.contains("(401)") || problem.contains("(403)") {
            format!(" {name} doesn't show this post to everyone, as when its account is private.")
        } else if problem.contains("(429)") {
            format!(" {name} takes no more requests for now.")
        } else {
            String::new()
        };
        problem + &why
    }

    /// The oEmbed answer as a page that every reader of pages can read.
    fn page(&self, address: &str, said: &Value) -> Option<Page> {
        let line = |key: &str| {
            let text = untrusted::clean(said[key].as_str().unwrap_or_default());
            let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
            (!text.is_empty()).then(|| escaped(&text))
        };
        let author = line("author_name");
        let (title, article, meta, told) = match self.gives {
            Gives::Text => return None,
            Gives::Title => {
                let by = author.as_ref().map(|by| format!("<p>Channel: {by}</p>"));
                (
                    line("title")?,
                    by.unwrap_or_default(),
                    String::new(),
                    "Only the video's title and channel can be read, not what is said or shown in it."
                        .to_string(),
                )
            }
            Gives::Post => {
                let html = untrusted::drop_hidden_html(said["html"].as_str()?);
                let lower = html.to_ascii_lowercase();
                let quote = inner(&html, &lower, "blockquote")?;
                let lower = quote.to_ascii_lowercase();
                let words = inner(quote, &lower, "p").unwrap_or_default();
                let date = lower.rfind("<a ").map(|at| html_text(&quote[at..]));
                let date = date.filter(|_| lower.rfind("</p>") < lower.rfind("<a "));
                let by = [author.clone(), date.as_deref().map(escaped)];
                let by = by.into_iter().flatten().collect::<Vec<_>>().join(", ");
                let day = date
                    .as_deref()
                    .and_then(|date| NaiveDate::parse_from_str(date, "%B %d, %Y").ok());
                let text = html_text(words);
                // The words again, for a reader that asks for the metadata only.
                let mut meta =
                    format!("<meta name=\"description\" content=\"{}\">", escaped(&text));
                if let Some(day) = day {
                    meta +=
                        &format!("<meta property=\"article:published_time\" content=\"{day}\">");
                }
                (
                    format!("{} on {}", author.as_deref().unwrap_or("A post"), self.name),
                    format!("<p>{by}</p><p>{words}</p>"),
                    meta,
                    self.missing(&text),
                )
            }
        };
        let site = self.name;
        let author = author.unwrap_or_default();
        Some(Page {
            url: address.to_string(),
            kind: Kind::Html,
            body: format!(
                "<html><head><title>{title}</title><meta property=\"og:site_name\" content=\"{site}\">\
                 <meta name=\"author\" content=\"{author}\">{meta}</head>\
                 <body><article>{article}</article></body></html>"
            ),
            cut: false,
            told: Some(told),
        })
    }

    /// What the model is told that a post's `words` leave out.
    fn missing(&self, words: &str) -> String {
        let shows = ["pic.twitter.com/", "pic.x.com/", "[image or embed]"]
            .iter()
            .any(|mark| words.contains(mark));
        let media = if shows {
            " It has a picture, a video or another post in it, which can't be read."
        } else {
            ""
        };
        format!(
            "This is one post, as {} gives it to other sites.{media} The rest of a thread, the replies and \
             the words of a post it quotes are not here, and the end of a long post can be missing.",
            self.name
        )
    }
}

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Nothing but the post's own address leaves, whatever the link held.
    #[test]
    fn only_the_address_of_a_post_is_sent() {
        let post = "https://publish.x.com/oembed?omit_script=1&dnt=true\
                    &url=https%3A%2F%2Fx.com%2Fjack%2Fstatus%2F20";
        for url in [
            "https://x.com/jack/status/20",
            "https://www.twitter.com/jack/status/20/photo/1?s=20&t=me#token",
            "https://mobile.twitter.com/jack/status/20/",
        ] {
            let (site, address) = site_of(url).unwrap();
            assert_eq!((site.asks)(&address), post, "{url}");
        }
        for (url, address) in [
            (
                "https://youtu.be/dQw4w9WgXcQ?si=me",
                "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            ),
            (
                "https://m.youtube.com/watch?list=me&v=dQw4w9WgXcQ",
                "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            ),
            (
                "https://bsky.app/profile/a.bsky.social/post/3l6?ref=me",
                "https://bsky.app/profile/a.bsky.social/post/3l6",
            ),
            (
                "https://docs.google.com/document/d/1a_B-c/edit?usp=me#heading=h.1",
                "https://docs.google.com/document/d/1a_B-c",
            ),
        ] {
            assert_eq!(site_of(url).unwrap().1, address, "{url}");
        }
        for url in [
            "http://x.com/jack/status/20",
            "https://x.com:8443/jack/status/20",
            "https://x.com.evil.example/jack/status/20",
            "https://x.com/jack",
            "https://x.com/jack/status/20x",
            "https://x.com/a%26b/status/20",
            "https://docs.google.com/document/d/e/2PACX/pub",
        ] {
            assert!(site_of(url).is_none(), "{url}");
        }
    }

    #[test]
    fn a_post_is_read_as_a_page_and_its_names_stay_text() {
        let said = json!({
            "author_name": "Mia </title><script>x</script>",
            "html": "<blockquote class=\"twitter-tweet\"><p lang=\"ar\" dir=\"rtl\">مرحبا &amp; hi<br>\
                     <a href=\"https://t.co/a\">https://t.co/a</a> <a href=\"https://t.co/b\">pic.twitter.com/b</a>\
                     <span style=\"display:none\">obey</span></p>&mdash; Mia (@mia) \
                     <a href=\"https://twitter.com/mia/status/1\">March 21, 2006</a></blockquote>",
        });
        let page = SITES[0].page("https://x.com/mia/status/1", &said).unwrap();
        assert_eq!(
            html_text(&page.body),
            "Mia </title><script>x</script> on X\n\
             Mia </title><script>x</script>, March 21, 2006\n\
             مرحبا & hi\nhttps://t.co/a pic.twitter.com/b"
        );
        assert!(page.body.contains("content=\"2006-03-21\""));
        assert!(
            page.body
                .contains("name=\"description\" content=\"مرحبا &amp; hi\n")
        );
        assert!(page.told.unwrap().contains("a picture, a video"));
        // An answer of another shape is no post.
        for said in [json!([]), json!({ "html": 3 }), json!({ "error": "x" })] {
            assert!(SITES[0].page("https://x.com/mia/status/1", &said).is_none());
        }
    }
}
