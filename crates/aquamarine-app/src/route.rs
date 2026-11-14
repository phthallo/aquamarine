//! Routes: the paths of `clients/app/src/screens/routes.ts` and
//! docs/behaviour/foundations/navigation.md, parsed into what the shell
//! shows.

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Route {
    Today,
    /// `tasks` or `tasks/<view>`. `inbox` is the merged `inbox` route: the
    /// list view filtered to the inbox.
    Tasks {
        view: Option<String>,
        inbox: bool,
    },
    Calendar,
    Projects,
    /// `project/<id>`: one project's tasks.
    Project(String),
    /// `routines`, or `routines/<id>` to run one.
    Routines(Option<String>),
    Pages,
    /// `page/<id>`, or `page/new`.
    Page(String),
    Focus(Option<String>),
    Search(Option<String>),
    Tag(String),
    Settings(Option<String>),
    /// `ext/<extension>/<view>...`: the path after `ext/`.
    Extension(String),
}

/// The sidebar's entries, in order; Primary+1 to Primary+5 go to them.
pub const NAV: [(Route, &str); 5] = [
    (Route::Today, "Today"),
    (
        Route::Tasks {
            view: None,
            inbox: false,
        },
        "Tasks",
    ),
    (Route::Calendar, "Calendar"),
    (Route::Routines(None), "Routines"),
    (Route::Pages, "Pages"),
];

impl Route {
    /// Merged routes open the screen that replaced them, and paths no
    /// screen knows open Today.
    pub fn parse(path: &str) -> Route {
        let path = path.trim_matches('/');
        let (head, rest) = match path.split_once('/') {
            Some((head, rest)) => (head, Some(rest)),
            None => (path, None),
        };
        let rest = rest.filter(|r| !r.is_empty());
        let id = rest.map(|r| r.split('/').next().unwrap_or(r));
        let decoded = || id.map(decode);
        match head {
            "today" | "report" | "notifications" => Route::Today,
            "tasks" => Route::Tasks {
                view: id.map(str::to_string),
                inbox: false,
            },
            "projects" => Route::Projects,
            "project" => match id {
                Some(id) => Route::Project(id.to_string()),
                None => Route::Projects,
            },
            "inbox" => Route::Tasks {
                view: Some("list".into()),
                inbox: true,
            },
            "calendar" => Route::Calendar,
            "routines" => Route::Routines(id.map(str::to_string)),
            "pages" => Route::Pages,
            "page" => match id {
                Some(id) => Route::Page(id.to_string()),
                None => Route::Pages,
            },
            "focus" => Route::Focus(id.map(str::to_string)),
            "search" => Route::Search(decoded()),
            "tag" => match decoded() {
                Some(name) => Route::Tag(name),
                None => Route::Today,
            },
            "settings" => Route::Settings(rest.map(str::to_string)),
            "ext" => match rest {
                Some(rest) => Route::Extension(rest.to_string()),
                None => Route::Today,
            },
            _ => Route::Today,
        }
    }

    pub fn path(&self) -> String {
        let with = |head: &str, id: &Option<String>| match id {
            Some(id) => format!("{head}/{id}"),
            None => head.to_string(),
        };
        match self {
            Route::Today => "today".into(),
            Route::Tasks { view, .. } => with("tasks", view),
            Route::Calendar => "calendar".into(),
            Route::Projects => "projects".into(),
            Route::Project(id) => format!("project/{id}"),
            Route::Routines(id) => with("routines", id),
            Route::Pages => "pages".into(),
            Route::Page(id) => format!("page/{id}"),
            Route::Focus(id) => with("focus", id),
            Route::Search(q) => with("search", &q.as_deref().map(encode)),
            Route::Tag(name) => format!("tag/{}", encode(name)),
            Route::Settings(tab) => with("settings", tab),
            Route::Extension(rest) => format!("ext/{rest}"),
        }
    }

    /// The name of the screen that shows this route: its module in
    /// src/screens and its file in ui/screens.
    pub fn screen(&self) -> &'static str {
        match self {
            Route::Today => "today",
            Route::Tasks { .. } => "tasks",
            Route::Calendar => "calendar",
            Route::Projects | Route::Project(_) => "projects",
            Route::Routines(_) => "routines",
            Route::Pages => "pages",
            Route::Page(_) => "page",
            Route::Focus(_) => "focus",
            Route::Search(_) => "search",
            Route::Tag(_) => "tag",
            Route::Settings(_) => "settings",
            Route::Extension(_) => "ext",
        }
    }

    /// The sidebar entry shown as current.
    pub fn nav(&self) -> Option<&'static str> {
        match self {
            Route::Today => Some("today"),
            Route::Tasks { .. } | Route::Projects | Route::Project(_) => Some("tasks"),
            Route::Calendar => Some("calendar"),
            Route::Routines(_) => Some("routines"),
            Route::Pages | Route::Page(_) => Some("pages"),
            _ => None,
        }
    }

    /// The name in the narrow top bar. Records' own names (a note's title,
    /// a routine's name) come from the screen once screens are built.
    pub fn title(&self) -> String {
        match self {
            Route::Today => "Today".into(),
            Route::Tasks { inbox: true, .. } => "Inbox".into(),
            Route::Tasks { .. } => "Tasks".into(),
            Route::Calendar => "Calendar".into(),
            Route::Projects => "Projects".into(),
            Route::Project(_) => "Project".into(),
            Route::Routines(None) => "Routines".into(),
            Route::Routines(Some(_)) => "Routine".into(),
            Route::Pages => "Pages".into(),
            Route::Page(id) if id == "new" => "New note".into(),
            Route::Page(_) => "Note".into(),
            Route::Focus(_) => "Focus".into(),
            Route::Search(_) => "Search".into(),
            Route::Tag(name) => format!("#{name}"),
            Route::Settings(_) => "Settings".into(),
            Route::Extension(_) => "Extension".into(),
        }
    }
}

/// Splits the web app's address `/<account>/app/<route>` into
/// `/<account>/app` and the route's path, which may be empty. `None` for
/// an address outside the app.
pub fn split_app_path(pathname: &str) -> Option<(&str, &str)> {
    let (account, rest) = pathname.strip_prefix('/')?.split_once('/')?;
    let route = rest.strip_prefix("app")?;
    if account.is_empty() || !(route.is_empty() || route.starts_with('/')) {
        return None;
    }
    let base = pathname.len() - route.len();
    Some((&pathname[..base], route.trim_start_matches('/')))
}

fn decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && let Some(byte) = text
                .get(i + 1..i + 3)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(byte);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `encodeURIComponent`.
fn encode(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_web_address_splits_into_the_app_and_the_route() {
        let cases = [
            ("/acc1/app", Some(("/acc1/app", ""))),
            ("/acc1/app/", Some(("/acc1/app", ""))),
            ("/acc1/app/page/p1", Some(("/acc1/app", "page/p1"))),
            ("/acc1/apple", None),
            ("//app/today", None),
            ("/acc1/start", None),
            ("/", None),
        ];
        for (pathname, expected) in cases {
            assert_eq!(split_app_path(pathname), expected, "{pathname}");
        }
    }

    #[test]
    fn a_route_written_to_the_address_reads_back_the_same() {
        let routes = [
            Route::Page("p1".into()),
            Route::Tag("work / home".into()),
            Route::Search(Some("50% done?".into())),
            Route::Settings(Some("workspace".into())),
        ];
        for route in routes {
            let pathname = format!("/acc1/app/{}", route.path());
            let (_, path) = split_app_path(&pathname).expect("an app address");
            assert_eq!(Route::parse(path), route, "{pathname}");
        }
    }
}
