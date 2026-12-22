//! The services a member can connect from Settings › Integrations. Each is
//! an MCP server whose address, permissions and read-only tools are fixed
//! here. A connected one is a `remote_mcp_servers` row with its key in
//! `preset`.
use serde_json::{Value, json};

use crate::params;
use crate::routes::connections;

/// How a service gets its OAuth client.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum ClientKind {
    /// Aquamarine registers itself at sign-in.
    Registered,
    /// The member's own app, else the one in `AQUAMARINE_<KEY>_CLIENT_ID`
    /// and `_CLIENT_SECRET`.
    App,
}

/// Tools that only read, allowed or not with one switch.
pub(super) struct Reads {
    pub(super) label: &'static str,
    pub(super) tools: &'static [&'static str],
}

/// The tool that sends a message to another person, or saves the draft of
/// one, and the names of the arguments `actions::reply` reads. Only these
/// are sent, since the card shows no others.
pub(super) struct Sends {
    pub(super) tool: &'static str,
    /// What the change is called in lists.
    pub(super) label: &'static str,
    pub(super) text: &'static str,
    pub(super) thread: &'static str,
    /// The most characters a message takes.
    pub(super) limit: usize,
    pub(super) read_thread: &'static str,
    /// The argument of `read_thread` that names the thread.
    pub(super) read_thread_at: &'static str,
    /// `None` for mail: the tool saves a draft in the thread it names, to
    /// the sender of the message it answers.
    pub(super) chat: Option<Chat>,
}

/// Where a chat message goes.
pub(super) struct Chat {
    /// The argument that names a conversation, or a person for a direct
    /// message.
    pub(super) to: &'static str,
    pub(super) read_conversation: &'static str,
}

/// A tool of a service that offers more than Aquamarine may use. The model,
/// the settings and a stored call use `name`; `servers::call_tool` calls
/// `remote` in its place.
pub(super) struct OwnTool {
    pub(super) name: &'static str,
    pub(super) remote: &'static str,
    pub(super) description: &'static str,
    /// What the model may send, as JSON.
    pub(super) input_schema: &'static str,
    /// The arguments a call may carry to the service.
    pub(super) takes: &'static [&'static str],
    /// The arguments every call adds, as JSON.
    pub(super) adds: &'static str,
}

/// Why a call of a service with its own tool list is refused.
pub(super) const NOT_LISTED: &str = "Aquamarine doesn’t use this tool.";

pub(super) struct Service {
    pub(super) key: &'static str,
    pub(super) name: &'static str,
    pub(super) summary: &'static str,
    pub(super) url: &'static str,
    /// The only permissions a sign-in asks for. With none, the sign-in names
    /// no permissions and the service applies its default.
    pub(super) scopes: &'static [&'static str],
    /// Extra parameters of the authorization URL.
    pub(super) authorize_params: &'static [(&'static str, &'static str)],
    pub(super) client: ClientKind,
    /// Every other tool of the service asks before each call.
    pub(super) reads: &'static [Reads],
    /// Those of `reads` whose results the service forbids storing.
    pub(super) unstored: &'static [&'static str],
    /// What always asks, named for the member.
    pub(super) asks: &'static [&'static str],
    /// Set for a service that messages people.
    pub(super) sends: Option<&'static Sends>,
    /// The only tools of the service that may be called. Empty for a service
    /// whose own list is used.
    pub(super) own: &'static [OwnTool],
    /// Signs in with Google, which documents no `resource` parameter and
    /// lets a member grant only some of the permissions asked for.
    pub(super) google: bool,
}

/// A service Aquamarine registers itself with. Its permissions and read-only
/// tools aren't known yet, so every tool asks.
const fn registered(
    key: &'static str,
    name: &'static str,
    summary: &'static str,
    url: &'static str,
) -> Service {
    Service {
        key,
        name,
        summary,
        url,
        scopes: &[],
        authorize_params: &[],
        client: ClientKind::Registered,
        reads: &[],
        unstored: &[],
        asks: &[],
        sends: None,
        own: &[],
        google: false,
    }
}

