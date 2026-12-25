//! The app's own kinds of record: one row each in [`KINDS`], which says how
//! a record is read, named and linked.

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Kind {
    Note,
    Task,
    Event,
    Project,
    Routine,
}

impl Kind {
    /// In the order an answer lists them.
    pub(super) fn all() -> impl Iterator<Item = Self> {
        KINDS.iter().map(|spec| spec.kind)
    }

    pub(super) fn of(name: &str) -> Option<Self> {
        Self::all().find(|kind| kind.name() == name)
    }

    /// The kind kept in `collection`, if that can be end-to-end encrypted.
    pub(super) fn sealed_in(collection: &str) -> Option<Self> {
        Self::all().find(|kind| kind.collection() == Some(collection))
    }

    pub(super) fn spec(self) -> &'static Spec {
        &KINDS[self as usize]
    }

    pub(super) fn name(self) -> &'static str {
        self.spec().name
    }

    /// The collection whose encryption covers it, named like its table.
    pub(super) fn collection(self) -> Option<&'static str> {
        self.spec().seals.then_some(self.spec().table)
    }
}

/// Where one of the app's own records keeps a reference.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Field {
    Text,
    Note,
    Project,
    Step,
}

impl Field {
    pub(super) fn how(self) -> &'static str {
        match self {
            Self::Text => "it links to this",
            Self::Note => "its note",
            Self::Project => "its project",
            Self::Step => "the note of one of its steps",
        }
    }
}

/// What decides whether a record is still to come.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Timing {
    /// Nothing: it has only the time it last changed.
    Changed,
    /// Its day and status: `status`, `recurrence` and `dated`.
    Task,
    /// Its times and rule: `ends`, `recurrence`, `excluded_dates` and
    /// `timezone`.
    Event,
}

/// References kept as text, to a record of any kind.
pub(super) struct Refs {
    /// Those a row holds, as `varchar[]`.
    pub(super) held: &'static str,
    /// The ids of the rows of account `$1` that hold `$2`.
    pub(super) holders: &'static str,
}

/// A link kept as the id of a record of the kind `to`.
pub(super) struct Pointer {
    pub(super) to: Kind,
    pub(super) field: Field,
    /// The ids a row holds, as `uuid[]`.
    pub(super) held: &'static str,
    /// The ids of the rows of account `$1` that hold `$2`.
    pub(super) holders: &'static str,
    /// How a row is connected to the record it points to.
    pub(super) how: &'static str,
    /// The screens list such rows apart from the other links.
    pub(super) apart: bool,
}

pub(super) struct Spec {
    kind: Kind,
    name: &'static str,
    pub(super) scope: &'static str,
    pub(super) table: &'static str,
    /// Whether its text can be end-to-end encrypted, in `ciphertext`.
    seals: bool,
    title: &'static str,
    /// Whether `aliases` holds other names for it.
    aliases: bool,
    pub(super) timing: Timing,
    /// What each row is called, ordered and dated by.
    pub(super) columns: &'static str,
    /// The rows a list may name.
    pub(super) shown: &'static str,
    /// Whether `body` holds text to quote a link from.
    pub(super) quoted: bool,
    pub(super) refs: Option<Refs>,
    pub(super) pointers: &'static [Pointer],
}

impl Spec {
    /// The rows named `$2`, with `$3` in their name, or called so.
    pub(super) fn called(&self) -> String {
        self.or_alias(format!("{} ILIKE $3", self.title))
    }

    pub(super) fn exactly(&self) -> String {
        self.or_alias(format!("lower({}) = lower($2)", self.title))
    }

    fn or_alias(&self, matches: String) -> String {
        if !self.aliases {
            return matches;
        }
        format!(
            "({matches} OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE lower(a) = lower($2)))"
        )
    }

    /// The title of a row, empty when it is end-to-end encrypted.
    pub(super) fn plain_title(&self) -> String {
        if self.seals {
            format!(
                "CASE WHEN ciphertext IS NULL THEN {} ELSE '' END",
                self.title
            )
        } else {
            self.title.to_string()
        }
    }
}

pub(super) const LINKS: &str = "links to it";

