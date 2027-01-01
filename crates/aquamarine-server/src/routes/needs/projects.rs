//! The project that each item of `GET /needs` belongs to, as `{id, name}`, by
//! the rules of clients/app/src/needs_rows.ts. One that belongs to none, or to
//! several, has none. A whole page is looked up at once, and only
//! in the member's own workspace: ids in a change's arguments are the model's.
use std::collections::{BTreeSet, HashMap};

use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use super::{card_sql, cards_sql};
use crate::routes::identity::PROJECT_SHOWN;

/// What a waiting change of the set `of` names, by its arguments.
#[derive(FromRow)]
struct Change {
    of: Uuid,
    tool: String,
    /// It goes to another service, whose arguments name nothing here.
    remote: bool,
    /// For a message to a person, the member's task that it belongs to.
    reply_of: Option<String>,
    id: Option<String>,
    from_id: Option<String>,
    parent_id: Option<String>,
    project_id: Option<String>,
}

impl Change {
    fn is_of_project(&self) -> bool {
        !self.remote && self.tool.starts_with("projects_")
    }

    /// The tasks that it names. The parent of a new one counts where the new one
    /// has no project of its own.
    fn tasks(&self) -> impl Iterator<Item = &String> {
        let task = !self.remote && self.tool.starts_with("tasks_");
        let adds = self.tool == "tasks_create" && self.project_id.is_none();
        let own = [&self.id, &self.from_id].into_iter().flatten();
        own.chain(self.parent_id.iter().filter(move |_| adds))
            .filter(move |_| task)
            .chain(&self.reply_of)
    }

    /// Its one project, by those of `tasks`. One that moves a task from a
    /// project to another has none.
    fn project<'a>(&'a self, tasks: &'a HashMap<String, String>) -> Option<&'a String> {
        if self.is_of_project() {
            return self.id.as_ref();
        }
        if !self.remote && !self.tool.starts_with("tasks_") {
            return None;
        }
        let named = self.project_id.iter().filter(|_| !self.remote);
        only(
            named
                .chain(self.tasks().filter_map(|id| tasks.get(id)))
                .map(Some),
        )
    }
}

/// What all of `found` are, when they are the same.
fn only<'a>(found: impl Iterator<Item = Option<&'a String>>) -> Option<&'a String> {
    let all: BTreeSet<_> = found.collect();
    if all.len() == 1 {
        all.into_iter().next().flatten()
    } else {
        None
    }
}

/// The project of each of `tasks` that is in one, by the task's id. `new:<id>`
/// is the task that the change `<id>` makes.
async fn of_tasks(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    tasks: &BTreeSet<String>,
) -> Result<HashMap<String, String>, sqlx::Error> {
    let ids: Vec<Uuid> = tasks.iter().filter_map(|id| id.parse().ok()).collect();
    let made: Vec<Uuid> = tasks
        .iter()
        .filter_map(|id| id.strip_prefix("new:")?.parse().ok())
        .collect();
    if ids.is_empty() && made.is_empty() {
        return Ok(HashMap::new());
    }
    let found: Vec<(String, String)> = sqlx::query_as(
        "SELECT id::text, project_id::text FROM tasks \
         WHERE account_id = $1 AND id = ANY($3) AND project_id IS NOT NULL \
         UNION ALL SELECT 'new:' || id, arguments ->> 'project_id' FROM ai_actions \
         WHERE account_id = $1 AND user_id = $2 AND id = ANY($4) \
         AND arguments ->> 'project_id' <> ''",
    )
    .bind(account)
    .bind(user)
    .bind(ids)
    .bind(made)
    .fetch_all(conn)
    .await?;
    Ok(found.into_iter().collect())
}

/// The record that a question is about: "aquamarine/<kind>-<id>".
fn about<'a>(item: &'a Value, kind: &str) -> Option<&'a str> {
    let named = item["question"]["about"]["ref"].as_str()?;
    named
        .strip_prefix("aquamarine/")?
        .strip_prefix(kind)?
        .strip_prefix('-')
}