const SERVICES: &[Service] = &[
    Service {
        key: "slack",
        name: "Slack",
        summary: "Read threads and draft replies",
        url: "https://mcp.slack.com/mcp",
        scopes: &[
            "search:read.public",
            "search:read.private",
            "search:read.im",
            "search:read.mpim",
            "search:read.users",
            "channels:history",
            "groups:history",
            "im:history",
            "mpim:history",
            "users:read",
            "chat:write",
        ],
        authorize_params: &[],
        client: ClientKind::App,
        reads: &[
            Reads {
                label: "Search messages and channels",
                tools: &[
                    "slack_search_public",
                    "slack_search_public_and_private",
                    "slack_search_channels",
                ],
            },
            Reads {
                label: "Read channels and threads",
                tools: &["slack_read_channel", "slack_read_thread"],
            },
            Reads {
                label: "Look up people",
                tools: &["slack_search_users", "slack_read_user_profile"],
            },
        ],
        unstored: &[
            "slack_search_public",
            "slack_search_public_and_private",
            "slack_search_channels",
            "slack_search_users",
        ],
        asks: &["Send messages"],
        sends: Some(&Sends {
            tool: "slack_send_message",
            label: "Send a message",
            text: "message",
            thread: "thread_ts",
            limit: 5_000,
            read_thread: "slack_read_thread",
            read_thread_at: "message_ts",
            chat: Some(Chat {
                to: "channel_id",
                read_conversation: "slack_read_channel",
            }),
        }),
        own: &[],
        google: false,
    },
    Service {
        key: "gmail",
        name: "Gmail",
        summary: "Find mail to answer and draft replies",
        url: "https://gmailmcp.googleapis.com/mcp/v1",
        scopes: &[
            "https://www.googleapis.com/auth/gmail.readonly",
            "https://www.googleapis.com/auth/gmail.compose",
        ],
        // Google gives a refresh token only for offline access, and only
        // after the member has seen the permissions.
        authorize_params: &[("access_type", "offline"), ("prompt", "consent")],
        client: ClientKind::App,
        reads: &[
            Reads {
                label: "Search mail",
                tools: &["gmail_search_threads"],
            },
            Reads {
                label: "Read threads",
                tools: &["gmail_get_thread"],
            },
        ],
        unstored: &["gmail_search_threads"],
        asks: &["Save drafts"],
        sends: Some(&Sends {
            tool: "gmail_create_draft",
            label: "Save a draft",
            text: "body",
            thread: "threadId",
            limit: 10_000,
            read_thread: "gmail_get_thread",
            read_thread_at: "threadId",
            chat: None,
        }),
        // `gmail.compose` also allows sending, and Google's server has tools
        // that send, so nothing outside this list may be called.
        own: &[
            OwnTool {
                name: "gmail_search_threads",
                remote: "search_threads",
                description: "Finds mail threads in the person's Gmail, newest first, ten at a time. Answers each thread's id with the sender, date and labels of its newest message, and notes on what it says. Read a thread before drafting a reply to it.",
                input_schema: r#"{"type":"object","properties":{"query":{"type":"string","description":"A Gmail search, such as `in:inbox newer_than:1d -category:promotions` or `from:priya@example.com is:unread`."},"pageToken":{"type":"string","description":"The nextPageToken of the search before, for its next ten threads."}},"required":["query"]}"#,
                takes: &["query", "pageToken"],
                adds: r#"{"pageSize":10,"view":"THREAD_VIEW_SUMMARY"}"#,
            },
            OwnTool {
                name: "gmail_get_thread",
                remote: "get_thread",
                description: "Reads one mail thread: who sent each message and when, and notes on what each says.",
                input_schema: r#"{"type":"object","properties":{"threadId":{"type":"string","description":"A thread id from gmail_search_threads."}},"required":["threadId"]}"#,
                takes: &["threadId"],
                adds: r#"{"messageFormat":"PLAIN_TEXT"}"#,
            },
            OwnTool {
                name: "gmail_create_draft",
                remote: "create_draft",
                description: "Drafts a reply in a mail thread, to the sender of the newest message that the person did not write. The person reads the draft and decides whether to save it to Gmail. It is never sent.",
                input_schema: r#"{"type":"object","properties":{"threadId":{"type":"string","description":"The id of the thread to answer."},"body":{"type":"string","description":"The whole reply as plain text, without a subject or the quoted message."}},"required":["threadId","body"]}"#,
                takes: &["to", "subject", "body", "replyToMessageId"],
                adds: "{}",
            },
        ],
        google: true,
    },
    registered(
        "linear",
        "Linear",
        "Read and change issues",
        "https://mcp.linear.app/mcp",
    ),
    registered(
        "notion",
        "Notion",
        "Read and change pages",
        "https://mcp.notion.com/mcp",
    ),
    registered(
        "todoist",
        "Todoist",
        "Read and change tasks",
        "https://ai.todoist.net/mcp",
    ),
    registered(
        "fastmail",
        "Fastmail",
        "Find mail to answer",
        "https://api.fastmail.com/mcp",
    ),
    registered(
        "atlassian",
        "Atlassian",
        "Read and change Jira issues and Confluence pages",
        "https://mcp.atlassian.com/v1/mcp",
    ),
];