static KINDS: [Spec; 5] = [
    Spec {
        kind: Kind::Note,
        name: "note",
        scope: "read:notes",
        table: "pages",
        seals: true,
        title: "title",
        aliases: true,
        timing: Timing::Changed,
        columns: "id, title, coalesce(edited_at, updated_at) AS at, note_date AS day, \
                  ciphertext IS NOT NULL AS sealed, kind = 'canvas' AS canvas, body, \
                  false AS untrusted",
        shown: "archived_at IS NULL AND ciphertext IS NULL AND kind IN ('page', 'canvas')",
        quoted: true,
        refs: Some(Refs {
            held: "record_refs",
            holders: "SELECT id FROM pages WHERE account_id = $1 \
                      AND record_refs @> ARRAY[$2]::varchar[]",
        }),
        pointers: &[Pointer {
            to: Kind::Note,
            field: Field::Text,
            held: "ARRAY(SELECT target_page_id FROM page_links WHERE source_page_id = pages.id)",
            holders: "SELECT p.id FROM page_links l JOIN pages p ON p.id = l.source_page_id \
                      WHERE p.account_id = $1 AND l.target_page_id = $2",
            how: LINKS,
            apart: false,
        }],
    },
    Spec {
        kind: Kind::Task,
        name: "task",
        scope: "read:tasks",
        table: "tasks",
        seals: false,
        title: "title",
        aliases: false,
        timing: Timing::Task,
        columns: "id, title, coalesce(scheduled_at, due_on::timestamp, updated_at) AS at, \
                  CASE WHEN scheduled_at IS NULL THEN due_on::text END AS day, \
                  false AS sealed, false AS canvas, '' AS body, false AS untrusted, \
                  status, recurrence, scheduled_at IS NOT NULL OR due_on IS NOT NULL AS dated",
        shown: "true",
        quoted: false,
        refs: Some(Refs {
            held: "record_refs",
            holders: "SELECT id FROM tasks WHERE account_id = $1 AND $2 = ANY(record_refs)",
        }),
        pointers: &[
            Pointer {
                to: Kind::Note,
                field: Field::Note,
                held: "array_remove(ARRAY[page_id], NULL)",
                holders: "SELECT id FROM tasks WHERE account_id = $1 AND page_id = $2",
                how: "has it as its note",
                apart: true,
            },
            Pointer {
                to: Kind::Project,
                field: Field::Project,
                held: "array_remove(ARRAY[project_id], NULL)",
                holders: "SELECT id FROM tasks WHERE account_id = $1 AND project_id = $2",
                how: "is in it",
                apart: true,
            },
        ],
    },
    Spec {
        kind: Kind::Event,
        name: "event",
        scope: "read:calendar",
        table: "calendar_events",
        seals: true,
        title: "title",
        aliases: false,
        timing: Timing::Event,
        columns: "id, title, starts_at AS at, NULL AS day, ciphertext IS NOT NULL AS sealed, \
                  false AS canvas, '' AS body, source <> 'aquamarine' AS untrusted, \
                  coalesce(ends_at, starts_at) AS ends, recurrence, excluded_dates, timezone",
        shown: "ciphertext IS NULL",
        quoted: false,
        refs: Some(Refs {
            held: "string_to_array(record_refs, ',')::varchar[]",
            holders: "SELECT id FROM calendar_events WHERE account_id = $1 \
                      AND $2 = ANY(string_to_array(record_refs, ','))",
        }),
        pointers: &[],
    },
    Spec {
        kind: Kind::Project,
        name: "project",
        scope: "read:projects",
        table: "projects",
        seals: false,
        title: "name",
        aliases: false,
        timing: Timing::Changed,
        columns: "id, name AS title, updated_at AS at, NULL AS day, false AS sealed, \
                  false AS canvas, '' AS body, false AS untrusted",
        shown: "archived_at IS NULL",
        quoted: false,
        refs: None,
        pointers: &[Pointer {
            to: Kind::Note,
            field: Field::Note,
            held: "array_remove(ARRAY[page_id], NULL)",
            holders: "SELECT id FROM projects WHERE account_id = $1 AND page_id = $2",
            how: "has it as its note",
            apart: false,
        }],
    },
    Spec {
        kind: Kind::Routine,
        name: "routine",
        scope: "read:routines",
        table: "routines",
        seals: false,
        title: "name",
        aliases: false,
        timing: Timing::Changed,
        columns: "id, name AS title, updated_at AS at, NULL AS day, false AS sealed, \
                  false AS canvas, '' AS body, false AS untrusted",
        shown: "archived_at IS NULL",
        quoted: false,
        refs: None,
        pointers: &[Pointer {
            to: Kind::Note,
            field: Field::Step,
            held: "ARRAY(SELECT page_id FROM routine_steps \
                   WHERE routine_id = routines.id AND page_id IS NOT NULL)",
            holders: "SELECT DISTINCT routine_id FROM routine_steps \
                      WHERE account_id = $1 AND page_id = $2",
            how: "a step has it as its note",
            apart: false,
        }],
    },
];

// `Kind::spec` finds a row by its place.
const _: () = {
    let mut at = 0;
    while at < KINDS.len() {
        assert!(KINDS[at].kind as usize == at);
        at += 1;
    }
};
