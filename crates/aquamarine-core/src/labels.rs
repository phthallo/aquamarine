//! What an agent run may still do after it has read something: the one rule
//! table for the server's loop, the runner and the device loop. A run
//! carries two labels, and each tool declares where its arguments go (its
//! sink). The member's two send settings, or a workflow's own, decide the
//! rest.

/// Where a tool call's arguments end up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sink {
    /// Nowhere: a read of the workspace.
    None,
    /// The workspace's own records.
    Workspace,
    /// Another host: a remote MCP server, a web search or a page fetch.
    Outbound,
    /// A public page.
    Publish,
}

/// What happens to a call.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Rule {
    Allow,
    /// It waits for the member as a proposal; a read that cannot wait is
    /// refused with the setting named.
    Ask,
    Block,
}

impl Rule {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "allow" => Some(Self::Allow),
            "ask" => Some(Self::Ask),
            "block" => Some(Self::Block),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Allow => "allow",
            Self::Ask => "ask",
            Self::Block => "block",
        }
    }

    pub fn word(self) -> &'static str {
        match self {
            Self::Allow => "Allow",
            Self::Ask => "Ask",
            Self::Block => "Block",
        }
    }
}

/// The member's two settings, or a workflow's override of them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SendRules {
    /// "Send or publish after reading outside text".
    pub after_outside: Rule,
    /// "Send or publish after reading encrypted notes".
    pub after_sealed: Rule,
}

impl Default for SendRules {
    fn default() -> Self {
        Self {
            after_outside: Rule::Ask,
            after_sealed: Rule::Block,
        }
    }
}

/// Which setting decided a call, for its receipt.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Setting {
    AfterOutside,
    /// As `AfterOutside`, for an address or a search after a connected
    /// service was read. Only a workflow's own setting can allow it.
    AfterService,
    AfterSealed,
    /// The workflow's own "save after read" permission, or its key copy's.
    SaveAfterRead,
    /// The key copy's "search after read" permission.
    SearchAfterRead,
}

impl Setting {
    pub fn name(self) -> &'static str {
        match self {
            Self::AfterOutside | Self::AfterService => "Send or publish after reading outside text",
            Self::AfterSealed => "Send or publish after reading encrypted notes",
            Self::SaveAfterRead => "Save after reading encrypted data",
            Self::SearchAfterRead => "Search after reading encrypted data",
        }
    }
}

/// What a run has read so far. Neither is ever cleared.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Labels {
    /// Decrypted text from an end-to-end encrypted collection.
    pub sealed_read: bool,
    /// Text from outside the workspace: a web page, a search, a remote MCP
    /// result, a clip or a Slack pull.
    pub untrusted_read: bool,
    /// Whether all of that text came from listed reads of connected
    /// services.
    pub only_services: bool,
    /// Whether any of it came from a service the member connected, listed or
    /// not.
    pub service_read: bool,
    /// The connection that all of that text came from, if it was one.
    pub only_from: Option<u128>,
}

/// The tool, as the table tells tools apart.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    WebSearch,
    WebFetch,
    /// An action in a tab of the member's own browser.
    Browser,
    /// Another service's tool.
    Remote,
    /// A tool of a listed service that only reads and that the member
    /// allowed, with the id of the connection.
    ServiceRead(u128),
    /// A tool of a listed service that the member always allows since they
    /// accepted that offer, with the id of the connection.
    Offered(u128),
    /// A tool of the workspace or one of its extensions.
    Own,
}

/// A run's standing apart from its labels.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Run {
    pub labels: Labels,
    pub rules: SendRules,
    /// Whether `rules.after_outside` is the workflow's own setting.
    pub own_after_outside: bool,
    /// Whether the person, or the workflow, wrote the address this call
    /// fetches or the words it searches for.
    pub written: bool,
    /// Limited to a token's or an extension's scopes: nothing goes out.
    pub limited: bool,
    /// A keyed run reads with a workflow's key copies: nothing but the
    /// model and, by its grant, the search gets its data.
    pub keyed: bool,
    pub save_after_read: bool,
    pub search_after_read: bool,
}

/// The rule for a call and the setting that chose it, if one did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Verdict {
    pub rule: Rule,
    pub setting: Option<Setting>,
}

impl Verdict {
    pub const ALLOW: Self = Self {
        rule: Rule::Allow,
        setting: None,
    };

    fn by(rule: Rule, setting: Setting) -> Self {
        Self {
            rule,
            setting: Some(setting),
        }
    }

    /// The stricter of two verdicts; the first when they are equal.
    fn stricter(self, other: Self) -> Self {
        if other.rule > self.rule { other } else { self }
    }
}

