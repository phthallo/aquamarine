//! The services a member can connect from Settings › Integrations. Each is
//! an MCP server whose address, permissions and read-only tools are fixed
//! here. A connected one is a `remote_mcp_servers` row with its key in
//! `preset`.
use serde_json::{Value, json};

use super::github;
use super::servers::Reached;
use crate::params;
use crate::routes::connections;

/// How a service gets its OAuth client.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum ClientKind {
    /// Aquamarine registers itself at sign-in.
    Registered,
    /// The member's own app, else the one in `AQUAMARINE_<NAME>_CLIENT_ID`
    /// and `_CLIENT_SECRET`, with this name.
    App(&'static str),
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

/// A tool that the member may be offered to always allow (`tool_offer.rs`):
/// nobody else sees what a call of it makes, and none deletes anything,
/// whatever its arguments.
pub(super) struct Offered {
    pub(super) tool: &'static str,
    /// The one of `asks` that it is.
    pub(super) label: &'static str,
    /// Everything that a call does, after "Always allow".
    pub(super) does: &'static str,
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
    /// The arguments a call may carry to the service, besides `PAGING`.
    pub(super) takes: &'static [&'static str],
    /// The arguments every call has unless it carries them itself, as JSON.
    pub(super) adds: &'static str,
}

/// A fixed read of what changed in a service, for a workflow's step "Get
/// what's new" (`whats_new`). The model writes none of it.
pub(super) struct News {
    /// Names its position, with the service's key before it.
    pub(super) key: &'static str,
    /// The choice of the step's source that turns it on.
    pub(super) choice: &'static str,
    /// One of `reads`.
    pub(super) tool: &'static str,
    /// The fixed words of a search. The times, and what the member chose,
    /// are added to them.
    pub(super) query: &'static str,
}

/// What code sends to a read for a longer or sorted page. No schema has
/// these, so no model does.
const PAGING: &[&str] = &["pageSize", "perPage", "sort", "order"];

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
    /// Whether a new description of a tool turns its switch off, as new inputs
    /// always do.
    pub(super) follows_descriptions: bool,
    /// Those of `reads` whose results the service forbids storing.
    pub(super) unstored: &'static [&'static str],
    /// Empty for a service that "What's new" can't read.
    pub(super) news: &'static [News],
    /// What always asks, named for the member.
    pub(super) asks: &'static [&'static str],
    pub(super) offered: &'static [Offered],
    /// Set for a service that messages people.
    pub(super) sends: Option<&'static Sends>,
    /// The only tools of the service that may be called. Empty for a service
    /// whose own list is used.
    pub(super) own: &'static [OwnTool],
    /// Whether a sign-in and a refresh send the `resource` parameter. False
    /// for a service that doesn't document it.
    pub(super) names_resource: bool,
    /// Signs in with Google, which lets a member grant only some of the
    /// permissions asked for.
    pub(super) google: bool,
}

