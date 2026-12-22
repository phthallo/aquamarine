//! How far a browser task is on each of its sites, for the member's app.
//! Only the names of actions are kept: never an address, a page's words, the
//! model's note or what was typed.
use std::collections::HashMap;

use serde::{Deserialize, Serialize};

/// `browser_tasks.state.progress`.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Progress {
    /// By site.
    seen: HashMap<String, Seen>,
    /// The site each open tab is on.
    tabs: HashMap<String, String>,
    /// The site worked on last, while a tab of it is open.
    pub at: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Seen {
    /// The last action, by its name in `actions.json`.
    action: String,
    ok: bool,
    /// More was done there than opening it.
    worked: bool,
}

impl Progress {
    pub(super) fn site_of(&self, tab: &str) -> Option<&str> {
        self.tabs.get(tab).map(String::as_str)
    }

    /// An action that was carried out on `site`, in `tab` when it has one.
    pub(super) fn did(&mut self, action: &str, site: &str, tab: Option<&str>) {
        if let Some(tab) = tab {
            self.tabs.insert(tab.into(), site.into());
        }
        self.at = Some(site.into());
        if action != "switch_tab" {
            self.saw(action, site, true);
        }
    }

    /// An action that failed. Only a page that did not open and a sign-in
    /// say something about the site; the model tries the others again.
    pub(super) fn failed(&mut self, action: &str, site: &str) {
        if matches!(action, "open" | "sign_in") {
            self.saw(action, site, false);
        }
    }

    fn saw(&mut self, action: &str, site: &str, ok: bool) {
        let seen = self.seen.entry(site.into()).or_default();
        seen.action = action.into();
        seen.ok = ok;
        seen.worked |= ok
            && matches!(
                action,
                "read" | "find" | "click" | "fill" | "choose" | "scroll" | "sign_in"
            );
    }

    /// Forgets the tabs that are no longer among `open`.
    pub(super) fn keep_tabs(&mut self, open: &[String]) {
        self.tabs.retain(|tab, _| open.contains(tab));
        let tabs = &self.tabs;
        self.at.take_if(|at| !tabs.values().any(|site| site == at));
    }

    /// Leaves what an ended task still shows.
    pub(super) fn close(&mut self) {
        self.tabs.clear();
        self.at = None;
    }

    pub(super) fn worked(&self, site: &str) -> bool {
        self.seen.get(site).is_some_and(|seen| seen.worked)
    }

    /// The last thing tried there was to open it, and it did not open.
    pub(super) fn unopened(&self, site: &str) -> bool {
        self.seen
            .get(site)
            .is_some_and(|seen| seen.action == "open" && !seen.ok)
    }

    /// The last action there, in words.
    pub(super) fn step(&self, site: &str) -> Option<&'static str> {
        let seen = self.seen.get(site)?;
        Some(match (seen.action.as_str(), seen.ok) {
            ("open", true) => "Opened the page",
            ("open", false) => "Could not open the page",
            ("read", _) => "Read the page",
            ("find", _) => "Searched the page",
            ("click", _) => "Used a button or link",
            ("fill", _) => "Filled in a field",
            ("choose", _) => "Chose an option",
            ("scroll", _) => "Scrolled the page",
            ("wait", _) => "Waited for the page",
            ("back", _) => "Went back a page",
            ("sign_in", true) => "Signed in",
            ("sign_in", false) => "Could not sign in",
            ("ask_member", _) => "Asked you a question",
            _ => return None,
        })
    }
}