/// The table. Reads of the workspace always run. Saves to the workspace
/// wait after an encrypted read unless the run may save after reading. A
/// call that sends out is never made by a limited run, a keyed run sends
/// only its search and only by its grant, and otherwise each label applies
/// its setting, the stricter one winning. A page fetch, a search or a
/// browser action is not held back by having read the web, since
/// reading more of it is what such a run does; it still carries the
/// label onward, and a browser task's own permissions decide what it may
/// send. An address or a search can carry what a connected service answered
/// to another host, so after such a read a fetch or a search asks, unless
/// the person or the workflow wrote it, or the workflow's own setting allows
/// it. A listed read of a connected service doesn't ask either while all
/// the outside text came from such reads: the call goes to an account of the
/// member's own, and only reads there. Block still blocks it. A tool that the
/// member allowed by an offer asks after any outside text, also where the
/// setting allows it, unless all of that text came from its own connection.
pub fn decide(run: &Run, sink: Sink, kind: Kind) -> Verdict {
    let Labels {
        sealed_read,
        untrusted_read,
        only_services,
        service_read,
        only_from,
    } = run.labels;
    match sink {
        Sink::None => Verdict::ALLOW,
        Sink::Workspace if sealed_read && !run.save_after_read => {
            Verdict::by(Rule::Ask, Setting::SaveAfterRead)
        }
        Sink::Workspace => Verdict::ALLOW,
        Sink::Outbound if run.limited => Verdict {
            rule: Rule::Block,
            setting: None,
        },
        Sink::Outbound if run.keyed && kind != Kind::WebSearch => Verdict {
            rule: Rule::Block,
            setting: None,
        },
        Sink::Outbound | Sink::Publish => {
            let web = matches!(kind, Kind::WebSearch | Kind::WebFetch | Kind::Browser);
            let sealed = match (sealed_read, kind) {
                (false, _) => Verdict::ALLOW,
                (true, Kind::WebSearch) if run.search_after_read => Verdict::ALLOW,
                (true, Kind::WebSearch) if run.keyed => {
                    Verdict::by(Rule::Block, Setting::SearchAfterRead)
                }
                (true, _) => Verdict::by(run.rules.after_sealed, Setting::AfterSealed),
            };
            let reads_on = only_services
                && matches!(kind, Kind::ServiceRead(_))
                && run.rules.after_outside == Rule::Ask;
            let carries = service_read && web && kind != Kind::Browser && !run.written;
            let outside = if carries {
                let rule = match run.rules.after_outside {
                    Rule::Allow if !run.own_after_outside => Rule::Ask,
                    rule => rule,
                };
                Verdict::by(rule, Setting::AfterService)
            } else if let Kind::Offered(id) = kind {
                match run.rules.after_outside {
                    _ if !untrusted_read => Verdict::ALLOW,
                    Rule::Block => Verdict::by(Rule::Block, Setting::AfterOutside),
                    _ if only_from == Some(id) => Verdict::ALLOW,
                    _ => Verdict::by(Rule::Ask, Setting::AfterOutside),
                }
            } else if untrusted_read && !web && !reads_on {
                Verdict::by(run.rules.after_outside, Setting::AfterOutside)
            } else {
                Verdict::ALLOW
            };
            sealed.stricter(outside)
        }
    }
}

/// Where the member changes the send settings, as a reason names it.
pub const SETTINGS: &str = "Settings › Behaviour";

/// The words a receipt or a refusal gives for a verdict that held a call.
pub fn reason(verdict: Verdict) -> Option<String> {
    let why = why(verdict)?;
    match verdict.rule {
        Rule::Allow => None,
        Rule::Ask => Some(format!("Waits for you because {why}")),
        Rule::Block => Some(format!("Blocked because {why}")),
    }
}

/// The words a run gets for a read that Ask holds back. Nobody would get
/// the answer of a read accepted later, so it is refused.
pub fn read_refused(verdict: Verdict) -> Option<String> {
    if verdict.setting == Some(Setting::AfterService) {
        return Some(
            "Not done: this run read a connected service, so it opens only an address, and \
             searches only for words, that the person or the workflow's instructions gave."
                .to_string(),
        );
    }
    let why = why(verdict)?;
    Some(format!(
        "Not done: a read can't wait for the person's answer, and {why}"
    ))
}