/// The input schema of a tool that takes a repository: its other properties,
/// and the names of the required ones, each with a comma before it.
macro_rules! in_repo {
    ($properties:literal, $required:literal) => {
        concat!(
            r#"{"type":"object","properties":{"owner":{"type":"string","description":"The user or organization that owns the repository."},"repo":{"type":"string","description":"The repository's name without its owner."}"#,
            $properties,
            r#"},"required":["owner","repo""#,
            $required,
            "]}"
        )
    };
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
        follows_descriptions: false,
        unstored: &[],
        news: &[],
        asks: &[],
        offered: &[],
        sends: None,
        own: &[],
        names_resource: true,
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
        client: ClientKind::App("slack"),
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
        follows_descriptions: false,
        unstored: &[
            "slack_search_public",
            "slack_search_public_and_private",
            "slack_search_channels",
            "slack_search_users",
        ],
        news: &[],
        asks: &["Send messages"],
        offered: &[],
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
        names_resource: true,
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
        client: ClientKind::App("gmail"),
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
        follows_descriptions: false,
        unstored: &["gmail_search_threads"],
        news: &[News {
            key: "inbox",
            choice: "inbox",
            tool: "gmail_search_threads",
            query: "in:inbox",
        }],
        asks: &["Save drafts"],
        offered: &[Offered {
            tool: "gmail_create_draft",
            label: "Save drafts",
            does: "saving Gmail drafts",
        }],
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
        names_resource: false,
        google: true,
    },
    Service {
        key: "github",
        name: "GitHub",
        summary: "Find issues and reviews waiting for you",
        url: "https://api.githubcopilot.com/mcp/",
        // A GitHub App's permissions are set on the app, not at sign-in.
        scopes: &[],
        authorize_params: &[],
        client: ClientKind::App("github_app"),
        reads: &[
            Reads {
                label: "Search issues and pull requests",
                tools: &["github_search_issues", "github_search_pull_requests"],
            },
            Reads {
                label: "Read issues and pull requests",
                tools: &[
                    "github_read_issue",
                    "github_read_issue_comments",
                    "github_read_pull_request",
                    "github_read_pull_request_files",
                    "github_read_pull_request_comments",
                    "github_read_pull_request_reviews",
                    "github_read_review_comments",
                ],
            },
            Reads {
                label: "Search and read files",
                tools: &["github_search_code", "github_read_file"],
            },
        ],
        follows_descriptions: false,
        unstored: &[],
        // Searches, because GitHub's notifications can't be read. One search
        // finds issues or pull requests, not both, so with every choice on
        // these are all the requests a run may make.
        news: &[
            News {
                key: "reviews",
                choice: "reviews",
                tool: "github_search_pull_requests",
                query: "is:open review-requested:@me",
            },
            News {
                key: "mentions-issues",
                choice: "mentions",
                tool: "github_search_issues",
                query: "mentions:@me",
            },
            News {
                key: "mentions-pulls",
                choice: "mentions",
                tool: "github_search_pull_requests",
                query: "mentions:@me",
            },
            News {
                key: "assigned",
                choice: "assigned",
                tool: "github_search_issues",
                query: "is:open assignee:@me",
            },
        ],
        asks: &["Comment", "Open and edit issues"],
        offered: &[],
        sends: None,
        // GitHub's server also has tools that merge, delete and push, so
        // nothing outside this list may be called. `method` is fixed in
        // `adds` because `issue_read`, `pull_request_read` and `issue_write`
        // each do several things.
        // The searches leave out `user` and `labels`: GitHub answers whole
        // objects for them, which would fill a result (`RESULT_LIMIT`).
        own: &[
            OwnTool {
                name: "github_search_issues",
                remote: "search_issues",
                description: "Finds GitHub issues by meaning, twenty at a time. GitHub notifications can't be read. For what needs the person, search with qualifiers alone: `is:open assignee:@me` for issues assigned to them, `mentions:@me updated:>=2026-01-31` for recent ones that mention them, and github_search_pull_requests for reviews. Answers each issue's number, title and link (html_url), without its text, author or labels.",
                input_schema: r#"{"type":"object","properties":{"query":{"type":"string","description":"What the issue is about in plain words, without quotes or OR, and qualifiers to narrow it, such as `login fails after a password reset repo:mona/notes is:open label:bug`."},"page":{"type":"integer","minimum":1}},"required":["query"]}"#,
                takes: &["query", "page"],
                adds: r#"{"perPage":20,"fields":["number","title","state","html_url","comments","created_at","updated_at"]}"#,
            },
            OwnTool {
                name: "github_search_pull_requests",
                remote: "search_pull_requests",
                description: "Finds GitHub pull requests, twenty at a time. For those waiting for the person's review, search `is:open review-requested:@me`; for their own, `is:open author:@me`; for recent ones that mention them, `mentions:@me updated:>=2026-01-31`. Answers each pull request's number, title and link (html_url), without its text or author.",
                input_schema: r#"{"type":"object","properties":{"query":{"type":"string","description":"A GitHub pull request search, such as `is:open review-requested:@me` or `repo:mona/notes is:merged`."},"page":{"type":"integer","minimum":1}},"required":["query"]}"#,
                takes: &["query", "page"],
                adds: r#"{"perPage":20,"fields":["number","title","state","draft","html_url","comments","created_at","updated_at"]}"#,
            },
            OwnTool {
                name: "github_read_issue",
                remote: "issue_read",
                description: "Reads one GitHub issue: its text, state, labels and assignees.",
                input_schema: in_repo!(
                    r#","issue_number":{"type":"integer"}"#,
                    r#","issue_number""#
                ),
                takes: &["owner", "repo", "issue_number"],
                adds: r#"{"method":"get"}"#,
            },
            OwnTool {
                name: "github_read_issue_comments",
                remote: "issue_read",
                description: "Reads the comments on a GitHub issue, thirty at a time.",
                input_schema: in_repo!(
                    r#","issue_number":{"type":"integer"},"page":{"type":"integer","minimum":1}"#,
                    r#","issue_number""#
                ),
                takes: &["owner", "repo", "issue_number", "page"],
                adds: r#"{"method":"get_comments","perPage":30}"#,
            },
            OwnTool {
                name: "github_read_pull_request",
                remote: "pull_request_read",
                description: "Reads one GitHub pull request: its text, state, branches and reviewers.",
                input_schema: in_repo!(r#","pullNumber":{"type":"integer"}"#, r#","pullNumber""#),
                takes: &["owner", "repo", "pullNumber"],
                adds: r#"{"method":"get"}"#,
            },
            OwnTool {
                name: "github_read_pull_request_files",
                remote: "pull_request_read",
                description: "Reads the files that a GitHub pull request changes, each with its diff, twenty at a time.",
                input_schema: in_repo!(
                    r#","pullNumber":{"type":"integer"},"page":{"type":"integer","minimum":1}"#,
                    r#","pullNumber""#
                ),
                takes: &["owner", "repo", "pullNumber", "page"],
                adds: r#"{"method":"get_files","perPage":20}"#,
            },
            OwnTool {
                name: "github_read_pull_request_comments",
                remote: "pull_request_read",
                description: "Reads the comments in the conversation of a GitHub pull request, thirty at a time. Comments on lines of code are in github_read_review_comments.",
                input_schema: in_repo!(
                    r#","pullNumber":{"type":"integer"},"page":{"type":"integer","minimum":1}"#,
                    r#","pullNumber""#
                ),
                takes: &["owner", "repo", "pullNumber", "page"],
                adds: r#"{"method":"get_comments","perPage":30}"#,
            },
            OwnTool {
                name: "github_read_pull_request_reviews",
                remote: "pull_request_read",
                description: "Reads the reviews of a GitHub pull request: who approved it, who asked for changes, and what they wrote.",
                input_schema: in_repo!(
                    r#","pullNumber":{"type":"integer"},"page":{"type":"integer","minimum":1}"#,
                    r#","pullNumber""#
                ),
                takes: &["owner", "repo", "pullNumber", "page"],
                adds: r#"{"method":"get_reviews","perPage":30}"#,
            },
            OwnTool {
                name: "github_read_review_comments",
                remote: "pull_request_read",
                description: "Reads the comments on lines of code in a GitHub pull request, by thread. The number after `discussion_r` in a comment's html_url is its commentId.",
                input_schema: in_repo!(
                    r#","pullNumber":{"type":"integer"},"after":{"type":"string","description":"The endCursor of the answer before, for its next threads."}"#,
                    r#","pullNumber""#
                ),
                takes: &["owner", "repo", "pullNumber", "after"],
                adds: r#"{"method":"get_review_comments","perPage":30}"#,
            },
            OwnTool {
                name: "github_search_code",
                remote: "search_code",
                description: "Finds text in the files of GitHub repositories, twenty files at a time. It searches all of GitHub, so name the repository with `repo:owner/name`.",
                input_schema: r#"{"type":"object","properties":{"query":{"type":"string","maxLength":256,"description":"A GitHub code search, such as `retry repo:mona/notes path:src language:go`."},"page":{"type":"integer","minimum":1}},"required":["query"]}"#,
                takes: &["query", "page"],
                adds: r#"{"perPage":20,"fields":["name","path","repository","text_matches"]}"#,
            },
            OwnTool {
                name: "github_read_file",
                remote: "get_file_contents",
                description: "Reads a file in a GitHub repository, or lists the files of a folder.",
                input_schema: in_repo!(
                    r#","path":{"type":"string","description":"The file or folder. Leave it out for the top folder."},"ref":{"type":"string","description":"A branch, tag or commit. Leave it out for the default branch."}"#,
                    ""
                ),
                takes: &["owner", "repo", "path", "ref"],
                adds: r#"{"fields":["type","name","path","size"]}"#,
            },
            OwnTool {
                name: "github_comment",
                remote: "add_issue_comment",
                description: "Comments on a GitHub issue or pull request, as the person.",
                input_schema: in_repo!(
                    r#","issue_number":{"type":"integer","description":"The number of the issue or pull request."},"body":{"type":"string","description":"The comment, in Markdown."}"#,
                    r#","issue_number","body""#
                ),
                takes: &["owner", "repo", "issue_number", "body"],
                adds: "{}",
            },
            OwnTool {
                name: "github_reply_to_review_comment",
                remote: "add_reply_to_pull_request_comment",
                description: "Replies to a comment on a line of code in a GitHub pull request, as the person.",
                input_schema: in_repo!(
                    r#","pullNumber":{"type":"integer"},"commentId":{"type":"integer","description":"The id of the comment to answer, from github_read_review_comments."},"body":{"type":"string","description":"The reply, in Markdown."}"#,
                    r#","pullNumber","commentId","body""#
                ),
                takes: &["owner", "repo", "pullNumber", "commentId", "body"],
                adds: "{}",
            },
            OwnTool {
                name: "github_open_issue",
                remote: "issue_write",
                description: "Opens a GitHub issue, as the person.",
                input_schema: in_repo!(
                    r#","title":{"type":"string"},"body":{"type":"string","description":"In Markdown."},"labels":{"type":"array","items":{"type":"string"}},"assignees":{"type":"array","items":{"type":"string"},"description":"GitHub usernames."}"#,
                    r#","title""#
                ),
                takes: &["owner", "repo", "title", "body", "labels", "assignees"],
                adds: r#"{"method":"create"}"#,
            },
            OwnTool {
                name: "github_edit_issue",
                remote: "issue_write",
                description: "Changes the title, labels or assignees of a GitHub issue, or closes or reopens it, as the person. Send only what changes.",
                input_schema: in_repo!(
                    r#","issue_number":{"type":"integer"},"title":{"type":"string"},"labels":{"type":"array","items":{"type":"string"},"description":"Every label the issue should have. Replaces the present ones."},"assignees":{"type":"array","items":{"type":"string"},"description":"The usernames of everyone assigned. Replaces the present ones."},"state":{"type":"string","enum":["open","closed"]},"state_reason":{"type":"string","enum":["completed","not_planned"],"description":"Why it is closed."}"#,
                    r#","issue_number""#
                ),
                takes: &[
                    "owner",
                    "repo",
                    "issue_number",
                    "title",
                    "labels",
                    "assignees",
                    "state",
                    "state_reason",
                ],
                adds: r#"{"method":"update"}"#,
            },
        ],
        names_resource: false,
        google: false,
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
    // Every tool here is marked as read-only in Todoist's open source server,
    // github.com/Doist/todoist-mcp (14.0.5). `view-attachment` is too, but it
    // reads any address it is given, which could carry text out.
    Service {
        reads: &[
            Reads {
                label: "Search tasks and projects",
                tools: &[
                    "search",
                    "find-tasks",
                    "find-tasks-by-date",
                    "find-completed-tasks",
                    "find-projects",
                    "find-sections",
                    "find-labels",
                    "find-filters",
                    "list-workspaces",
                ],
            },
            Reads {
                label: "Read tasks, projects and comments",
                tools: &[
                    "fetch",
                    "fetch-object",
                    "get-overview",
                    "find-comments",
                    "find-reminders",
                ],
            },
            Reads {
                label: "Read activity and statistics",
                tools: &[
                    "find-activity",
                    "get-productivity-stats",
                    "get-project-activity-stats",
                    "get-project-health",
                    "get-workspace-insights",
                ],
            },
            Reads {
                label: "Look up people",
                tools: &["find-project-collaborators", "user-info"],
            },
        ],
        follows_descriptions: true,
        asks: &["Comment", "Change tasks and projects"],
        ..registered(
            "todoist",
            "Todoist",
            "Read and change tasks",
            "https://ai.todoist.net/mcp",
        )
    },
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
const OFFERED: &[&str] = &[
    "slack",
    "gmail",
    "github",
    "linear",
    "notion",
    "todoist",
    "atlassian",
];

pub(super) fn offered() -> impl Iterator<Item = &'static Service> {
    SERVICES.iter().filter(|s| OFFERED.contains(&s.key))
}

pub(super) fn service(key: &str) -> Option<&'static Service> {
    SERVICES.iter().find(|s| s.key == key)
}

