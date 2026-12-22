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
    /// "After reading outside text, sending out".
    pub after_outside: Rule,
    /// "After reading encrypted notes, sending out".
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
    AfterSealed,
    /// The workflow's own "save after read" permission, or its key copy's.
    SaveAfterRead,
    /// The key copy's "search after read" permission.
    SearchAfterRead,
}

impl Setting {
    pub fn name(self) -> &'static str {
        match self {
            Self::AfterOutside => "After reading outside text, sending out",
            Self::AfterSealed => "After reading encrypted notes, sending out",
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
    /// The connected service that all of the outside text came from; `None`
    /// when any of it came from elsewhere.
    pub only_service: Option<u128>,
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
    /// A tool of the workspace or one of its extensions.
    Own,
}

/// A run's standing apart from its labels.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Run {
    pub labels: Labels,
    pub rules: SendRules,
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
/// browser action is not held back by having read outside text, since
/// reading more of the web is what such a run does; it still carries the
/// label onward, and a browser task's own permissions decide what it may
/// send. Reading more of
/// the one connected service the outside text came from doesn't ask either:
/// the call goes to that service alone. Block still blocks it.
pub fn decide(run: &Run, sink: Sink, kind: Kind) -> Verdict {
    let Labels {
        sealed_read,
        untrusted_read,
        only_service,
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
            let same_service = matches!(kind, Kind::ServiceRead(id) if only_service == Some(id))
                && run.rules.after_outside == Rule::Ask;
            let outside = if untrusted_read && !web && !same_service {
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
    let why = why(verdict)?;
    Some(format!(
        "Not done: a read can't wait for the person's answer, and {why}"
    ))
}

fn why(verdict: Verdict) -> Option<String> {
    let setting = verdict.setting?;
    let read = match setting {
        Setting::AfterOutside => "this run read outside text",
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
                only_service: None,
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

    /// A run whose outside text all came from the service `7`.
    fn read_service_7() -> Run {
        let mut run = run(false, true);
        run.labels.only_service = Some(7);
        run
    }

    #[test]
    fn a_read_goes_on_only_in_the_one_service_the_outside_text_came_from() {
        let asks = Verdict::by(Rule::Ask, Setting::AfterOutside);
        for (read, kind, want) in [
            (read_service_7(), Kind::ServiceRead(7), Verdict::ALLOW),
            (read_service_7(), Kind::ServiceRead(8), asks),
            // A write of the same service, and a server that isn't listed.
            (read_service_7(), Kind::Remote, asks),
            // The text came from the web, a clip or several services.
            (run(false, true), Kind::ServiceRead(7), asks),
            (run(false, false), Kind::ServiceRead(7), Verdict::ALLOW),
        ] {
            assert_eq!(decide(&read, Sink::Outbound, kind), want, "{kind:?}");
        }
        assert_eq!(decide(&read_service_7(), Sink::Publish, Kind::Own), asks);
    }

    #[test]
    fn a_read_of_the_same_service_keeps_every_block() {
        let same = |run: Run| decide(&run, Sink::Outbound, Kind::ServiceRead(7));
        let with = |after_outside, after_sealed| SendRules {
            after_outside,
            after_sealed,
        };
        assert_eq!(
            same(Run {
                rules: with(Rule::Block, Rule::Allow),
                ..read_service_7()
            }),
            Verdict::by(Rule::Block, Setting::AfterOutside)
        );
        let mut sealed = read_service_7();
        sealed.labels.sealed_read = true;
        assert_eq!(same(sealed), Verdict::by(Rule::Block, Setting::AfterSealed));
        assert_eq!(
            same(Run {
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
            same(Run {
                limited: true,
                ..read_service_7()
            }),
            blocked
        );
        assert_eq!(
            same(Run {
                keyed: true,
                ..read_service_7()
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

    #[test]
    fn a_held_call_names_the_setting_that_held_it() {
        let asked = decide(&run(false, true), Sink::Outbound, Kind::Remote);
        assert_eq!(
            reason(asked).as_deref(),
            Some(
                "Waits for you because this run read outside text (Settings › Behaviour: After reading outside text, sending out: Ask)."
            )
        );
        assert_eq!(reason(Verdict::ALLOW), None);
        assert_eq!(Rule::parse("ask"), Some(Rule::Ask));
        assert_eq!(Rule::parse("maybe"), None);
    }
}