fn why(verdict: Verdict) -> Option<String> {
    let setting = verdict.setting?;
    let read = match setting {
        Setting::AfterOutside => "this run read outside text",
        Setting::AfterService => "this run read a connected service",
        _ => "this run read encrypted data",
    };
    Some(format!(
        "{read} ({SETTINGS}: {}: {}).",
        setting.name(),
        verdict.rule.word()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(sealed_read: bool, untrusted_read: bool) -> Run {
        Run {
            labels: Labels {
                sealed_read,
                untrusted_read,
                ..Labels::default()
            },
            ..Run::default()
        }
    }

    #[test]
    fn reads_run_and_saves_wait_only_after_an_encrypted_read() {
        for (sealed, outside) in [(false, false), (true, false), (false, true), (true, true)] {
            assert_eq!(
                decide(&run(sealed, outside), Sink::None, Kind::Own).rule,
                Rule::Allow
            );
        }
        assert_eq!(
            decide(&run(false, true), Sink::Workspace, Kind::Own).rule,
            Rule::Allow
        );
        let held = decide(&run(true, false), Sink::Workspace, Kind::Own);
        assert_eq!(held, Verdict::by(Rule::Ask, Setting::SaveAfterRead));
        let granted = Run {
            save_after_read: true,
            ..run(true, false)
        };
        assert_eq!(
            decide(&granted, Sink::Workspace, Kind::Own).rule,
            Rule::Allow
        );
    }

    #[test]
    fn a_tool_allowed_by_an_offer_asks_after_text_from_anywhere_else() {
        for (outside, only_from, setting, rule) in [
            (false, None, Rule::Ask, Rule::Allow),
            (true, Some(7), Rule::Ask, Rule::Allow),
            (true, Some(8), Rule::Ask, Rule::Ask),
            (true, None, Rule::Ask, Rule::Ask),
            (true, None, Rule::Allow, Rule::Ask),
            (true, Some(7), Rule::Block, Rule::Block),
        ] {
            let mut run = run(false, outside);
            run.labels.only_from = only_from;
            run.rules.after_outside = setting;
            let decided = decide(&run, Sink::Outbound, Kind::Offered(7)).rule;
            assert_eq!(decided, rule, "{outside} {only_from:?} {setting:?}");
            run.labels.sealed_read = true;
            let sealed = decide(&run, Sink::Outbound, Kind::Offered(7)).rule;
            assert_eq!(sealed, Rule::Block);
        }
    }

    #[test]
    fn the_defaults_ask_after_outside_text_and_block_after_encrypted_notes() {
        let remote = |r: &Run| decide(r, Sink::Outbound, Kind::Remote);
        assert_eq!(remote(&run(false, false)).rule, Rule::Allow);
        assert_eq!(
            remote(&run(false, true)),
            Verdict::by(Rule::Ask, Setting::AfterOutside)
        );
        assert_eq!(
            remote(&run(true, false)),
            Verdict::by(Rule::Block, Setting::AfterSealed)
        );
        // Both read: the stricter setting decides and is the one named.
        assert_eq!(
            remote(&run(true, true)),
            Verdict::by(Rule::Block, Setting::AfterSealed)
        );
        let relaxed = Run {
            rules: SendRules {
                after_outside: Rule::Block,
                after_sealed: Rule::Ask,
            },
            ..run(true, true)
        };
        assert_eq!(
            remote(&relaxed),
            Verdict::by(Rule::Block, Setting::AfterOutside)
        );
        let allowed = Run {
            rules: SendRules {
                after_outside: Rule::Allow,
                after_sealed: Rule::Allow,
            },
            ..run(true, true)
        };
        assert_eq!(remote(&allowed).rule, Rule::Allow);
    }

    #[test]
    fn the_web_is_read_again_after_outside_text_but_not_after_encrypted_data() {
        for kind in [Kind::WebFetch, Kind::WebSearch, Kind::Browser] {
            assert_eq!(
                decide(&run(false, true), Sink::Outbound, kind).rule,
                Rule::Allow
            );
            assert_eq!(
                decide(&run(true, false), Sink::Outbound, kind).rule,
                Rule::Block
            );
        }
        let granted = Run {
            search_after_read: true,
            ..run(true, false)
        };
        assert_eq!(
            decide(&granted, Sink::Outbound, Kind::WebSearch).rule,
            Rule::Allow
        );
        assert_eq!(
            decide(&granted, Sink::Outbound, Kind::WebFetch).rule,
            Rule::Block
        );
    }

    #[test]
    fn limited_and_keyed_runs_never_send_out_beyond_a_granted_search() {
        let limited = Run {
            limited: true,
            ..run(false, false)
        };
        for kind in [Kind::WebFetch, Kind::WebSearch, Kind::Browser, Kind::Remote] {
            assert_eq!(decide(&limited, Sink::Outbound, kind).rule, Rule::Block);
        }
        let keyed = Run {
            keyed: true,
            ..run(false, false)
        };
        assert_eq!(
            decide(&keyed, Sink::Outbound, Kind::Remote).rule,
            Rule::Block
        );
        assert_eq!(
            decide(&keyed, Sink::Outbound, Kind::WebFetch).rule,
            Rule::Block
        );
        assert_eq!(
            decide(&keyed, Sink::Outbound, Kind::WebSearch).rule,
            Rule::Allow
        );
        // Once it has read, its search needs the grant whatever the setting.
        let read = Run {
            labels: Labels {
                sealed_read: true,
                ..Labels::default()
            },
            rules: SendRules {
                after_outside: Rule::Allow,
                after_sealed: Rule::Allow,
            },
            ..keyed
        };
        assert_eq!(
            decide(&read, Sink::Outbound, Kind::WebSearch),
            Verdict::by(Rule::Block, Setting::SearchAfterRead)
        );
    }

    /// A run whose outside text all came from connected services.
    fn read_services() -> Run {
        let mut run = run(false, true);
        run.labels.only_services = true;
        run.labels.service_read = true;
        run
    }

    #[test]
    fn a_web_address_or_search_the_person_did_not_write_asks_after_a_service_read() {
        let allow = SendRules {
            after_outside: Rule::Allow,
            ..SendRules::default()
        };
        let block = SendRules {
            after_outside: Rule::Block,
            ..SendRules::default()
        };
        // Another MCP server's answer counts too, whatever else was read.
        let mut mixed = read_services();
        mixed.labels.only_services = false;
        for (read, want) in [
            (read_services(), Rule::Ask),
            (mixed, Rule::Ask),
            (
                Run {
                    written: true,
                    ..read_services()
                },
                Rule::Allow,
            ),
            // The member's own "Allow" covers other sends, not this one.
            (
                Run {
                    rules: allow,
                    ..read_services()
                },
                Rule::Ask,
            ),
            (
                Run {
                    rules: allow,
                    own_after_outside: true,
                    ..read_services()
                },
                Rule::Allow,
            ),
            (
                Run {
                    rules: block,
                    ..read_services()
                },
                Rule::Block,
            ),
        ] {
            for kind in [Kind::WebFetch, Kind::WebSearch] {
                assert_eq!(decide(&read, Sink::Outbound, kind).rule, want, "{read:?}");
            }
            assert_eq!(
                decide(&read, Sink::Outbound, Kind::Browser).rule,
                Rule::Allow
            );
        }
    }

    #[test]
    fn a_service_is_read_only_while_all_outside_text_came_from_services() {
        let asks = Verdict::by(Rule::Ask, Setting::AfterOutside);
        for (read, kind, want) in [
            (read_services(), Kind::ServiceRead(7), Verdict::ALLOW),
            // A write of a service, and a server that isn't listed.
            (read_services(), Kind::Remote, asks),
            // Some of the text came from the web, a clip or another server.
            (run(false, true), Kind::ServiceRead(7), asks),
            (run(false, false), Kind::ServiceRead(7), Verdict::ALLOW),
        ] {
            assert_eq!(decide(&read, Sink::Outbound, kind), want, "{kind:?}");
        }
        assert_eq!(decide(&read_services(), Sink::Publish, Kind::Own), asks);
    }

    #[test]
    fn a_read_after_other_services_keeps_every_block() {
        let next = |run: Run| decide(&run, Sink::Outbound, Kind::ServiceRead(7));
        let with = |after_outside, after_sealed| SendRules {
            after_outside,
            after_sealed,
        };
        assert_eq!(
            next(Run {
                rules: with(Rule::Block, Rule::Allow),
                ..read_services()
            }),
            Verdict::by(Rule::Block, Setting::AfterOutside)
        );
        let mut sealed = read_services();
        sealed.labels.sealed_read = true;
        assert_eq!(next(sealed), Verdict::by(Rule::Block, Setting::AfterSealed));
        assert_eq!(
            next(Run {
                rules: with(Rule::Ask, Rule::Ask),
                // The search grant is for the search alone.
                search_after_read: true,
                ..sealed
            }),
            Verdict::by(Rule::Ask, Setting::AfterSealed)
        );
        let blocked = Verdict {
            rule: Rule::Block,
            setting: None,
        };
        assert_eq!(
            next(Run {
                limited: true,
                ..read_services()
            }),
            blocked
        );
        assert_eq!(
            next(Run {
                keyed: true,
                ..read_services()
            }),
            blocked
        );
    }

    #[test]
    fn publishing_follows_the_send_settings() {
        assert_eq!(
            decide(&run(true, false), Sink::Publish, Kind::Own).rule,
            Rule::Block
        );
        assert_eq!(
            decide(&run(false, true), Sink::Publish, Kind::Own).rule,
            Rule::Ask
        );
        assert_eq!(
            decide(&run(false, false), Sink::Publish, Kind::Own).rule,
            Rule::Allow
        );
    }
}
