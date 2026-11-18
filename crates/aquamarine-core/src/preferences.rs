//! Every workspace preference with the control that edits it
//! (docs/behaviour/settings/preferences.md), as `preference_fields.js`
//! lists them for the Tauri client and the extension. The choices are the
//! ones `app/models/account/preferences.rb` accepts.

/// One preference. `kind` is the control: "segment", "select", "accent"
/// (colour swatches), "timezone" (a select filled by [`timezone_options`]),
/// "time", "number", "check", "checks" (a box per option), "text" or "css".
/// `options` are (value, label) pairs; for "accent" (name, "#rrggbb").
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Field {
    pub key: &'static str,
    pub label: &'static str,
    pub kind: &'static str,
    pub hint: Option<&'static str>,
    pub options: &'static [(&'static str, &'static str)],
    pub min: Option<i64>,
    pub max: Option<i64>,
    pub unit: Option<&'static str>,
}

/// The fields shown together on one settings tab.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Group {
    pub name: &'static str,
    pub fields: &'static [Field],
}

const FIELD: Field = Field {
    key: "",
    label: "",
    kind: "check",
    hint: None,
    options: &[],
    min: None,
    max: None,
    unit: None,
};

const fn pick(
    key: &'static str,
    label: &'static str,
    kind: &'static str,
    options: &'static [(&'static str, &'static str)],
) -> Field {
    Field {
        key,
        label,
        kind,
        options,
        ..FIELD
    }
}

const fn number(
    key: &'static str,
    label: &'static str,
    min: i64,
    max: i64,
    unit: &'static str,
) -> Field {
    Field {
        key,
        label,
        kind: "number",
        min: Some(min),
        max: Some(max),
        unit: Some(unit),
        ..FIELD
    }
}

const fn check(key: &'static str, label: &'static str) -> Field {
    Field {
        key,
        label,
        ..FIELD
    }
}

const fn hinted(field: Field, hint: &'static str) -> Field {
    Field {
        hint: Some(hint),
        ..field
    }
}

pub const ACCENTS: &[(&str, &str)] = &[
    ("blue", "#2f6fed"),
    ("teal", "#0f8f8a"),
    ("green", "#2e9d4f"),
    ("amber", "#d08a00"),
    ("rose", "#d8456e"),
    ("violet", "#7a4de8"),
    ("gray", "#6b7280"),
];

const WEEKDAYS: &[(&str, &str)] = &[
    ("monday", "Mon"),
    ("tuesday", "Tue"),
    ("wednesday", "Wed"),
    ("thursday", "Thu"),
    ("friday", "Fri"),
    ("saturday", "Sat"),
    ("sunday", "Sun"),
];

