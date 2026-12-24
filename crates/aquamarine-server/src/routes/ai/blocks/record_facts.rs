//! What the model is told about the tasks of a list besides that they are
//! shown: how many are overdue, and which two may be the same task.
use std::collections::HashSet;

use aquamarine_core::note_agents;
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::routes::ai::merges::TASKS_MERGE;

const PAIRS_LIMIT: usize = 2;

type Pair<'a> = (&'a Value, &'a Value);

fn text<'a>(task: &'a Value, key: &str) -> &'a str {
    task[key].as_str().unwrap_or_default()
}

/// Sentences to add to a `show_records` result, or nothing. `tasks` as the
/// API answers them, `today` as "2026-12-24". Two tasks that a merge was
/// already proposed for are not offered again, whatever became of it.
pub(super) async fn facts(
    conn: &mut PgConnection,
    account: Uuid,
    tasks: &[Value],
    today: &str,
) -> Result<String, sqlx::Error> {
    let open = open(tasks);
    let mut pairs = same_tasks(&open);
    if !pairs.is_empty() {
        let asked: HashSet<(String, String)> = sqlx::query_as(
            "SELECT arguments->>'id', arguments->>'from' FROM ai_actions \
             WHERE account_id = $1 AND tool = $2 \
             AND arguments->>'id' IS NOT NULL AND arguments->>'from' IS NOT NULL",
        )
        .bind(account)
        .bind(TASKS_MERGE)
        .fetch_all(conn)
        .await?
        .into_iter()
        .collect();
        pairs.retain(|(into, from)| {
            let (into, from) = (text(into, "id").to_string(), text(from, "id").to_string());
            !asked.contains(&(into.clone(), from.clone())) && !asked.contains(&(from, into))
        });
    }
    Ok(told(&open, &pairs, today))
}

fn open(tasks: &[Value]) -> Vec<&Value> {
    tasks
        .iter()
        .filter(|t| !["done", "wont_do"].contains(&text(t, "status")))
        .collect()
}

/// The titles stay out of it: they are other people's words at times, and
/// this text instructs the model.
fn told(open: &[&Value], pairs: &[Pair], today: &str) -> String {
    let mut told = String::new();
    let late = open
        .iter()
        .filter(|t| !text(t, "due_on").is_empty() && text(t, "due_on") < today)
        .count();
    if late > 0 {
        told.push_str(&format!(
            " {late} of them {} overdue, shown first.",
            if late == 1 { "is" } else { "are" }
        ));
    }
    for (into, from) in pairs.iter().take(PAIRS_LIMIT) {
        told.push_str(&format!(
            " Tasks {} and {} have the same title and may be the same task. Offer one button that merges the second into the first ({TASKS_MERGE}). Its label and prompt name them by title and date in plain words, never by id.",
            text(into, "id"),
            text(from, "id"),
        ));
    }
    told
}

/// Pairs of open tasks that may be the same one, the older first. A
/// repeating task is never one of them, and a task merges away once.
fn same_tasks<'a>(open: &[&'a Value]) -> Vec<Pair<'a>> {
    let mut tasks: Vec<&Value> = open
        .iter()
        .copied()
        .filter(|t| text(t, "recurrence").is_empty())
        .collect();
    tasks.sort_by_key(|t| (text(t, "created_at"), text(t, "id")));
    let mut gone = HashSet::new();
    let mut pairs: Vec<Pair> = Vec::new();
    for (i, into) in tasks.iter().enumerate() {
        for from in &tasks[i + 1..] {
            // Two tasks that both match an undated one can have different dates.
            let fits = may_be_same(into, from)
                && pairs
                    .iter()
                    .filter(|(kept, _)| text(kept, "id") == text(into, "id"))
                    .all(|(_, merged)| may_be_same(merged, from));
            if fits && !gone.contains(text(into, "id")) && gone.insert(text(from, "id")) {
                pairs.push((*into, *from));
            }
        }
    }
    pairs
}

