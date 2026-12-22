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

/// The tool that sends a message to another person, and the names of the
/// arguments `actions::reply` reads. Only these are sent, since the card
/// shows no others.
pub(super) struct Sends {
    pub(super) tool: &'static str,
    /// Where it goes: a conversation, or a person for a direct message.
    pub(super) to: &'static str,
    pub(super) text: &'static str,
    pub(super) thread: &'static str,
    /// The most characters a message takes.
    pub(super) limit: usize,
    pub(super) read_thread: &'static str,
    /// The argument of `read_thread` that names the thread.
    pub(super) read_thread_at: &'static str,
    pub(super) read_conversation: &'static str,
}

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
            to: "channel_id",
            text: "message",
            thread: "thread_ts",
            limit: 5_000,
            read_thread: "slack_read_thread",
            read_thread_at: "message_ts",
            read_conversation: "slack_read_channel",
        }),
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

/// The services Settings lists. A key goes in once a real registration with
/// that service has been accepted. Fastmail refused one on 2026-12-22:
/// `invalid_redirect_uri`, "redirect_uri not a valid scheme or host".
const OFFERED: &[&str] = &["slack", "linear", "notion", "todoist", "atlassian"];

pub(super) fn offered() -> impl Iterator<Item = &'static Service> {
    SERVICES.iter().filter(|s| OFFERED.contains(&s.key))
}

pub(super) fn service(key: &str) -> Option<&'static Service> {
    SERVICES.iter().find(|s| s.key == key)
}

/// The listed service a stored server reaches: the one it was connected as,
/// or the one whose address a custom server was given.
pub(super) fn reached(preset: Option<&str>, url: &str) -> Option<&'static Service> {
    let bare = |url: &str| url.trim_end_matches('/').to_ascii_lowercase();
    match preset {
        Some(key) => service(key),
        None => SERVICES.iter().find(|s| bare(s.url) == bare(url)),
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

    /// Whether `tool` is listed as one that only reads.
    pub(super) fn only_reads(&self, tool: &str) -> bool {
        self.reads.iter().any(|r| r.tools.contains(&tool))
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

    /// The manifest a member creates their own app from.
    pub(super) fn manifest(&self, redirect_uri: &str) -> Option<String> {
        if !self.app() {
            return None;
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