/// The listed service a stored server reaches: the one it was connected as,
/// or the one whose address a custom server was given. A service with its own
/// tool list is reached by any address on its host. GitHub's server answers
/// on a host for each plan too, such as `api.business.githubcopilot.com`.
pub(super) fn reached(preset: Option<&str>, url: &str) -> Option<&'static Service> {
    let bare = |url: &str| url.trim_end_matches('/').to_ascii_lowercase();
    let host = |url: &str| {
        let host = url::Url::parse(url.trim())
            .ok()?
            .host_str()?
            .to_ascii_lowercase();
        Some(host.trim_end_matches('.').to_string())
    };
    let given = host(url);
    let on_host = |s: &Service| {
        given == host(s.url)
            || (s.key == github::KEY
                && given.as_deref().is_some_and(|host| {
                    host == "githubcopilot.com" || host.ends_with(".githubcopilot.com")
                }))
    };
    match preset {
        Some(key) => service(key),
        None => SERVICES
            .iter()
            .find(|s| bare(s.url) == bare(url) || (!s.own.is_empty() && on_host(s))),
    }
}

/// The service that lists the tool a run called as `<server>__<tool>`. Todoist's
/// names, such as `search`, don't say whose they are, so there the server's
/// part has to: by the member's `servers`, or for one that is gone its name.
pub(super) fn called<'a>(
    name: &'a str,
    servers: &[Reached],
) -> Option<(&'static Service, &'a str)> {
    let (server, tool) = name.split_once("__")?;
    let service = with_tool(tool)?;
    let own = |name: &str| {
        name.strip_prefix(service.key)
            .is_some_and(|rest| rest.starts_with('_'))
    };
    let from_it = match servers.iter().find(|(slug, _)| slug == server) {
        Some((_, reached)) => reached.is_some_and(|reached| reached.key == service.key),
        None => own(server),
    };
    (own(tool) || from_it).then_some((service, tool))
}