pub const GROUPS: &[Group] = &[
    Group {
        name: "Appearance",
        fields: &[
            pick(
                "theme",
                "Theme",
                "segment",
                &[("system", "System"), ("light", "Light"), ("dark", "Dark")],
            ),
            pick("accent", "Accent", "accent", ACCENTS),
            pick(
                "font",
                "Font",
                "segment",
                &[("sans", "Sans"), ("serif", "Serif"), ("mono", "Mono")],
            ),
            pick(
                "density",
                "Density",
                "segment",
                &[("comfortable", "Comfortable"), ("compact", "Compact")],
            ),
            hinted(
                pick(
                    "panels",
                    "Panels",
                    "segment",
                    &[("flush", "Flush"), ("rounded", "Rounded")],
                ),
                "Rounded draws the sidebar and each pane as a separate panel with rounded corners.",
            ),
            pick(
                "widget_placement",
                "Widgets",
                "segment",
                &[
                    ("panes", "Separate panes"),
                    ("inside", "Inside the main panel"),
                ],
            ),
            pick(
                "start_page",
                "Start page",
                "select",
                &[
                    ("today", "Today"),
                    ("tasks", "Tasks"),
                    ("calendar", "Calendar"),
                    ("pages", "Pages"),
                    ("routines", "Routines"),
                ],
            ),
            pick(
                "task_view",
                "Task view",
                "select",
                &[
                    ("list", "List"),
                    ("kanban", "Kanban"),
                    ("grid", "Grid"),
                    ("planner", "Planner"),
                    ("skyline", "Skyline"),
                    ("stream", "Stream"),
                    ("workload", "Workload"),
                    ("matrix", "Matrix"),
                    ("calendar", "Calendar"),
                ],
            ),
            hinted(
                pick("custom_css", "Custom CSS", "css", &[]),
                "Tokens: --bg, --surface, --ink, --accent, --radius, --font.",
            ),
            hinted(
                check(
                    "custom_css_in_extensions",
                    "Apply custom CSS to extension views and widgets",
                ),
                "Extension tabs and widgets always follow the theme. Turn on to restyle them with your CSS too.",
            ),
        ],
    },
    Group {
        name: "Preferences",
        fields: &[
            hinted(
                check("double_click_new_tab", "Double-click opens in a new tab"),
                "A single click waits a moment to tell the two apart. Turn off to open on the first click.",
            ),
            hinted(
                number("double_click_ms", "Double-click speed", 150, 800, "ms"),
                "How long a single click waits for a second one.",
            ),
        ],
    },
    Group {
        name: "Workday",
        fields: &[
            pick("work_start", "Start", "time", &[]),
            pick("work_end", "End", "time", &[]),
            pick("work_days", "Days", "checks", WEEKDAYS),
            pick("timezone", "Timezone", "timezone", &[]),
            pick(
                "time_format",
                "Clock",
                "segment",
                &[("24h", "24-hour"), ("12h", "12-hour")],
            ),
            pick(
                "date_format",
                "Dates",
                "select",
                &[
                    ("day_month", "4 Nov 2026"),
                    ("month_day", "Nov 4 2026"),
                    ("dmy", "04/11/2026"),
                    ("mdy", "11/04/2026"),
                    ("iso", "2026-11-04"),
                ],
            ),
            pick(
                "week_start",
                "Week starts",
                "segment",
                &[("monday", "Monday"), ("sunday", "Sunday")],
            ),
            number("focus_minutes", "Focus length", 5, 240, "min"),
            number("break_minutes", "Break length", 0, 60, "min"),
            number("default_task_minutes", "Default task length", 5, 240, "min"),
            check(
                "inbox_zero_required",
                "Show the inbox count on Today until it is empty",
            ),
        ],
    },
    Group {
        name: "Notifications",
        fields: &[
            check(
                "daily_report_email",
                "Email tomorrow's plan at the end of the workday",
            ),
            check("weekly_report_email", "Email the weekly report on Sunday"),
            check(
                "routine_reminders",
                "Remind me when a routine has to start to finish on time",
            ),
            check("routine_halfway_cue", "Halfway cue during routine steps"),
            number(
                "sync_interval_minutes",
                "Sync integrations every",
                5,
                120,
                "min",
            ),
        ],
    },
    Group {
        name: "Ask",
        fields: &[
            hinted(
                check(
                    "ai_enabled",
                    "Answer questions about this workspace with Claude",
                ),
                "Needs an API key, below.",
            ),
            pick("ai_model", "Model", "text", &[]),
        ],
    },
];

/// The fields of the group `name`, or none.
pub fn group(name: &str) -> &'static [Field] {
    GROUPS
        .iter()
        .find(|g| g.name == name)
        .map_or(&[], |g| g.fields)
}

