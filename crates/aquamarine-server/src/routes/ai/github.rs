//! What GitHub needs beyond `catalog`: whose account is signed in, whether
//! the app is installed on any repository, and the lines of its changes.
use serde_json::{Map, Value, json};

use super::servers::first;
use super::toolbox::quoted;
use super::{http_config, mcp};
use crate::{outbound, params};

pub(super) const KEY: &str = "github";
const API: &str = "https://api.github.com";

/// The username `token` belongs to and whether the app is installed, as the
/// `account` column holds them. What GitHub doesn't answer is left out.
/// Blocks on DNS and HTTP.
pub(super) fn account(token: &str) -> Value {
    let read = |path: &str| -> Option<Value> {
        let url = format!("{API}{path}");
        let agent = outbound::agent(&url, http_config(mcp::TIMEOUT, mcp::OPEN_TIMEOUT)).ok()?;
        let mut response = agent
            .get(&url)
            .header("Authorization", format!("Bearer {token}"))
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .call()
            .ok()?;
        if response.status() != 200 {
            return None;
        }
        let body = response.body_mut().with_config().limit(1024 * 1024);
        serde_json::from_slice(&body.read_to_vec().ok()?).ok()
    };
    known(
        read("/user").as_ref(),
        read("/user/installations?per_page=1").as_ref(),
    )
}

fn known(user: Option<&Value>, installations: Option<&Value>) -> Value {
    let mut account = Map::new();
    if let Some(login) = user.and_then(|u| u["login"].as_str()) {
        account.insert("name".into(), json!(login));
    }
    if let Some(count) = installations.and_then(|i| i["total_count"].as_u64()) {
        account.insert("installed".into(), json!(count > 0));
    }
    Value::Object(account)
}

/// Where the member installs the app or chooses its repositories. GitHub's
/// list of installed apps doesn't show one that isn't installed, and the
/// server's app has an install page only with `AQUAMARINE_GITHUB_APP_SLUG`,
/// so without either there is no address. The member's own app is in the
/// list of apps they registered.
pub(super) fn install_url(own_app: bool, installed: Option<bool>) -> Option<String> {
    let slug = std::env::var("AQUAMARINE_GITHUB_APP_SLUG").ok();
    install_page(own_app, slug.as_deref(), installed)
}

fn install_page(own_app: bool, slug: Option<&str>, installed: Option<bool>) -> Option<String> {
    let slug = slug.map(str::trim).filter(|slug| {
        !own_app && !slug.is_empty() && slug.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    });
    match (slug, installed) {
        (Some(slug), _) => Some(format!("https://github.com/apps/{slug}/installations/new")),
        (None, Some(true)) => Some("https://github.com/settings/installations".into()),
        (None, _) => own_app.then(|| "https://github.com/settings/apps".into()),
    }
}

/// The line of a change, or `None` for a read.
pub(super) fn summary(tool: &str, args: &Map<String, Value>) -> Option<String> {
    let text = |key: &str| args.get(key).map(params::to_s).unwrap_or_default();
    let repository = format!("{}/{}", text("owner"), text("repo"));
    let issue = format!("{repository}#{}", text("issue_number"));
    let line = match tool {
        "github_comment" => format!("Comment on {issue}"),
        "github_reply_to_review_comment" => {
            format!(
                "Reply to a review comment on {repository}#{}",
                text("pullNumber")
            )
        }
        "github_open_issue" => format!("Open an issue in {repository}: {}", quoted(&text("title"))),
        "github_edit_issue" => {
            let edits = ["title", "labels", "assignees"]
                .iter()
                .any(|key| args.contains_key(*key));
            match (text("state").as_str(), edits) {
                ("closed", false) => format!("Close {issue}"),
                ("closed", true) => format!("Edit and close {issue}"),
                ("open", false) => format!("Reopen {issue}"),
                ("open", true) => format!("Edit and reopen {issue}"),
                _ => format!("Edit {issue}"),
            }
        }
        _ => return None,
    };
    Some(first(&line, 200))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_answer_of_no_installations_says_that_the_app_is_not_installed() {
        let user = json!({ "login": "mona", "email": "mona@example.com" });
        let count = |n: u64| json!({ "total_count": n, "installations": [] });
        for (user, installations, expected) in [
            (
                Some(&user),
                Some(&count(0)),
                json!({ "name": "mona", "installed": false }),
            ),
            (
                Some(&user),
                Some(&count(2)),
                json!({ "name": "mona", "installed": true }),
            ),
            (Some(&user), None, json!({ "name": "mona" })),
            (None, Some(&json!({ "message": "Not Found" })), json!({})),
        ] {
            assert_eq!(known(user, installations), expected);
        }
    }

    #[test]
    fn a_change_is_named_by_its_repository_and_number() {
        let at = |mut rest: Value| {
            rest["owner"] = json!("mona");
            rest["repo"] = json!("notes");
            rest
        };
        for (tool, args, line) in [
            (
                "github_comment",
                json!({ "issue_number": 12, "body": "Done" }),
                Some("Comment on mona/notes#12"),
            ),
            (
                "github_reply_to_review_comment",
                json!({ "pullNumber": 7, "commentId": 90, "body": "Done" }),
                Some("Reply to a review comment on mona/notes#7"),
            ),
            (
                "github_open_issue",
                json!({ "title": "Fix the search" }),
                Some("Open an issue in mona/notes: “Fix the search”"),
            ),
            (
                "github_edit_issue",
                json!({ "issue_number": 12, "state": "closed", "state_reason": "completed" }),
                Some("Close mona/notes#12"),
            ),
            (
                "github_edit_issue",
                json!({ "issue_number": 12, "state": "closed", "title": "New" }),
                Some("Edit and close mona/notes#12"),
            ),
            ("github_read_issue", json!({ "issue_number": 12 }), None),
        ] {
            let args = at(args);
            assert_eq!(
                summary(tool, args.as_object().unwrap()).as_deref(),
                line,
                "{tool}"
            );
        }
    }

    #[test]
    fn the_install_page_is_only_named_where_the_app_is_found() {
        let slug = Some("aquamarine-notes");
        let page = Some("https://github.com/apps/aquamarine-notes/installations/new");
        let own = Some("https://github.com/settings/apps");
        let installations = Some("https://github.com/settings/installations");
        for (own_app, slug, installed, url) in [
            (false, slug, Some(false), page),
            (false, slug, Some(true), page),
            (false, Some(" "), Some(false), None),
            (false, Some("a/../b"), Some(false), None),
            (false, None, Some(false), None),
            (false, None, None, None),
            (false, None, Some(true), installations),
            (true, slug, Some(false), own),
            (true, slug, Some(true), installations),
        ] {
            assert_eq!(
                install_page(own_app, slug, installed).as_deref(),
                url,
                "{own_app} {slug:?} {installed:?}"
            );
        }
    }
}