/// The service that lists `tool`, by the service's own name for it.
pub(super) fn with_tool(tool: &str) -> Option<&'static Service> {
    SERVICES
        .iter()
        .find(|s| s.only_reads(tool) || s.sends.is_some_and(|sends| sends.tool == tool))
}

/// The tools that message people, as a list for SQL.
pub(in crate::routes) fn send_tools_sql() -> String {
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
/// or a workflow is set to: any tool of a service with listed reads, except
/// those reads.
pub(super) fn always_asks(preset: Option<&str>, url: &str, tool: &str) -> bool {
    reached(preset, url).is_some_and(|s| !s.reads.is_empty() && !s.only_reads(tool))
}

impl Service {
    /// The `scope` parameter of a sign-in.
    pub(super) fn scope(&self) -> Option<String> {
        (!self.scopes.is_empty()).then(|| self.scopes.join(" "))
    }

    /// Needs an app that a person made, as opposed to registering itself.
    pub(super) fn app(&self) -> bool {
        matches!(self.client, ClientKind::App(_))
    }

    /// The app the operator set up for this service.
    fn server_client(&self) -> Option<connections::Credentials> {
        match self.client {
            ClientKind::App(name) => connections::credentials(name),
            ClientKind::Registered => None,
        }
    }

    pub(super) fn server_app(&self) -> bool {
        self.server_client().is_some()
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

    pub(super) fn offers(&self, tool: &str) -> Option<&'static Offered> {
        self.offered.iter().find(|offered| offered.tool == tool)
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
        if !arguments.keys().all(|key| {
            own.takes.contains(&key.as_str())
                || (self.only_reads(tool) && PAGING.contains(&key.as_str()))
        }) {
            return Err(NOT_LISTED.into());
        }
        if let Ok(Value::Object(adds)) = serde_json::from_str(own.adds) {
            for (key, value) in adds {
                arguments.entry(key).or_insert(value);
            }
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
                let server = self.server_client()?;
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

    /// What a member pastes to make their own app: Slack's manifest, or the
    /// redirect address for a service that takes none.
    pub(super) fn manifest(&self, redirect_uri: &str) -> Option<String> {
        if !self.app() {
            return None;
        }
        if self.key != "slack" {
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
            (Some("todoist"), "", "find-tasks", false),
            (Some("todoist"), "", "add-comments", true),
            (None, "https://ai.todoist.net/mcp", "add-tasks", true),
            (Some("github"), "", "github_comment", true),
            (Some("github"), "", "github_read_issue", false),
            (
                None,
                "https://api.githubcopilot.com/mcp/x/issues",
                "issue_write",
                true,
            ),
            (
                None,
                "https://api.individual.githubcopilot.com/mcp/",
                "issue_write",
                true,
            ),
            (
                None,
                "https://githubcopilot.com.example/mcp/",
                "issue_write",
                false,
            ),
            (
                None,
                "https://notgithubcopilot.com/mcp/",
                "issue_write",
                false,
            ),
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
    }

    #[test]
    fn a_github_tool_fixes_the_method_of_the_call() {
        let github = service("github").unwrap();
        let issue = json!({ "owner": "mona", "repo": "notes", "issue_number": 12 });
        let (remote, sent) = github.call("github_edit_issue", issue.clone()).unwrap();
        assert_eq!(remote, "issue_write");
        assert_eq!(sent["method"], "update");
        let mut other = issue.clone();
        other["method"] = json!("create");
        for (tool, arguments) in [
            ("github_edit_issue", other),
            ("issue_write", issue),
            ("merge_pull_request", json!({})),
        ] {
            assert_eq!(
                github.call(tool, arguments.clone()),
                Err(NOT_LISTED.into()),
                "{tool} {arguments}"
            );
        }
    }

    #[test]
    fn a_services_own_tools_hold_valid_json_and_its_switches_name_them() {
        for service in SERVICES.iter().filter(|s| !s.own.is_empty()) {
            for own in service.own {
                let schema: Value = serde_json::from_str(own.input_schema).unwrap();
                let mut properties: Vec<&str> = schema["properties"]
                    .as_object()
                    .unwrap()
                    .keys()
                    .map(String::as_str)
                    .collect();
                let mut takes = own.takes.to_vec();
                properties.sort_unstable();
                takes.sort_unstable();
                // The server writes a message's call itself, from the arguments.
                if service.sends.is_none_or(|sends| sends.tool != own.name) {
                    assert_eq!(properties, takes, "{}", own.name);
                }
                assert!(serde_json::from_str::<Value>(own.adds).is_ok_and(|v| v.is_object()));
            }
            for tool in service.reads.iter().flat_map(|r| r.tools) {
                assert!(service.own.iter().any(|own| own.name == *tool), "{tool}");
            }
        }
    }

    #[test]
    fn whats_new_reads_only_with_tools_that_need_no_answer() {
        for service in SERVICES {
            for news in service.news {
                assert!(service.only_reads(news.tool), "{}", news.tool);
            }
        }
        for own in SERVICES.iter().flat_map(|s| s.own) {
            for extra in PAGING {
                assert!(
                    !own.input_schema.contains(&format!("\"{extra}\"")),
                    "{}",
                    own.name
                );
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