/// The same title, case and punctuation aside, for the same person in the
/// same place, and no two different dates.
fn may_be_same(a: &Value, b: &Value) -> bool {
    let title = note_agents::title_key(text(a, "title"));
    !title.is_empty()
        && title == note_agents::title_key(text(b, "title"))
        && ["assignee_id", "project_id", "parent_id"]
            .iter()
            .all(|key| text(a, key) == text(b, key))
        && ["due_on", "scheduled_at"].iter().all(|key| {
            let (a, b) = (text(a, key), text(b, key));
            a.is_empty() || b.is_empty() || a == b
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn task(id: &str, title: &str, changes: Value) -> Value {
        let mut task = json!({
            "id": id, "title": title, "status": "inbox", "due_on": null, "scheduled_at": null,
            "recurrence": null, "parent_id": null, "project_id": null, "assignee_id": null,
            "created_at": format!("2026-12-01T10:00:0{id}Z"),
        });
        for (key, value) in changes.as_object().unwrap() {
            task[key] = value.clone();
        }
        task
    }

    #[test]
    fn overdue_tasks_are_counted_without_done_ones() {
        let late = |id, status: &str| {
            task(
                id,
                &format!("Task {id}"),
                json!({ "due_on": "2026-12-23", "status": status }),
            )
        };
        let today = task("3", "Pay rent", json!({ "due_on": "2026-12-24" }));
        for (tasks, want) in [
            (vec![today.clone(), late("1", "done")], ""),
            (
                vec![today.clone(), late("1", "inbox")],
                " 1 of them is overdue, shown first.",
            ),
            (
                vec![late("1", "inbox"), late("2", "inbox")],
                " 2 of them are overdue, shown first.",
            ),
        ] {
            assert_eq!(told(&open(&tasks), &[], "2026-12-24"), want);
        }
    }

    #[test]
    fn two_tasks_may_be_the_same_only_when_nothing_tells_them_apart() {
        let rent = |id, changes| task(id, "Pay rent", changes);
        let due = |id, day: &str| rent(id, json!({ "due_on": day }));
        let cases = [
            (
                "newest listed first, case and punctuation differ",
                vec![task("2", "pay rent!", json!({})), rent("1", json!({}))],
                vec![("1", "2")],
            ),
            (
                "three times: each merges into the oldest once",
                vec![
                    rent("1", json!({})),
                    rent("2", json!({})),
                    rent("3", json!({})),
                ],
                vec![("1", "2"), ("1", "3")],
            ),
            (
                "only one has a date",
                vec![rent("1", json!({})), due("2", "2026-12-28")],
                vec![("1", "2")],
            ),
            (
                "one undated and two different dates",
                vec![
                    rent("1", json!({})),
                    due("2", "2026-12-28"),
                    due("3", "2027-01-28"),
                ],
                vec![("1", "2")],
            ),
            (
                "different dates",
                vec![due("1", "2026-12-28"), due("2", "2027-01-28")],
                vec![],
            ),
            (
                "different times",
                vec![
                    rent("1", json!({ "scheduled_at": "2026-12-28T09:00:00Z" })),
                    rent("2", json!({ "scheduled_at": "2026-12-28T17:00:00Z" })),
                ],
                vec![],
            ),
            (
                "another person",
                vec![
                    rent("1", json!({ "assignee_id": "a" })),
                    rent("2", json!({})),
                ],
                vec![],
            ),
            (
                "another project",
                vec![
                    rent("1", json!({ "project_id": "a" })),
                    rent("2", json!({})),
                ],
                vec![],
            ),
            (
                "a subtask of the other",
                vec![rent("1", json!({})), rent("2", json!({ "parent_id": "1" }))],
                vec![],
            ),
            (
                "a repeating task",
                vec![
                    rent("1", json!({ "recurrence": "FREQ=DAILY" })),
                    rent("2", json!({})),
                ],
                vec![],
            ),
            (
                "a title one letter off",
                vec![
                    task("1", "Email Marta", json!({})),
                    task("2", "Email Marla", json!({})),
                ],
                vec![],
            ),
            (
                "titles without a word",
                vec![task("1", "?", json!({})), task("2", "!", json!({}))],
                vec![],
            ),
        ];
        for (name, tasks, want) in cases {
            let got: Vec<(&str, &str)> = same_tasks(&open(&tasks))
                .into_iter()
                .map(|(into, from)| (text(into, "id"), text(from, "id")))
                .collect();
            assert_eq!(got, want, "{name}");
        }
    }
}