/// The services Settings lists. One that Aquamarine registers itself with
/// goes in once a real registration has been accepted. Fastmail refused one on 2026-12-22:
/// `invalid_redirect_uri`, "redirect_uri not a valid scheme or host".
const OFFERED: &[&str] = &["slack", "gmail", "linear", "notion", "todoist", "atlassian"];

pub(super) fn offered() -> impl Iterator<Item = &'static Service> {
    SERVICES.iter().filter(|s| OFFERED.contains(&s.key))
}

pub(super) fn service(key: &str) -> Option<&'static Service> {
    SERVICES.iter().find(|s| s.key == key)
}

/// The listed service a stored server reaches: the one it was connected as,
/// or the one whose address a custom server was given. A service with its own
/// tool list is reached by any address on its host.
pub(super) fn reached(preset: Option<&str>, url: &str) -> Option<&'static Service> {
    let bare = |url: &str| url.trim_end_matches('/').to_ascii_lowercase();
    let host = |url: &str| {
        let host = url::Url::parse(url.trim())
            .ok()?
            .host_str()?
            .to_ascii_lowercase();
        Some(host.trim_end_matches('.').to_string())
    };
    match preset {
        Some(key) => service(key),
        None => SERVICES
            .iter()
            .find(|s| bare(s.url) == bare(url) || (!s.own.is_empty() && host(s.url) == host(url))),
    }
}

/// The service that lists `tool`, by the service's own name for it.
pub(super) fn with_tool(tool: &str) -> Option<&'static Service> {
    SERVICES
        .iter()
        .find(|s| s.only_reads(tool) || s.sends.is_some_and(|sends| sends.tool == tool))
}

/// The tools that message people, as a list for SQL.
pub(super) fn send_tools_sql() -> String {
    let tools: Vec<String> = SERVICES
        .iter()
        .filter_map(|s| s.sends)
        .map(|sends| format!("'{}'", sends.tool))
        .collect();
    tools.join(", ")
}

/// The label of the message a stored change holds, as SQL.
pub(super) fn send_labels_sql() -> String {
    let labels: String = SERVICES
        .iter()
        .filter_map(|s| s.sends)
        .map(|sends| format!(" WHEN '{}' THEN '{}'", sends.tool, sends.label))
        .collect();
    format!("CASE split_part(tool, '__', 2){labels} ELSE summary END")
}