/// The IANA names the server accepts besides "UTC": the values of
/// ActiveSupport's `TimeZone::MAPPING`.
pub const TIMEZONES: &[&str] = &[
    "Africa/Algiers",
    "Africa/Cairo",
    "Africa/Casablanca",
    "Africa/Harare",
    "Africa/Johannesburg",
    "Africa/Monrovia",
    "Africa/Nairobi",
    "America/Argentina/Buenos_Aires",
    "America/Asuncion",
    "America/Bogota",
    "America/Caracas",
    "America/Chicago",
    "America/Chihuahua",
    "America/Denver",
    "America/Guatemala",
    "America/Guyana",
    "America/Halifax",
    "America/Indiana/Indianapolis",
    "America/Juneau",
    "America/La_Paz",
    "America/Lima",
    "America/Los_Angeles",
    "America/Mazatlan",
    "America/Mexico_City",
    "America/Monterrey",
    "America/Montevideo",
    "America/New_York",
    "America/Nuuk",
    "America/Phoenix",
    "America/Puerto_Rico",
    "America/Regina",
    "America/Santiago",
    "America/Sao_Paulo",
    "America/St_Johns",
    "America/Tijuana",
    "Asia/Almaty",
    "Asia/Baghdad",
    "Asia/Baku",
    "Asia/Bangkok",
    "Asia/Chongqing",
    "Asia/Colombo",
    "Asia/Dhaka",
    "Asia/Hong_Kong",
    "Asia/Irkutsk",
    "Asia/Jakarta",
    "Asia/Jerusalem",
    "Asia/Kabul",
    "Asia/Kamchatka",
    "Asia/Karachi",
    "Asia/Kathmandu",
    "Asia/Kolkata",
    "Asia/Krasnoyarsk",
    "Asia/Kuala_Lumpur",
    "Asia/Kuwait",
    "Asia/Magadan",
    "Asia/Muscat",
    "Asia/Novosibirsk",
    "Asia/Riyadh",
    "Asia/Seoul",
    "Asia/Shanghai",
    "Asia/Singapore",
    "Asia/Srednekolymsk",
    "Asia/Taipei",
    "Asia/Tashkent",
    "Asia/Tbilisi",
    "Asia/Tehran",
    "Asia/Tokyo",
    "Asia/Ulaanbaatar",
    "Asia/Urumqi",
    "Asia/Vladivostok",
    "Asia/Yakutsk",
    "Asia/Yangon",
    "Asia/Yekaterinburg",
    "Asia/Yerevan",
    "Atlantic/Azores",
    "Atlantic/Cape_Verde",
    "Atlantic/South_Georgia",
    "Australia/Adelaide",
    "Australia/Brisbane",
    "Australia/Canberra",
    "Australia/Darwin",
    "Australia/Hobart",
    "Australia/Melbourne",
    "Australia/Perth",
    "Australia/Sydney",
    "Etc/GMT+12",
    "Etc/UTC",
    "Europe/Amsterdam",
    "Europe/Athens",
    "Europe/Belgrade",
    "Europe/Berlin",
    "Europe/Bratislava",
    "Europe/Brussels",
    "Europe/Bucharest",
    "Europe/Budapest",
    "Europe/Copenhagen",
    "Europe/Dublin",
    "Europe/Helsinki",
    "Europe/Istanbul",
    "Europe/Kaliningrad",
    "Europe/Kyiv",
    "Europe/Lisbon",
    "Europe/Ljubljana",
    "Europe/London",
    "Europe/Madrid",
    "Europe/Minsk",
    "Europe/Moscow",
    "Europe/Paris",
    "Europe/Prague",
    "Europe/Riga",
    "Europe/Rome",
    "Europe/Samara",
    "Europe/Sarajevo",
    "Europe/Skopje",
    "Europe/Sofia",
    "Europe/Stockholm",
    "Europe/Tallinn",
    "Europe/Vienna",
    "Europe/Vilnius",
    "Europe/Volgograd",
    "Europe/Warsaw",
    "Europe/Zagreb",
    "Europe/Zurich",
    "Pacific/Apia",
    "Pacific/Auckland",
    "Pacific/Chatham",
    "Pacific/Fakaofo",
    "Pacific/Fiji",
    "Pacific/Guadalcanal",
    "Pacific/Guam",
    "Pacific/Honolulu",
    "Pacific/Majuro",
    "Pacific/Midway",
    "Pacific/Noumea",
    "Pacific/Pago_Pago",
    "Pacific/Port_Moresby",
    "Pacific/Tongatapu",
];

/// The "Timezone" choices: "UTC", the current zone when it is not listed,
/// then [`TIMEZONES`], each labelled with spaces for underscores.
pub fn timezone_options(current: &str) -> Vec<(String, String)> {
    let mut zones = vec!["UTC"];
    if !current.is_empty() && current != "UTC" && !TIMEZONES.contains(&current) {
        zones.push(current);
    }
    zones.extend(TIMEZONES);
    zones
        .into_iter()
        .map(|z| (z.to_string(), z.replace('_', " ")))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::timezone_options;

    #[test]
    fn a_zone_the_list_lacks_is_still_offered_after_utc() {
        let options = timezone_options("Antarctica/Troll");
        assert_eq!(options[0].0, "UTC");
        assert_eq!(options[1].0, "Antarctica/Troll");
        let listed = timezone_options("Europe/Berlin");
        assert_eq!(
            listed.iter().filter(|(z, _)| z == "Europe/Berlin").count(),
            1
        );
        assert!(listed.contains(&(
            "America/Argentina/Buenos_Aires".into(),
            "America/Argentina/Buenos Aires".into()
        )));
    }
}