/// Gives each of `items`, a page of `GET /needs`, its `project`.
pub(super) async fn add(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    items: &mut [Value],
) -> Result<(), sqlx::Error> {
    let sets: Vec<Uuid> = items
        .iter()
        .filter(|item| item["kind"] == "changes")
        .filter_map(|item| item["id"].as_str()?.parse().ok())
        .collect();
    let card = format!("({})", card_sql());
    // All of a set's changes, as an item lists only the first of many.
    let changes: Vec<Change> = if sets.is_empty() {
        Vec::new()
    } else {
        sqlx::query_as(&format!(
            "SELECT {card} AS of, a.tool, \
             (a.remote_mcp_server_id IS NOT NULL OR a.tool LIKE '%\\_\\_%') AS remote, \
             (SELECT t.id::text FROM tasks t WHERE t.reply_action_id = a.id \
               AND COALESCE(t.assignee_id, a.user_id) = a.user_id \
               ORDER BY t.status IN ('done', 'wont_do'), t.created_at, t.id LIMIT 1) AS reply_of, \
             NULLIF(a.arguments ->> 'id', '') AS id, NULLIF(a.arguments ->> 'from', '') AS from_id, \
             NULLIF(a.arguments ->> 'parent_id', '') AS parent_id, \
             NULLIF(a.arguments ->> 'project_id', '') AS project_id \
             FROM ai_actions a WHERE {} AND {card} = ANY($3)",
            cards_sql()
        ))
        .bind(account)
        .bind(user)
        .bind(sets)
        .fetch_all(&mut *conn)
        .await?
    };
    let mut named: BTreeSet<String> = changes.iter().flat_map(Change::tasks).cloned().collect();
    named.extend(
        items
            .iter()
            .filter_map(|i| about(i, "task"))
            .map(String::from),
    );
    let tasks = of_tasks(conn, account, user, &named).await?;
    let mut by_set: HashMap<String, Vec<&Change>> = HashMap::new();
    for change in &changes {
        by_set
            .entry(change.of.to_string())
            .or_default()
            .push(change);
    }
    let ids: Vec<Option<String>> = items
        .iter()
        .map(|item| {
            let id = match item["kind"].as_str()? {
                "changes" => {
                    let set = by_set.get(item["id"].as_str()?)?;
                    // The title of a change to a project names it.
                    if set.iter().all(|c| c.is_of_project()) {
                        return None;
                    }
                    only(set.iter().map(|c| c.project(&tasks)))?
                }
                "channel_question" => item["channel_question"]["channel"].as_str()?,
                "channel_plans" | "channel_check" => item["channel"].as_str()?,
                "sheet" => item["project_id"].as_str()?,
                // The title of one names it.
                "access" => return None,
                "question" => match about(item, "project") {
                    Some(id) => id,
                    None => tasks.get(about(item, "task")?)?,
                },
                _ => return None,
            };
            Some(id.to_string())
        })
        .collect();
    let wanted: Vec<Uuid> = ids
        .iter()
        .flatten()
        .filter_map(|id| id.parse().ok())
        .collect();
    let names: HashMap<String, String> = if wanted.is_empty() {
        HashMap::new()
    } else {
        let found: Vec<(String, String)> = sqlx::query_as(&format!(
            "SELECT id::text, name::text FROM projects \
             WHERE account_id = $1 AND id = ANY($2) AND {PROJECT_SHOWN}"
        ))
        .bind(account)
        .bind(wanted)
        .fetch_all(conn)
        .await?;
        found.into_iter().collect()
    };
    for (item, id) in items.iter_mut().zip(ids) {
        let project = id.and_then(|id| Some((names.get(&id)?, id)));
        // A question about a project mostly has its name.
        let said = |name: &str| {
            let text = item["question"]["text"].as_str().unwrap_or_default();
            item["kind"] == "question" && text.contains(name)
        };
        if let Some((name, id)) = project.filter(|(name, _)| !said(name)) {
            item["project"] = json!({ "id": id, "name": name });
        }
    }
    Ok(())
}