/// Whether a call of `tool` always asks the member first, whatever a server
/// or a workflow is set to: any tool of a service that messages people,
/// except those listed as only reading.
pub(super) fn always_asks(preset: Option<&str>, url: &str, tool: &str) -> bool {
    reached(preset, url).is_some_and(|s| s.sends.is_some() && !s.only_reads(tool))
}

impl Service {
    /// The `scope` parameter of a sign-in.
    pub(super) fn scope(&self) -> Option<String> {
        (!self.scopes.is_empty()).then(|| self.scopes.join(" "))
    }

    /// Needs an app that a person made, as opposed to registering itself.
    pub(super) fn app(&self) -> bool {
        self.client == ClientKind::App
    }

    /// The operator set up an app for this service.
    pub(super) fn server_app(&self) -> bool {
        self.app() && connections::credentials(self.key).is_some()
    }

    /// The switch that allows `tool`, if it is listed as one that only reads.
    pub(super) fn read_switch(&self, tool: &str) -> Option<&'static str> {
        let read = self.reads.iter().find(|r| r.tools.contains(&tool))?;
        Some(read.label)
    }

    /// Whether `tool` is listed as one that only reads.
    pub(super) fn only_reads(&self, tool: &str) -> bool {
        self.read_switch(tool).is_some()
    }

    /// Whether the service's text is read as mail (`mail.rs`).
    pub(super) fn mail(&self) -> bool {
        self.sends.is_some_and(|sends| sends.chat.is_none())
    }

    /// The service's own name for `tool` and the arguments to send it, or
    /// why the call is refused.
    pub(super) fn call(&self, tool: &str, arguments: Value) -> Result<(String, Value), String> {
        if self.own.is_empty() {
            return Ok((tool.to_string(), arguments));
        }
        let own = self.own.iter().find(|own| own.name == tool);
        let (Some(own), Value::Object(mut arguments)) = (own, arguments) else {
            return Err(NOT_LISTED.into());
        };
        if !arguments
            .keys()
            .all(|key| own.takes.contains(&key.as_str()))
        {
            return Err(NOT_LISTED.into());
        }
        if let Ok(Value::Object(adds)) = serde_json::from_str(own.adds) {
            arguments.extend(adds);
        }
        Ok((own.remote.to_string(), Value::Object(arguments)))
    }

    /// The tools to store for a service with its own list: those of `listed`,
    /// the names the service answered, that Aquamarine uses.
    pub(super) fn own_tools(&self, listed: &[&str]) -> Vec<Value> {
        self.own
            .iter()
            .filter(|own| listed.contains(&own.remote))
            .map(|own| {
                json!({
                    "name": own.name,
                    "description": own.description,
                    "input_schema": serde_json::from_str::<Value>(own.input_schema)
                        .unwrap_or_else(|_| json!({ "type": "object" })),
                    "read_only": self.only_reads(own.name),
                })
            })
            .collect()
    }

    /// The client a sign-in or refresh uses. `stored` is what the last
    /// sign-in saved; for an app it only adds the issuer, so the secret is
    /// read from where the member or the operator set it.
    pub(super) fn client_information(
        &self,
        own_id: Option<&str>,
        own_secret: Option<&str>,
        stored: Option<Value>,
    ) -> Option<Value> {
        if !self.app() {
            return stored;
        }
        let own = own_id.filter(|id| !params::blank(id));
        let (id, secret) = match own {
            Some(id) => (id.to_string(), own_secret.unwrap_or_default().to_string()),
            None => {
                let server = connections::credentials(self.key)?;
                (server.client_id, server.client_secret)
            }
        };
        let mut info = json!({
            "client_id": id,
            "client_secret": secret,
            "token_endpoint_auth_method": "client_secret_post",
        });
        if let Some(stored) = stored
            && stored["client_id"] == info["client_id"]
            && let Some(issuer) = stored.get("issuer")
        {
            info["issuer"] = issuer.clone();
        }
        Some(info)
    }

    /// What a member pastes to make their own app: Slack's manifest, or for
    /// Google, which has none, the redirect address.
    pub(super) fn manifest(&self, redirect_uri: &str) -> Option<String> {
        if !self.app() {
            return None;
        }
        if self.google {
            return Some(redirect_uri.to_string());
        }
        let manifest = json!({
            "display_information": { "name": "Aquamarine" },
            "oauth_config": {
                "redirect_urls": [redirect_uri],
                "scopes": { "user": self.scopes },
            },
            "settings": { "is_mcp_enabled": true },
        });
        serde_json::to_string_pretty(&manifest).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_message_always_asks_on_a_custom_server_with_the_services_address_too() {
        for (preset, url, tool, asks) in [
            (Some("slack"), "", "slack_send_message", true),
            (Some("slack"), "", "slack_schedule_message", true),
            (Some("slack"), "", "slack_read_thread", false),
            (
                None,
                "https://MCP.slack.com/mcp/",
                "slack_send_message",
                true,
            ),
            (
                None,
                "https://tools.example/mcp",
                "slack_send_message",
                false,
            ),
            (Some("linear"), "", "create_issue", false),
        ] {
            assert_eq!(
                always_asks(preset, url, tool),
                asks,
                "{preset:?} {url} {tool}"
            );
        }
    }

    #[test]
    fn gmail_takes_only_the_listed_tools_and_arguments() {
        let gmail = service("gmail").unwrap();
        assert_eq!(
            gmail.call("gmail_get_thread", json!({ "threadId": "t1" })),
            Ok((
                "get_thread".into(),
                json!({ "threadId": "t1", "messageFormat": "PLAIN_TEXT" })
            ))
        );
        for (tool, arguments) in [
            ("send_message", json!({})),
            ("create_draft", json!({ "body": "Hi" })),
            (
                "gmail_create_draft",
                json!({ "body": "Hi", "cc": ["a@b.example"] }),
            ),
            ("gmail_get_thread", json!("t1")),
        ] {
            assert_eq!(
                gmail.call(tool, arguments.clone()),
                Err(NOT_LISTED.into()),
                "{tool} {arguments}"
            );
        }
        for own in gmail.own {
            for text in [own.input_schema, own.adds] {
                assert!(serde_json::from_str::<Value>(text).is_ok(), "{text}");
            }
        }
    }

    #[test]
    fn any_address_on_gmails_host_is_gmail() {
        for (url, is) in [
            ("https://gmailmcp.googleapis.com/mcp/v1", true),
            ("https://GMAILMCP.googleapis.com./other?x=1", true),
            ("https://gmailmcp.googleapis.com.example/mcp/v1", false),
        ] {
            let key = reached(None, url).map(|s| s.key);
            assert_eq!(key == Some("gmail"), is, "{url}");
        }
    }

    #[test]
    fn the_index_for_the_cleanup_covers_every_message_tool() {
        let index = include_str!("../../../migrations/20261223200000_index_mail_drafts.sql");
        assert!(index.contains(&format!("IN ({})", send_tools_sql())));
    }

    #[test]
    fn a_members_app_is_used_with_its_own_secret_and_the_issuer_it_signed_in_with() {
        let slack = service("slack").unwrap();
        let stored = json!({ "client_id": "mine", "issuer": "https://slack.com" });
        let info = slack
            .client_information(Some("mine"), Some("s3"), Some(stored.clone()))
            .unwrap();
        assert_eq!(
            info,
            json!({
                "client_id": "mine",
                "client_secret": "s3",
                "token_endpoint_auth_method": "client_secret_post",
                "issuer": "https://slack.com",
            })
        );
        let changed = slack
            .client_information(Some("other"), Some("s3"), Some(stored))
            .unwrap();
        assert_eq!(changed.get("issuer"), None);
    }
}
