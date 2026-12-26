//! `aq add`: the composer's reading of a line, turned into the task the
//! app would save (`asParsed` and `taskAttrs` in
//! `clients/app/src/composer_readings.ts`).
use aquamarine_core::dates::DateOrder;
use aquamarine_core::dates::intent::{self, Project, Settings};
use chrono::{NaiveDate, NaiveDateTime, TimeZone, Utc};
use chrono_tz::Tz;
use serde_json::{Map, Value, json};

/// A wall-clock `YYYY-MM-DDTHH:MM` in `zone`, as an instant. A time the
/// clocks skip over moves on an hour.
pub fn wall_instant(wall: &str, zone: Tz) -> Option<String> {
    let naive = NaiveDateTime::parse_from_str(wall, "%Y-%m-%dT%H:%M").ok()?;
    let local = zone.from_local_datetime(&naive).earliest().or_else(|| {
        zone.from_local_datetime(&(naive + chrono::Duration::hours(1)))
            .earliest()
    })?;
    Some(
        local
            .with_timezone(&Utc)
            .format("%Y-%m-%dT%H:%M:%S%.3fZ")
            .to_string(),
    )
}

/// The `POST /tasks` bodies for `text`, one per line. The composer may read
/// several tasks in a line, and shows them before it saves; `aq add` can't.
pub fn tasks(
    text: &str,
    today: NaiveDate,
    order: Option<DateOrder>,
    projects: &[Project],
    zone: Tz,
) -> Vec<Value> {
    let settings = Settings {
        today,
        order,
        projects,
    };
    intent::tasks(text, &settings)
        .into_iter()
        .filter(|t| !t.title.trim().is_empty())
        .map(|t| {
            let mut attrs = Map::new();
            attrs.insert("title".into(), json!(t.title));
            attrs.insert("tags".into(), json!(t.tags));
            attrs.insert("priority".into(), json!(t.priority));
            let scheduled = t
                .scheduled_at
                .as_deref()
                .and_then(|w| wall_instant(w, zone));
            if let Some(at) = &scheduled {
                attrs.insert("scheduled_at".into(), json!(at));
                attrs.insert("status".into(), json!("planned"));
            }
            let due = t.due_on.clone().or_else(|| {
                t.scheduled_at
                    .as_ref()
                    .map(|w| w[..10.min(w.len())].to_string())
            });
            if let Some(due) = due {
                attrs.insert("due_on".into(), json!(due));
            }
            if let Some(minutes) = t.duration_minutes.filter(|m| *m != 0) {
                attrs.insert("duration_minutes".into(), json!(minutes));
            }
            if let Some(project) = t.project_id.filter(|p| !p.is_empty()) {
                attrs.insert("project_id".into(), json!(project));
            }
            if let Some(rule) = t.recurrence {
                attrs.insert("recurrence".into(), json!(rule));
            }
            if let Some(location) = t.location.filter(|l| !l.is_empty()) {
                attrs.insert("location".into(), json!(location));
            }
            Value::Object(attrs)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day() -> NaiveDate {
        // A Saturday.
        NaiveDate::from_ymd_opt(2026, 12, 19).unwrap()
    }

    #[test]
    fn a_day_and_time_make_a_planned_task_in_the_workspace_zone() {
        let got = tasks(
            "call mum friday 3pm",
            day(),
            None,
            &[],
            chrono_tz::Australia::Sydney,
        );
        assert_eq!(got.len(), 1);
        let task = &got[0];
        assert_eq!(task["title"], "call mum");
        assert_eq!(task["due_on"], "2026-12-25");
        assert_eq!(task["status"], "planned");
        // 3pm in Sydney's summer time (UTC+11).
        assert_eq!(task["scheduled_at"], "2026-12-25T04:00:00.000Z");
    }

    #[test]
    fn a_line_is_one_task_however_many_days_it_names() {
        let got = tasks(
            "quiz friday and essay monday",
            day(),
            None,
            &[],
            chrono_tz::UTC,
        );
        assert_eq!(got.len(), 1);
    }

    #[test]
    fn a_line_without_dates_is_only_a_title() {
        let got = tasks("buy milk", day(), None, &[], chrono_tz::UTC);
        assert_eq!(
            got,
            vec![json!({ "title": "buy milk", "tags": [], "priority": 0 })]
        );
    }

    #[test]
    fn a_project_keyword_files_the_task() {
        let projects = [Project {
            id: "p1".into(),
            name: "Garden".into(),
            keyword: Some("garden".into()),
            other_names: vec![],
        }];
        let got = tasks(
            "water roses #garden",
            day(),
            None,
            &projects,
            chrono_tz::UTC,
        );
        assert_eq!(got[0]["project_id"], "p1");
        assert_eq!(got[0]["title"], "water roses");
    }

    #[test]
    fn a_skipped_hour_moves_on() {
        // Sydney's clocks go from 02:00 to 03:00 on 4 October 2026.
        assert_eq!(
            wall_instant("2026-10-04T02:30", chrono_tz::Australia::Sydney).as_deref(),
            Some("2026-10-03T16:30:00.000Z")
        );
        assert_eq!(wall_instant("not a time", chrono_tz::UTC), None);
    }
}
