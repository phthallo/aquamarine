// The next occurrence of a repeating task, against the dates the server's
// Task#spawn_next_occurrence makes (app/models/task.rb, test/models/task_test.rb).
use std::fs;

use aquamarine_core::api::tasks::Task;
use aquamarine_core::recurrence::{ClockTime, Day, Recurrence, next_occurrence, rule_edit};
use serde_json::{Value, json};

fn task(recurrence: Option<&str>, due_on: Option<&str>, scheduled_at: Option<&str>) -> Task {
    let path = format!("{}/tests/api/tasks_create.json", env!("CARGO_MANIFEST_DIR"));
    let fixture: Value = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    let mut row = fixture["response"].clone();
    row["recurrence"] = json!(recurrence);
    row["due_on"] = json!(due_on);
    row["scheduled_at"] = json!(scheduled_at);
    serde_json::from_value(row).unwrap()
}

fn day(text: &str) -> Day {
    Day::parse(text).unwrap()
}

#[test]
fn the_next_occurrence_matches_the_servers() {
    let today = day("2026-11-12");
    let nine = ClockTime {
        hour: 9,
        minute: 0,
        second: 0,
    };
    let cases = [
        // (rule, due_on, scheduled_at, next due_on, next clock time)
        ("weekly", Some("2026-11-03"), None, "2026-11-10", None),
        ("weekdays", Some("2026-11-06"), None, "2026-11-09", None),
        ("weekdays", Some("2026-11-07"), None, "2026-11-09", None),
        ("weekdays", Some("2026-11-04"), None, "2026-11-05", None),
        ("daily", Some("2026-12-31"), None, "2027-01-01", None),
        // A month end: the last day of a shorter month, then that day on.
        ("monthly", Some("2026-01-31"), None, "2026-02-28", None),
        ("monthly", Some("2026-02-28"), None, "2026-03-28", None),
        ("monthly", Some("2028-01-31"), None, "2028-02-29", None),
        ("monthly", Some("2026-12-31"), None, "2027-01-31", None),
        ("monthly", Some("2026-03-31"), None, "2026-04-30", None),
        // Only scheduled: from the scheduled day, keeping the clock time.
        (
            "daily",
            None,
            Some("2026-11-03T09:00:00.000Z"),
            "2026-11-04",
            Some(nine),
        ),
        // Across the start of daylight saving in Sydney (4 October 2026):
        // the clock time stays.
        (
            "daily",
            None,
            Some("2026-10-03T09:00:00.000+10:00"),
            "2026-10-04",
            Some(nine),
        ),
        // Read in the zone it is written in, not in UTC, where it is
        // already the next day.
        (
            "daily",
            None,
            Some("2026-11-01T23:30:00.000-05:00"),
            "2026-11-02",
            Some(ClockTime {
                hour: 23,
                minute: 30,
                second: 0,
            }),
        ),
        // The due date wins over the scheduled day.
        (
            "weekly",
            Some("2026-11-03"),
            Some("2026-11-05T09:00:00.000Z"),
            "2026-11-10",
            Some(nine),
        ),
        // Neither: from today.
        ("weekly", None, None, "2026-11-19", None),
    ];
    for (rule, due_on, scheduled_at, due, at) in cases {
        let next = next_occurrence(&task(Some(rule), due_on, scheduled_at), today)
            .unwrap_or_else(|| panic!("{rule} from {due_on:?} {scheduled_at:?} repeats"));
        assert_eq!(
            (next.due_on.to_string(), next.at),
            (due.to_string(), at),
            "{rule} from {due_on:?} {scheduled_at:?}"
        );
    }
}

#[test]
fn a_task_without_a_rule_makes_no_occurrence() {
    let today = day("2026-11-12");
    assert_eq!(
        next_occurrence(&task(None, Some("2026-11-03"), None), today),
        None
    );
    assert_eq!(
        next_occurrence(&task(Some(""), Some("2026-11-03"), None), today),
        None
    );
}

#[test]
fn picking_the_rule_the_task_has_changes_nothing() {
    assert_eq!(rule_edit(Some("weekly"), Some(Recurrence::Weekly)), None);
    assert_eq!(rule_edit(None, None), None);
    assert_eq!(
        rule_edit(Some("weekly"), Some(Recurrence::Monthly)),
        Some(Some("monthly".to_string()))
    );
    assert_eq!(rule_edit(Some("weekly"), None), Some(None));
}
