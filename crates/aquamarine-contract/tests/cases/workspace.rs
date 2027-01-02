//! /me, onboarding, today, search, the week report and the change feed.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};

use super::{Case, case, today};

pub const CASES: &[Case] = &[
    case("workspace/me-show", me_show),
    case("workspace/me-tag-colors-need-read-tags", me_tag_colors),
    case("workspace/me-update", me_update),
    case(
        "workspace/me-extension-approvals-change-one-id",
        me_extension_approvals,
    ),
    case("workspace/onboarding-show", onboarding_show),
    case("workspace/onboarding-update", onboarding_update),
    case("workspace/onboarding-first-step", onboarding_first),
    case(
        "workspace/onboarding-starter-follows-uses",
        onboarding_starter,
    ),
    case("workspace/onboarding-starter-sets", onboarding_starter_sets),
    case("workspace/onboarding-sample-once", onboarding_sample),
    case(
        "workspace/onboarding-questions-later",
        onboarding_questions_later,
    ),
    case("workspace/onboarding-validates", onboarding_invalid),
    case(
        "workspace/onboarding-finish-writes-member-answers",
        onboarding_member_finish,
    ),
    case(
        "workspace/onboarding-joining-member-steps",
        onboarding_joining_member,
    ),
    case("workspace/onboarding-model-routes", onboarding_model_routes),
    case("workspace/today-show", today_show),
    case("workspace/search-show", search_show),
    case("workspace/report-show", report_show),
    case("workspace/changes-index", changes_index),
    case("workspace/search-trims-to-scopes", search_scoped),
    case("workspace/search-filters", search_filters),
    case("workspace/search-order", search_order),
    case("workspace/search-words", search_words),
    case("workspace/search-dates", search_dates),
    case(
        "workspace/search-events-and-records",
        search_events_and_records,
    ),
    case("workspace/report-counts-week", report_counts),
    case("workspace/changes-scoped-and-deleted", changes_scoped),
    case("workspace/daily-report-once", daily_report_once),
    case("workspace/daily-plan-retried", daily_plan_retried),
];

/// Preferences whose shape the clients own.
const CLIENT_PREFERENCES: &[&str] = &[
    "/account/preferences/task_filter",
    "/account/preferences/layout",
    "/account/preferences/today_dashboard",
    "/account/preferences/theme_tokens",
    "/account/preferences/themes",
    "/account/preferences/sidebar",
    "/account/preferences/extensions",
    "/account/preferences/extension_state",
    "/account/preferences/workflow_fallback",
    "/tag_colors",
];

fn tag(ws: &Workspace, name: &str, color: &str) -> Outcome {
    ws.env
        .exec(
            sqlx::query("INSERT INTO tags (account_id, name, color, created_at, updated_at) VALUES ($1, $2, $3, now(), now())")
                .bind(ws.account_id)
                .bind(name.to_string())
                .bind(color.to_string()),
        )
        .map(|_| ())
}

fn me_show(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    tag(&ws, "garden", "green")?;
    tag(&ws, "misc", "gray")?;
    let resp = ws.get("/me")?;
    env.expect_free(&resp, "me_show", CLIENT_PREFERENCES)?;
    resp.same("/user/email_address", json!(ws.email))?;
    resp.same("/user/name", json!("Kim"))?;
    resp.same("/account/id", json!(ws.account()))?;
    resp.same("/account/onboarded", json!(true))?;
    resp.same("/account/preferences/theme", json!("system"))?;
    resp.same(
        "/account/preferences/work_days",
        json!(["monday", "tuesday", "wednesday", "thursday", "friday"]),
    )?;
    resp.same(
        "/accounts",
        json!([{ "id": ws.account(), "name": "Kim's workspace", "onboarded": true }]),
    )?;
    resp.same("/cursor", json!(0))?;
    // Gray is the default, so only coloured tags are listed.
    resp.same("/tag_colors", json!({ "garden": "green" }))
}

fn me_tag_colors(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    tag(&ws, "home", "blue")?;
    let account = ws.account();
    let with_tags = ws.scoped(&["read:workspace", "read:tags"])?;
    env.call("GET", "/me", Some(&with_tags), Some(&account), Body::None)?
        .same("/tag_colors", json!({ "home": "blue" }))?;
    let without = ws.scoped(&["read:workspace"])?;
    env.call("GET", "/me", Some(&without), Some(&account), Body::None)?
        .same("/tag_colors", json!({}))
}

fn me_update(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let resp = ws.patch(
        "/me",
        json!({ "preferences": { "theme": "dark", "work_days": ["monday", "tuesday", "wednesday", "thursday"],
            "focus_minutes": "40", "task_filter": { "status": "all", "other": "dropped" } } }),
    )?;
    env.expect_free(&resp, "me_update", CLIENT_PREFERENCES)?;
    resp.same("/account/preferences/theme", json!("dark"))?;
    resp.same("/account/preferences/focus_minutes", json!(40))?;
    resp.same(
        "/account/preferences/task_filter",
        json!({ "status": "all" }),
    )?;
    ws.get("/me")?.same(
        "/account/preferences/work_days",
        json!(["monday", "tuesday", "wednesday", "thursday"]),
    )?;
    ws.patch("/me", json!({ "preferences": { "theme": "neon" } }))?
        .status(422)?;
    ws.patch(
        "/me",
        json!({ "preferences": { "journal_sweep": "19:00", "journal_swept_on": "2026-11-03 17:10:05" } }),
    )?
    .same(
        "/account/preferences/journal_swept_on",
        json!("2026-11-03 17:10:05"),
    )?;
    ws.patch(
        "/me",
        json!({ "preferences": { "journal_sweep": "18:30", "journal_swept_on": "2026-11-03" } }),
    )?
    .refused(
        422,
        "Journal sweep is not included in the list and Journal swept on is invalid",
    )
}

/// Two devices each send only the extension they changed, so neither
/// overwrites the other's; the whole hash under `preferences` is ignored.
/// The hash is null until first written and an empty map once everything
/// is turned off, so a device can tell the two apart.
fn me_extension_approvals(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.get("/me")?
        .same("/account/preferences/extensions", serde_json::Value::Null)?;
    let people = json!({ "scopes": ["read:notes"], "source": "official" });
    let recipes = json!({ "scopes": [], "source": "official" });
    ws.patch(
        "/me",
        json!({ "extension_approvals": { "people": people } }),
    )?;
    ws.patch(
        "/me",
        json!({ "extension_approvals": { "recipes": recipes } }),
    )?
    .same(
        "/account/preferences/extensions",
        json!({ "people": people, "recipes": recipes }),
    )?;
    ws.patch(
        "/me",
        json!({ "extension_approvals": { "people": null },
            "preferences": { "extensions": { "other": recipes } } }),
    )?;
    ws.get("/me")?.same(
        "/account/preferences/extensions",
        json!({ "recipes": recipes }),
    )?;
    ws.patch("/me", json!({ "extension_approvals": { "recipes": null } }))?
        .same("/account/preferences/extensions", json!({}))
}

fn onboarding_show(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create("/projects", json!({ "name": "Garden" }))?;
    let fresh = ws.get("/onboarding")?;
    fresh.same("/answers", json!({ "uses": [], "hours": null }))?;
    ws.patch(
        "/onboarding",
        json!({ "answers": { "uses": ["writing", "work"], "hours": "weekdays" } }),
    )?
    .status(200)?;
    let resp = ws.get("/onboarding")?;
    env.expect(&resp, "onboarding_show")?;
    resp.same("/done", json!(true))?;
    resp.same("/projects", json!(["Garden"]))?;
    resp.same(
        "/answers",
        json!({ "uses": ["work", "writing"], "hours": "weekdays" }),
    )
}

/// Answers save alongside any step; a key left out keeps its saved value.
/// The member's own answers do too, and a question left out keeps its
/// answer.
fn onboarding_update(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let request = env.fixture("onboarding_update")?["request"].clone();
    let resp = ws.patch("/onboarding", request.clone())?;
    env.expect(&resp, "onboarding_update")?;
    resp.same("/preferences/work_start", json!("08:00"))?;
    resp.same(
        "/answers",
        json!({ "uses": ["study"], "hours": "evenings" }),
    )?;
    resp.same("/member/facts", request["member"]["facts"].clone())?;
    ws.patch("/onboarding", json!({ "answers": { "hours": null } }))?
        .same("/answers", json!({ "uses": ["study"], "hours": null }))?;
    let member = ws
        .patch(
            "/onboarding",
            json!({ "member": { "at": 2, "answers": { "days": "Lectures until 3" },
                "follow_ups": { "working_on": null } } }),
        )?
        .at("/member")
        .clone();
    if member["at"] != json!(2)
        || member["answers"]["working_on"] != json!("Thesis on tide models, due May")
        || member["answers"]["days"] != json!("Lectures until 3")
        || member["follow_ups"] != json!({})
        || member["facts"].as_array().map(Vec::len) != Some(2)
    {
        return Err(format!("member after a second save: {member}"));
    }
    // Drafted first tasks and the ones picked, with any project name.
    let drafts = json!([
        { "title": "Outline the methods", "minutes": 45, "project": "PhD thesis" },
        { "title": "Book a van", "minutes": 20, "project": null },
    ]);
    ws.patch(
        "/onboarding",
        json!({ "member": { "drafts": drafts, "added": [1, 1], "projects": [" PhD thesis "] } }),
    )?;
    let member = ws.get("/onboarding")?.at("/member").clone();
    if member["drafts"] != drafts
        || member["added"] != json!([1])
        || member["projects"] != json!(["PhD thesis"])
        || member["at"] != json!(2)
    {
        return Err(format!("member after saving drafts: {member}"));
    }
    Ok(())
}

/// The last step makes the projects, one for each name and none for a project
/// that is there already, and the starter content, and marks the workspace onboarded, once.
fn onboarding_first(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    env.exec(
        sqlx::query("UPDATE accounts SET onboarded_at = NULL WHERE id = $1").bind(ws.account_id),
    )?;
    ws.create("/projects", json!({ "name": "Kitchen" }))?;
    let resp = ws.put(
        "/onboarding",
        json!({ "step": "first", "at": "first", "starter": "1", "projects": [" Garden ", "", "kitchen", "A", "garden", "B", "C", "D", "E"] }),
    )?;
    resp.status(200)?;
    resp.same("/done", json!(true))?;
    resp.same("/step", json!("first"))?;
    let made = resp.at("/projects").clone();
    let mut names: Vec<&str> = made
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    names.sort_unstable();
    if names != ["A", "B", "C", "D", "E", "Garden", "Kitchen"] {
        return Err(format!("projects: {names:?}"));
    }
    let pages = ws.get("/pages")?;
    let mut titles = pages.pluck("", "title");
    titles.sort_by_key(|v| v.to_string());
    if titles != vec![json!("Start here"), json!("Weekly review")] {
        return Err(format!("starter pages: {titles:?}"));
    }
    // Done once: a second "first" step adds nothing.
    ws.patch(
        "/onboarding",
        json!({ "step": "first", "projects": ["Again"] }),
    )?
    .same("/projects", made)
}

/// The starter content follows the saved uses; none chosen gives the full
/// set.
fn onboarding_starter(env: &Env) -> Outcome {
    struct Starter {
        uses: &'static [&'static str],
        pages: &'static [&'static str],
        tasks: &'static [&'static str],
        routines: &'static [&'static str],
    }
    let expected = [
        Starter {
            uses: &[],
            pages: &["Start here", "Weekly review"],
            tasks: &["Plan tomorrow", "Try a focus session"],
            routines: &["Morning"],
        },
        Starter {
            uses: &["work"],
            pages: &["Start here", "Weekly review"],
            tasks: &["Plan tomorrow"],
            routines: &[],
        },
        Starter {
            uses: &["personal"],
            pages: &["Start here"],
            tasks: &[],
            routines: &["Morning"],
        },
        Starter {
            uses: &["study", "writing"],
            pages: &["Drafts", "Start here"],
            tasks: &["Plan a study session"],
            routines: &[],
        },
    ];
    for Starter {
        uses,
        pages,
        tasks,
        routines,
    } in expected
    {
        let ws = env.workspace()?;
        env.exec(
            sqlx::query("UPDATE accounts SET onboarded_at = NULL WHERE id = $1")
                .bind(ws.account_id),
        )?;
        ws.patch("/onboarding", json!({ "answers": { "uses": uses } }))?
            .status(200)?;
        ws.patch("/onboarding", json!({ "step": "first", "starter": true }))?
            .status(200)?;
        let sorted = |mut names: Vec<serde_json::Value>| {
            names.sort_by_key(|v| v.to_string());
            names
        };
        let got = (
            sorted(ws.get("/pages")?.pluck("", "title")),
            sorted(ws.get("/tasks")?.pluck("", "title")),
            sorted(ws.get("/routines")?.pluck("", "name")),
        );
        let want = (
            sorted(pages.iter().map(|t| json!(t)).collect()),
            sorted(tasks.iter().map(|t| json!(t)).collect()),
            sorted(routines.iter().map(|t| json!(t)).collect()),
        );
        if got != want {
            return Err(format!("starter for {uses:?}: got {got:?}, want {want:?}"));
        }
    }
    Ok(())
}

/// `starter` naming a sample set makes "Start here" and the set's records,
/// dated from the workspace's today, as the demo and `drive.mjs seed --set`
/// read the same files. Any other name is refused and makes nothing.
fn onboarding_starter_sets(env: &Env) -> Outcome {
    let sets = [
        include_str!("../../../../clients/app/src/demo/starter/hackathon.json"),
        include_str!("../../../../clients/app/src/demo/starter/coursework.json"),
    ];
    let day = |offset: i64| (today() + chrono::Duration::days(offset)).to_string();
    let titles = |resp: aquamarine_contract::Resp, field: &str| -> Vec<String> {
        resp.pluck("", field)
            .into_iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect()
    };
    for text in sets {
        let set: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
        let name = set["id"].as_str().unwrap_or_default();
        let ws = env.workspace()?;
        env.exec(
            sqlx::query("UPDATE accounts SET onboarded_at = NULL WHERE id = $1")
                .bind(ws.account_id),
        )?;
        ws.patch("/onboarding", json!({ "step": "first", "starter": name }))?
            .status(200)?;
        let projects = titles(ws.get("/projects")?, "name");
        for project in set["projects"].as_array().into_iter().flatten() {
            if !projects
                .iter()
                .any(|p| Some(p.as_str()) == project.as_str())
            {
                return Err(format!("{name}: no project {project}"));
            }
        }
        let pages = ws.get("/pages")?;
        // A folder and a note may share a title, as "Driftwood Hack" does.
        let page = |title: &str, folder: bool| {
            pages.at("").as_array().and_then(|all| {
                all.iter()
                    .find(|p| {
                        p["title"] == json!(title) && (p["kind"] == json!("folder")) == folder
                    })
                    .cloned()
            })
        };
        page("Start here", false).ok_or(format!("{name}: no Start here"))?;
        for folder in set["folders"].as_array().into_iter().flatten() {
            if page(folder["title"].as_str().unwrap_or_default(), true).is_none() {
                return Err(format!("{name}: no folder {}", folder["title"]));
            }
        }
        for note in set["notes"].as_array().into_iter().flatten() {
            let made = page(note["title"].as_str().unwrap_or_default(), false)
                .ok_or(format!("{name}: no note {}", note["title"]))?;
            let kind = note["kind"].as_str().unwrap_or("page");
            if made["kind"] != json!(kind) || made["tags"] != json!([]) {
                return Err(format!("{name}: {} is {made}", note["title"]));
            }
        }
        for daily in set["daily"].as_array().into_iter().flatten() {
            let title = day(daily["day"].as_i64().unwrap_or_default());
            let made = page(&title, false).ok_or(format!("{name}: no daily note {title}"))?;
            let body = ws.get(&format!(
                "/pages/{}",
                made["id"].as_str().unwrap_or_default()
            ))?;
            if !body
                .at("/body")
                .as_str()
                .is_some_and(|b| b.contains(daily["body"].as_str().unwrap_or("?")))
            {
                return Err(format!("{name}: daily note {title} is {}", body.body));
            }
        }
        let tasks = ws.get("/tasks")?;
        for sample in set["tasks"].as_array().into_iter().flatten() {
            let made = tasks
                .at("")
                .as_array()
                .and_then(|all| all.iter().find(|t| t["title"] == sample["title"]).cloned())
                .ok_or(format!("{name}: no task {}", sample["title"]))?;
            let due = sample["due"]
                .as_i64()
                .map(|d| json!(day(d)))
                .unwrap_or(Value::Null);
            let status = if sample["done"] == json!(true) {
                "done"
            } else if sample["scheduled"].is_object() {
                "planned"
            } else {
                "inbox"
            };
            if made["due_on"] != due || made["status"] != json!(status) {
                return Err(format!("{name}: task {made}"));
            }
            if sample["project"].is_string() && made["project_id"].is_null() {
                return Err(format!("{name}: task {} has no project", sample["title"]));
            }
        }
        let range = format!("/calendar?from={}&to={}", day(-7), day(14));
        let events: Vec<String> = ws
            .get(&range)?
            .at("/days")
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|d| d["events"].as_array().cloned().unwrap_or_default())
            .filter_map(|e| e["title"].as_str().map(str::to_string))
            .collect();
        for event in set["events"].as_array().into_iter().flatten() {
            if !events
                .iter()
                .any(|t| Some(t.as_str()) == event["title"].as_str())
            {
                return Err(format!("{name}: no event {}", event["title"]));
            }
        }
    }
    let ws = env.workspace()?;
    env.exec(
        sqlx::query("UPDATE accounts SET onboarded_at = NULL WHERE id = $1").bind(ws.account_id),
    )?;
    ws.patch(
        "/onboarding",
        json!({ "step": "first", "starter": "garden" }),
    )?
    .refused(422, "Starter must be true, false, hackathon or coursework")?;
    if ws
        .get("/pages")?
        .at("")
        .as_array()
        .is_some_and(|p| !p.is_empty())
    {
        return Err("a refused starter made pages".into());
    }
    Ok(())
}

fn onboarding_invalid(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.patch("/onboarding", json!({ "at": "nowhere" }))?
        .refused(422, "Onboarding step is not included in the list")?;
    ws.patch(
        "/onboarding",
        json!({ "at": "look", "answers": { "uses": ["work", "gaming"], "hours": "night" } }),
    )?
    .refused(
        422,
        "Onboarding uses is not included in the list and Onboarding hours is not included in the list",
    )?;
    ws.get("/onboarding")?
        .same("/answers", json!({ "uses": [], "hours": null }))?;
    let weekly = |days: serde_json::Value| {
        json!({ "question": "days", "text": "Gym", "kind": "weekly",
            "value": { "label": "Gym", "days": days, "start": "16:00" } })
    };
    ws.patch(
        "/onboarding",
        json!({ "member": { "at": 4, "answers": { "days": "x".repeat(2_001) },
            "follow_ups": { "days": { "question": "q".repeat(201), "answer": null } },
            "facts": [weekly(json!(["thursday"])), weekly(json!(["funday"]))] } }),
    )?
    .refused(
        422,
        "Member at must be from 0 to 3, Member answer is too long (maximum is 2000 characters), \
         Member follow-up question is too long (maximum is 200 characters), and Member fact is invalid",
    )?;
    ws.patch(
        "/onboarding",
        json!({ "member": { "facts": vec![weekly(json!(["thursday"])); 41] } }),
    )?
    .refused(422, "Member facts are too many (maximum is 40)")?;
    ws.patch(
        "/onboarding",
        json!({ "member": { "drafts": [{ "title": "Read", "minutes": 0, "project": null }], "added": [0],
            "projects": ["Thesis", " "] } }),
    )?
    .refused(
        422,
        "Task minutes must be from 1 to 480, Member added is not one of the drafts, and Member projects is invalid",
    )?;
    ws.get("/onboarding")?.same("/member/facts", json!([]))?;
    ws.patch(
        "/onboarding",
        json!({ "step": "workday", "preferences": { "work_start": "9am", "timezone": "Mars/Olympus" } }),
    )?
    .refused(422, "Timezone is not included in the list and Work start is invalid")?;
    ws.patch(
        "/onboarding",
        json!({ "step": "look", "preferences": { "theme": "dark", "theme_tokens": { "accent": "#123456" }, "accent": "rose" } }),
    )?
    .same("/preferences/theme", json!("dark"))?;
    // `accent` is not a look step preference.
    ws.get("/me")?
        .same("/account/preferences/accent", json!("orange"))
}

/// The titles of the workspace's notes, refused unless its only top-level
/// note is the folder "System" and every other note is in it.
fn in_system_folder(ws: &Workspace) -> Result<Vec<serde_json::Value>, String> {
    let pages = ws.get("/pages")?.body;
    let pages = pages.as_array().cloned().unwrap_or_default();
    let (top, inside): (Vec<_>, Vec<_>) = pages.iter().partition(|p| p["parent_id"].is_null());
    let [folder] = top.as_slice() else {
        return Err(format!("top-level notes: {top:?}"));
    };
    if folder["title"] != json!("System") || folder["kind"] != json!("folder") {
        return Err(format!("not the System folder: {folder}"));
    }
    if inside.iter().any(|p| p["parent_id"] != folder["id"]) {
        return Err("a note outside the System folder".into());
    }
    Ok(inside.iter().map(|p| p["title"].clone()).collect())
}

fn not_onboarded(ws: &Workspace) -> Outcome {
    ws.env
        .exec(
            sqlx::query("UPDATE accounts SET onboarded_at = NULL WHERE id = $1")
                .bind(ws.account_id),
        )
        .map(|_| ())
}

fn setup_column(ws: &Workspace, user: uuid::Uuid) -> Result<serde_json::Value, String> {
    ws.env.scalar(
        sqlx::query_scalar("SELECT setup FROM memberships WHERE account_id = $1 AND user_id = $2")
            .bind(ws.account_id)
            .bind(user),
    )
}

/// Finishing writes the member's answers once, whatever `starter` is: to
/// the "memory" note when they are alone, to their "About me" when the
/// workspace is shared, and nowhere when they skip. Each member sees only
/// their own answers, which are removed once they finish.
fn onboarding_member_finish(env: &Env) -> Outcome {
    let cleared = json!({
        "at": 0,
        "answers": { "working_on": null, "days": null, "dropping": null, "people": null },
        "follow_ups": {}, "facts": [], "done": true,
    });
    let answers = json!({ "member": {
        "answers": { "working_on": "Thesis, due May", "people": "Sam" },
        "follow_ups": { "people": { "question": "Who is Sam?", "answer": "My supervisor" } },
        "facts": [{ "question": "working_on", "text": "Thesis on tide models, due May 2027",
            "kind": "project", "value": { "name": "Thesis", "ends": "2027-05" } }],
    } });

    // Alone: appended to the memory note, with the first tasks.
    let ws = env.workspace()?;
    not_onboarded(&ws)?;
    let memory = ws.create("/pages", json!({ "title": "memory", "body": "Likes tea" }))?;
    ws.patch("/onboarding", answers.clone())?.ok()?;
    ws.patch(
        "/onboarding",
        json!({ "step": "first", "projects": ["Thesis"],
            "tasks": [{ "title": "Read", "minutes": 0, "project": "Garden" }] }),
    )?
    .refused(422, "Task minutes must be from 1 to 480")?;
    ws.patch(
        "/onboarding",
        json!({ "step": "first", "projects": ["Thesis"],
            "tasks": [{ "title": "Read", "minutes": 30, "project": "Garden" }] }),
    )?
    .refused(422, "Task project is not one of the projects")?;
    let finish = json!({ "step": "first", "starter": false, "projects": ["Thesis", "Garden"],
        "tasks": [{ "title": "Outline chapter 1", "minutes": 50, "project": "Thesis" },
                  { "title": "Buy seeds", "minutes": 20, "project": null }] });
    let done = ws.patch("/onboarding", finish.clone())?;
    done.same("/done", json!(true))?;
    done.same("/member", cleared.clone())?;
    if setup_column(&ws, ws.user_id)? != json!({ "done": true }) {
        return Err("the member's answers were kept after finishing".into());
    }
    let body = "Likes tea\n\n## Working on\n\nThesis on tide models, due May 2027\n\n\
                ## People\n\nSam\nMy supervisor\n";
    ws.get(&format!("/pages/{memory}"))?
        .same("/body", json!(body))?;
    // The top-level memory note moved into the "System" folder.
    if in_system_folder(&ws)? != vec![json!("memory")] {
        return Err("finishing did not move the memory note alone into System".into());
    }
    let thesis = ws
        .get("/projects")?
        .body
        .as_array()
        .and_then(|all| all.iter().find(|p| p["name"] == json!("Thesis")))
        .map(|p| p["id"].clone())
        .ok_or("no Thesis project")?;
    let mut tasks: Vec<(serde_json::Value, serde_json::Value, serde_json::Value)> = ws
        .get("/tasks")?
        .body
        .as_array()
        .ok_or("tasks is not a list")?
        .iter()
        .map(|t| {
            (
                t["title"].clone(),
                t["duration_minutes"].clone(),
                t["project_id"].clone(),
            )
        })
        .collect();
    tasks.sort_by_key(|t| t.0.to_string());
    let want = vec![
        (json!("Buy seeds"), json!(20), serde_json::Value::Null),
        (json!("Outline chapter 1"), json!(50), thesis),
    ];
    if tasks != want {
        return Err(format!("first tasks: {tasks:?}"));
    }
    // Finishing again, even with answers sent, writes nothing more.
    ws.patch("/onboarding", answers.clone())?
        .same("/member", cleared.clone())?;
    ws.patch("/onboarding", finish.clone())?.ok()?;
    ws.get(&format!("/pages/{memory}"))?
        .same("/body", json!(body))?;

    // Alone with no memory note: one is made in the "System" folder, titled
    // "Memory". The note above, titled "memory" by an older version, was
    // still found.
    let ws = env.workspace()?;
    not_onboarded(&ws)?;
    ws.patch("/onboarding", answers.clone())?.ok()?;
    ws.patch("/onboarding", finish)?.ok()?;
    if in_system_folder(&ws)? != vec![json!("Memory")] {
        return Err("finishing with no memory note did not make Memory in System".into());
    }

    // Shared: appended to the finishing member's About me, cut to 2,000
    // characters; the owner's answers are untouched.
    let ws = env.workspace()?;
    not_onboarded(&ws)?;
    let (_, ana, _, ana_token) = env.identity("ana", Some("Ana"))?;
    let ana = ana.ok_or("no user")?;
    env.member(ws.account_id, ana, 0)?;
    env.exec(
        sqlx::query("UPDATE users SET ai_about_me = $2 WHERE id = $1")
            .bind(ana)
            .bind("x".repeat(1_990)),
    )?;
    ws.patch("/onboarding", answers.clone())?.ok()?;
    let as_ana = |method: &str, body: Option<serde_json::Value>| {
        let body = body.unwrap_or_default();
        let body = if body.is_null() {
            Body::None
        } else {
            Body::Json(&body)
        };
        env.call(
            method,
            "/onboarding",
            Some(&ana_token),
            Some(&ws.account()),
            body,
        )
    };
    as_ana("GET", None)?.same("/member/answers/working_on", json!(null))?;
    as_ana(
        "PATCH",
        Some(json!({ "member": { "answers": { "people": "Sam, my manager" } } })),
    )?
    .ok()?;
    as_ana("PATCH", Some(json!({ "step": "first" })))?.same("/member", cleared.clone())?;
    let about_me: Option<String> =
        env.scalar(sqlx::query_scalar("SELECT ai_about_me FROM users WHERE id = $1").bind(ana))?;
    if about_me != Some(format!("{}\n\n## Peopl", "x".repeat(1_990))) {
        return Err(format!(
            "Ana's About me ends {:?}",
            about_me.map(|a| a.chars().rev().take(20).collect::<String>())
        ));
    }
    if !ws.get("/pages")?.pluck("", "title").is_empty() {
        return Err("a shared workspace got a memory note".into());
    }
    ws.get("/onboarding")?
        .same("/member/answers/people", json!("Sam"))?;

    // Alone with encrypted notes: the server cannot write the note, so the
    // answers go to About me.
    let ws = env.workspace()?;
    not_onboarded(&ws)?;
    super::keys::install(env, ws.account_id, json!({ "pages": 1 }))?;
    ws.patch("/onboarding", answers.clone())?.ok()?;
    ws.patch("/onboarding", json!({ "step": "first" }))?
        .same("/member", cleared.clone())?;
    let about_me: Option<String> = env.scalar(
        sqlx::query_scalar("SELECT ai_about_me FROM users WHERE id = $1").bind(ws.user_id),
    )?;
    if about_me.as_deref() != Some(&body["Likes tea\n\n".len()..body.len() - 1]) {
        return Err(format!("encrypted sole member's About me: {about_me:?}"));
    }
    if !ws.get("/pages")?.pluck("", "title").is_empty() {
        return Err("an encrypted workspace got a memory note".into());
    }

    // Skipping makes nothing and clears the answers.
    let ws = env.workspace()?;
    not_onboarded(&ws)?;
    ws.patch("/onboarding", answers)?.ok()?;
    let skipped = ws.patch(
        "/onboarding",
        json!({ "step": "first", "skip": true, "starter": true, "projects": ["Thesis"],
            "tasks": [{ "title": "Outline", "minutes": 50, "project": "Thesis" }] }),
    )?;
    skipped.same("/done", json!(true))?;
    skipped.same("/projects", json!([]))?;
    skipped.same("/member", cleared)?;
    let made = (
        ws.get("/pages")?.pluck("", "title"),
        ws.get("/tasks")?.pluck("", "title"),
        ws.get("/routines")?.pluck("", "name"),
    );
    if made != (vec![], vec![], vec![]) {
        return Err(format!("skipping made {made:?}"));
    }
    Ok(())
}

/// Settings adds the sample content once while its note is there.
fn onboarding_sample(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.patch("/onboarding", json!({ "step": "sample" }))?.ok()?;
    let tasks = ws.get("/tasks")?.pluck("", "title").len();
    ws.patch("/onboarding", json!({ "step": "sample" }))?
        .status(422)?;
    if tasks == 0 || ws.get("/tasks")?.pluck("", "title").len() != tasks {
        return Err("the samples were not added exactly once".into());
    }
    Ok(())
}

/// The questions setup leaves (`ask_later`) are pending once the member's
/// first model is connected after they came, are asked once for all their
/// workspaces, and go to the memory note. Nobody who finished in an older app,
/// or who had a model already, is asked.
fn onboarding_questions_later(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let pending = |ws: &Workspace, want: Value| -> Outcome {
        ws.get("/me")?.same("/account/questions_pending", want)
    };
    let connect = |at: &str| {
        env.exec(
            sqlx::query(
                "INSERT INTO ai_providers (user_id, name, kind, model, created_at, updated_at) \
                 SELECT $1, 'Model', 'anthropic', 'm', now() + $2::interval, now()",
            )
            .bind(ws.user_id)
            .bind(at),
        )
    };
    not_onboarded(&ws)?;
    ws.patch(
        "/onboarding",
        json!({ "member": { "answers": { "days": "Lectures" } } }),
    )?
    .ok()?;
    ws.patch("/onboarding", json!({ "step": "first", "ask_later": true }))?
        .same("/member/owed", json!(["dropping", "people"]))?;
    pending(&ws, Value::Null)?;
    connect("-1 year")?;
    pending(&ws, Value::Null)?;
    env.exec(sqlx::query("DELETE FROM ai_providers WHERE user_id = $1").bind(ws.user_id))?;
    connect("1 minute")?;
    pending(&ws, json!(true))?;
    let answer = json!({ "at": 3, "answers": { "people": "Sam" } });
    ws.patch("/onboarding", json!({ "member": answer }))?.ok()?;
    ws.get("/onboarding")?
        .same("/member/answers/people", json!("Sam"))?;
    ws.patch("/onboarding", json!({ "step": "questions" }))?
        .ok()?;
    pending(&ws, Value::Null)?;
    if setup_column(&ws, ws.user_id)? != json!({ "done": true, "asked": true }) {
        return Err("the answers were kept after the questions".into());
    }
    let id = ws
        .get("/pages")?
        .body
        .as_array()
        .and_then(|all| all.iter().find(|p| p["title"] == json!("Memory")))
        .and_then(|p| p["id"].as_str().map(str::to_string))
        .ok_or("no memory note")?;
    let body = json!("## Most days\n\nLectures\n\n## People\n\nSam\n");
    ws.get(&format!("/pages/{id}"))?
        .same("/body", body.clone())?;
    // Ended: nothing more is written.
    ws.patch(
        "/onboarding",
        json!({ "step": "questions", "member": answer }),
    )?
    .ok()?;
    ws.get(&format!("/pages/{id}"))?.same("/body", body)?;

    // Finished in an older app.
    let old = env.workspace()?;
    not_onboarded(&old)?;
    old.patch("/onboarding", json!({ "step": "first" }))?
        .same("/member/owed", Value::Null)?;
    Ok(())
}

/// Someone who joins a workspace after its onboarding owes their own steps
/// (`/account/setup_pending`) until they finish or skip them. Finishing
/// writes their answers to their About me and leaves the workspace's
/// projects, step and notes as they were. Members from before, and anyone
/// joining a workspace not yet onboarded, owe nothing.
fn onboarding_joining_member(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.get("/me")?
        .same("/account/setup_pending", json!(false))?;
    ws.patch("/onboarding", json!({ "at": "look" }))?.ok()?;
    let account = ws.account();
    let (ana_id, ana) = join(env, &ws, "ana", json!(true))?;
    let as_ana = |method: &str, path: &str, body: Option<Value>| match body {
        Some(body) => env.call(method, path, Some(&ana), Some(&account), Body::Json(&body)),
        None => env.call(method, path, Some(&ana), Some(&account), Body::None),
    };
    let me = as_ana("GET", "/me", None)?;
    me.same("/account/setup_pending", json!(true))?;
    // The list says so too, so switching there opens the steps before /me answers.
    me.same("/accounts/0/setup_pending", Value::Null)?;
    me.same("/accounts/1/setup_pending", json!(true))?;
    as_ana(
        "PATCH",
        "/onboarding",
        Some(json!({ "member": { "answers": { "working_on": "Grant report" } } })),
    )?
    .ok()?;
    as_ana("GET", "/me", None)?.same("/account/setup_pending", json!(true))?;
    // Their drafted first tasks are made, never in a project: none is made
    // for them, so a task naming one is refused.
    as_ana(
        "PATCH",
        "/onboarding",
        Some(json!({ "step": "first", "projects": ["Grant"],
            "tasks": [{ "title": "Read the call", "minutes": 30, "project": "Grant" }] })),
    )?
    .refused(422, "Task project is not one of the projects")?;
    let finish = json!({ "step": "first", "starter": true, "projects": ["Grant"],
        "tasks": [{ "title": "Read the call", "minutes": 30, "project": null }] });
    let done = as_ana("PATCH", "/onboarding", Some(finish.clone()))?;
    done.same("/member/done", json!(true))?;
    done.same("/step", json!("look"))?;
    // Finishing again makes nothing more.
    as_ana("PATCH", "/onboarding", Some(finish))?.ok()?;
    let made: Vec<(Value, Value, Value)> = ws
        .get("/tasks")?
        .body
        .as_array()
        .ok_or("tasks is not a list")?
        .iter()
        .map(|t| {
            (
                t["title"].clone(),
                t["duration_minutes"].clone(),
                t["project_id"].clone(),
            )
        })
        .collect();
    if made != vec![(json!("Read the call"), json!(30), Value::Null)] {
        return Err(format!("a joining member's first tasks: {made:?}"));
    }
    let me = as_ana("GET", "/me", None)?;
    me.same("/account/setup_pending", json!(false))?;
    me.same("/accounts/1/setup_pending", Value::Null)?;
    let about_me: Option<String> =
        env.scalar(sqlx::query_scalar("SELECT ai_about_me FROM users WHERE id = $1").bind(ana_id))?;
    if about_me.as_deref() != Some("## Working on\n\nGrant report") {
        return Err(format!("Ana's About me: {about_me:?}"));
    }
    if !ws.get("/pages")?.pluck("", "title").is_empty()
        || !ws.get("/projects")?.pluck("", "name").is_empty()
    {
        return Err("a joining member's finish made notes or projects".into());
    }
    ws.get("/me")?
        .same("/account/setup_pending", json!(false))?;

    // Skipping clears what is owed too.
    let (_, cy) = join(env, &ws, "cy", json!(true))?;
    let as_cy = |method: &str, body: Option<Value>| match body {
        Some(body) => env.call(
            method,
            "/onboarding",
            Some(&cy),
            Some(&account),
            Body::Json(&body),
        ),
        None => env.call(method, "/me", Some(&cy), Some(&account), Body::None),
    };
    as_cy("GET", None)?.same("/account/setup_pending", json!(true))?;
    as_cy("PATCH", Some(json!({ "step": "first", "skip": true })))?.ok()?;
    as_cy("GET", None)?.same("/account/setup_pending", json!(false))?;

    // Joining before onboarding leaves the workspace's own steps to do.
    let ws = env.workspace()?;
    not_onboarded(&ws)?;
    let (_, dee) = join(env, &ws, "dee", Value::Null)?;
    env.call("GET", "/me", Some(&dee), Some(&ws.account()), Body::None)?
        .same("/account/setup_pending", json!(false))
}

/// `name` accepts an invitation to `ws`, as the app does; their own
/// workspace is where they read it.
/// `pending` is the accept response's `setup_pending`, null when left out.
fn join(
    env: &Env,
    ws: &Workspace,
    name: &str,
    pending: Value,
) -> Result<(uuid::Uuid, String), String> {
    let (_, user, email, token) = env.identity(name, Some(name))?;
    let user = user.ok_or("no user")?;
    let own = env
        .account(&format!("{name}'s workspace"), user)?
        .to_string();
    ws.post("/settings/invitations", json!({ "email_address": email }))?
        .status(201)?;
    let invitation = env
        .call("GET", "/me", Some(&token), Some(&own), Body::None)?
        .at("/invitations/0/id")
        .as_str()
        .ok_or("no invitation in /me")?
        .to_string();
    let accepted = env.call(
        "POST",
        &format!("/invitations/{invitation}/accept"),
        Some(&token),
        None,
        Body::Json(&json!({})),
    )?;
    accepted.status(200)?;
    accepted.same("/setup_pending", pending)?;
    Ok((user, token))
}

/// The questions step's model routes need "Use AI" and the app's own
/// session; the model's facts and tasks are checked, and what fails is
/// dropped. A model that fails answers 502 naming it.
fn onboarding_model_routes(env: &Env) -> Outcome {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    let ws = env.workspace()?;
    let asked = json!({ "question": "working_on", "answers": { "working_on": "Thesis, due May" } });
    let drafting =
        json!({ "answers": { "working_on": "Thesis, due May" }, "projects": ["Thesis"] });
    ws.post("/onboarding/follow_up", asked.clone())?
        .refused(403, "Turn on Use AI in Settings > Behaviour first.")?;
    ws.post("/onboarding/draft_tasks", drafting.clone())?
        .refused(403, "Turn on Use AI in Settings > Behaviour first.")?;
    let token = ws.scoped(&["read:workspace", "write:settings"])?;
    env.call(
        "POST",
        "/onboarding/follow_up",
        Some(&token),
        Some(&ws.account()),
        Body::Json(&asked),
    )?
    .refused(403, "this token cannot use onboarding/follow_up")?;
    ws.patch("/ai/settings", json!({ "ai_enabled": true }))?
        .ok()?;

    let call = |arguments: serde_json::Value| -> &'static str {
        let answer = json!({ "choices": [{ "index": 0, "finish_reason": "tool_calls",
            "message": { "role": "assistant", "content": null, "tool_calls": [
                { "id": "call_1", "type": "function", "function": {
                    "name": "answer", "arguments": arguments.to_string() } }] } }] });
        Box::leak(answer.to_string().into_boxed_str())
    };
    let blank = json!({ "text": "", "kind": "note", "name": "", "ends": "", "label": "",
        "days": [], "start": "", "end": "", "role": "" });
    let with = |fields: serde_json::Value| {
        let mut fact = blank.clone();
        for (key, value) in fields.as_object().into_iter().flatten() {
            fact[key] = value.clone();
        }
        fact
    };
    let answers: Vec<&'static str> = vec![
        call(json!({ "follow_up": "Which month is it due?", "facts": [
            with(json!({ "text": "Thesis due May 2027", "kind": "project", "name": "Thesis", "ends": "2027-05" })),
            with(json!({ "text": "Gym", "kind": "weekly", "label": "Gym" })),
            with(json!({ "text": "Writes in the mornings" })),
        ] })),
        call(json!({ "tasks": [
            { "title": "Outline chapter 1", "minutes": 50, "project": "Thesis" },
            { "title": "Plan", "minutes": 0, "project": "" },
            { "title": "Call Sam", "minutes": 15, "project": "Garden" },
        ] })),
        "{}",
    ];
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let listener = super::ai::listen_in_turn(
        port,
        requests,
        stop.clone(),
        Box::leak(answers.into_boxed_slice()),
    )?;
    let result = (|| {
        ws.post("/onboarding/follow_up", asked.clone())?.refused(
            422,
            "Add an AI provider in Settings > Models and tools first.",
        )?;
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3" }),
        )?;
        let followed = ws.post("/onboarding/follow_up", asked.clone())?;
        followed.status(200)?;
        followed.same(
            "",
            json!({ "follow_up": "Which month is it due?", "facts": [
                { "question": "working_on", "text": "Thesis due May 2027", "kind": "project",
                  "value": { "name": "Thesis", "ends": "2027-05" } },
                { "question": "working_on", "text": "Writes in the mornings", "kind": "note" },
            ] }),
        )?;
        ws.post("/onboarding/draft_tasks", drafting.clone())?.same(
            "",
            json!({ "tasks": [
                { "title": "Outline chapter 1", "minutes": 50, "project": "Thesis" },
                { "title": "Call Sam", "minutes": 15, "project": null },
            ] }),
        )?;
        ws.post("/onboarding/follow_up", asked)?.refused(
            502,
            "llama3 failed. Local sent an answer that could not be read.",
        )
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

fn today_show(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create(
        "/tasks",
        json!({ "title": "Plant tomatoes", "scheduled_at": format!("{}T09:00:00Z", today()), "duration_minutes": 45 }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Mow the lawn", "due_on": (today() - chrono::Days::new(1)).to_string() }),
    )?;
    // Late, but given a time tomorrow: not overdue.
    ws.create(
        "/tasks",
        json!({ "title": "Renew the passport", "due_on": (today() - chrono::Days::new(1)).to_string(),
            "scheduled_at": format!("{}T09:00:00Z", today() + chrono::Days::new(1)) }),
    )?;
    let resp = ws.get("/today")?;
    env.expect(&resp, "today_show")?;
    resp.same("/date", json!(today().to_string()))?;
    if resp.pluck("/scheduled", "title") != vec![json!("Plant tomatoes")] {
        return Err(format!(
            "scheduled tasks: {:?}",
            resp.pluck("/scheduled", "title")
        ));
    }
    if resp.pluck("/overdue", "title") != vec![json!("Mow the lawn")] {
        return Err(format!(
            "overdue tasks: {:?}",
            resp.pluck("/overdue", "title")
        ));
    }
    Ok(())
}

fn search_show(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create(
        "/projects",
        json!({ "name": "Garden", "color": "green", "keyword": "garden" }),
    )?;
    ws.create("/projects", json!({ "name": "Taxes" }))?;
    let resp = ws.get("/search?q=garden")?;
    env.expect(&resp, "search_show")?;
    resp.same("/query", json!("garden"))?;
    if resp.pluck("/projects", "name") != vec![json!("Garden")] {
        return Err(format!(
            "projects found: {:?}",
            resp.pluck("/projects", "name")
        ));
    }
    Ok(())
}

fn report_show(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let resp = ws.get("/report")?;
    env.expect(&resp, "report_show")?;
    let days = resp.at("/by_day").as_array().map(Vec::len);
    if days != Some(7) {
        return Err(format!("by_day has {days:?} days"));
    }
    Ok(())
}

/// Filters narrow the text's matches, find everything they allow when the
/// text is blank, and leave empty the families they cannot apply to.
fn search_filters(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create("/projects", json!({ "name": "Garden" }))?;
    ws.create(
        "/tasks",
        json!({ "title": "Water the garden", "tags": ["home"] }),
    )?;
    ws.create("/tasks", json!({ "title": "Weed the garden" }))?;
    let done = ws.create(
        "/tasks",
        json!({ "title": "Invoice the garden club", "tags": ["Work"] }),
    )?;
    ws.post(&format!("/tasks/{done}/complete"), json!({}))?;

    let titles = |path: &str| -> Result<Vec<serde_json::Value>, String> {
        let resp = ws.get(path)?;
        resp.status(200)?;
        resp.same("/projects", json!([]))?;
        Ok(resp.pluck("/tasks", "title"))
    };
    let expect = |path: &str, want: &[&str]| -> Outcome {
        let got = titles(path)?;
        let mut got: Vec<String> = got
            .iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect();
        got.sort();
        let mut want: Vec<String> = want.iter().map(|s| s.to_string()).collect();
        want.sort();
        if got == want {
            Ok(())
        } else {
            Err(format!("{path}: tasks {got:?}, expected {want:?}"))
        }
    };
    expect("/search?q=garden&tag=home", &["Water the garden"])?;
    expect(
        "/search?q=garden&not_tag=%23home",
        &["Weed the garden", "Invoice the garden club"],
    )?;
    expect("/search?q=&tag=work", &["Invoice the garden club"])?;
    expect(
        "/search?q=garden&status=open",
        &["Water the garden", "Weed the garden"],
    )?;
    expect(
        "/search?q=garden&status=done&updated=day",
        &["Invoice the garden club"],
    )?;

    let projects = ws.get("/search?q=garden&kind=projects")?;
    projects.same("/tasks", json!([]))?;
    if projects.pluck("/projects", "name") != vec![json!("Garden")] {
        return Err(format!(
            "kind=projects found {:?}",
            projects.pluck("/projects", "name")
        ));
    }
    ws.get("/search?q=garden&updated=year")?.status(400)?;
    ws.get("/search?q=garden&tag=home&not_tag=work")?
        .status(400)?;

    // Archived notes are found only with the archived filter, without tasks.
    let old = ws.create("/pages", json!({ "title": "Old garden plan" }))?;
    ws.post(&format!("/pages/{old}/archive"), json!({}))?.ok()?;
    ws.get("/search?q=garden+plan")?.same("/pages", json!([]))?;
    let archived = ws.get("/search?q=garden&archived=1")?;
    archived.same("/tasks", json!([]))?;
    if archived.pluck("/pages", "title") != vec![json!("Old garden plan")] {
        return Err(format!(
            "archived=1 found {:?}",
            archived.pluck("/pages", "title")
        ));
    }
    Ok(())
}

/// Notes and tasks come best title match first, whatever their age: the
/// title is the query, then starts with it, then holds it, then only the
/// body matched. Each is made older than the next, so newest-first alone
/// would give the reverse order.
fn search_order(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    for (title, body) in [
        ("Garden", ""),
        ("Garden plan", ""),
        ("My garden", ""),
        ("Spring", "Dig the garden"),
    ] {
        ws.create("/pages", json!({ "title": title, "body": body }))?;
        ws.create("/tasks", json!({ "title": title, "notes": body }))?;
    }
    let want = [
        json!("Garden"),
        json!("Garden plan"),
        json!("My garden"),
        json!("Spring"),
    ];
    for query in ["garden", "GARDEN", "%20garden%20"] {
        let resp = ws.get(&format!("/search?q={query}"))?;
        for section in ["/pages", "/tasks"] {
            if resp.pluck(section, "title") != want {
                return Err(format!(
                    "q={query} {section}: {:?}",
                    resp.pluck(section, "title")
                ));
            }
        }
    }
    // A done task with the same rank goes after the open ones.
    let done = ws.create("/tasks", json!({ "title": "Garden" }))?;
    ws.post(&format!("/tasks/{done}/complete"), json!({}))?;
    let resp = ws.get("/search?q=garden")?;
    let statuses = resp.pluck("/tasks", "status");
    if resp.pluck("/tasks", "id").get(1) != Some(&json!(done))
        || statuses.first() == Some(&json!("done"))
    {
        return Err(format!(
            "done task placed: {:?}",
            resp.pluck("/tasks", "title")
        ));
    }
    Ok(())
}

/// Records that hold every word of the query apart are found, after those
/// that hold the whole query and before those that hold another form of a
/// word. When none does, those that come close are, best first, and the answer
/// says so. The app's search_order.test.ts checks the same tables on the device.
fn search_words(env: &Env) -> Outcome {
    let tables: Vec<Value> =
        serde_json::from_str(include_str!("search_order.json")).map_err(|e| e.to_string())?;
    for table in &tables {
        search_table(env, table)?;
    }
    let ws = env.workspace()?;
    // The filters bind after the words and their other forms.
    ws.create(
        "/pages",
        json!({ "title": "Teeth", "body": "Friday, the dentist", "tag_names": "health" }),
    )?;
    ws.create("/pages", json!({ "title": "Friday dentist" }))?;
    let resp = ws.get("/search?q=dentists,%20friday&tag=health&kind=pages")?;
    if resp.pluck("/pages", "title") != vec![json!("Teeth")]
        || resp.pluck("/pages", "snippet") != vec![json!("Friday, the dentist")]
    {
        return Err(format!("with a tag: {}", resp.at("/pages")));
    }
    // Lowercase letters that Postgres and Rust write differently.
    for title in ["ΟΔΟΣ", "İstanbul"] {
        ws.create("/pages", json!({ "title": title }))?;
        let resp = ws.get(&format!("/search?q={}", super::signin::encode(title)))?;
        if resp.pluck("/pages", "title") != vec![json!(title)] {
            return Err(format!("{title}: {}", resp.at("/pages")));
        }
    }
    Ok(())
}

fn search_table(env: &Env, table: &Value) -> Outcome {
    let rows = |key: &str| table[key].as_array().cloned().unwrap_or_default();
    let ws = env.workspace()?;
    let day = today();
    for row in rows("found").iter().chain(&rows("missing")) {
        let (title, text) = (&row["title"], &row["text"]);
        ws.create("/pages", json!({ "title": title, "body": text }))?;
        ws.create("/tasks", json!({ "title": title, "notes": text }))?;
        ws.create(
            "/calendar_events",
            json!({ "title": title, "location": text,
                "starts_at": format!("{day}T09:00:00Z"), "ends_at": format!("{day}T10:00:00Z") }),
        )?;
        ws.create("/projects", json!({ "name": title, "other_names": [text] }))?;
    }
    let all: Vec<Value> = rows("found").iter().map(|r| r["title"].clone()).collect();
    for query in rows("queries") {
        let query = query.as_str().unwrap_or_default().replace(' ', "%20");
        let resp = ws.get(&format!("/search?q={query}"))?;
        if *resp.at("/close") != table["close"] {
            return Err(format!("q={query} close: {}", resp.at("/close")));
        }
        for (section, key, want) in [
            ("/pages", "title", &all),
            ("/tasks", "title", &all),
            ("/events", "title", &all),
            ("/projects", "name", &all),
        ] {
            let got = resp.pluck(section, key);
            if got != *want {
                return Err(format!("q={query} {section}: {got:?}"));
            }
        }
    }
    Ok(())
}

/// A query that names a date, however it is written, finds the daily notes
/// on it, which rank with titles that start with the query. The table of
/// ways to write one is in aquamarine-core's dates/search_cases.json; this
/// checks the server reads it, the date format preference included.
fn search_dates(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    for title in [
        "2026-12-03",
        "2026-12-14",
        "2025-12-14",
        "2026-04-03",
        "2026-03-04",
    ] {
        ws.create("/pages", json!({ "title": title, "body": "" }))?;
    }
    ws.create(
        "/pages",
        json!({ "title": "Gifts", "body": "Wrap them in December" }),
    )?;
    ws.create("/pages", json!({ "title": "December plans", "body": "" }))?;
    let titles = |query: &str| -> Result<Vec<Value>, String> {
        Ok(ws
            .get(&format!("/search?q={query}"))?
            .pluck("/pages", "title"))
    };
    let expect = |query: &str, want: Vec<Value>| -> Outcome {
        let got = titles(query)?;
        let (mut a, mut b) = (got.clone(), want);
        a.sort_by_key(Value::to_string);
        b.sort_by_key(Value::to_string);
        if a != b {
            return Err(format!("q={query}: {got:?}"));
        }
        Ok(())
    };
    // Daily notes rank with "December plans", above a body match.
    let december = titles("december")?;
    if december.last() != Some(&json!("Gifts")) || december.len() != 5 {
        return Err(format!("q=december: {december:?}"));
    }
    expect(
        "Decmber%202026",
        vec![json!("2026-12-03"), json!("2026-12-14")],
    )?;
    expect("14%20dec", vec![json!("2026-12-14"), json!("2025-12-14")])?;
    expect("14%2F12", vec![json!("2026-12-14"), json!("2025-12-14")])?;
    expect("2026-12", vec![json!("2026-12-03"), json!("2026-12-14")])?;
    expect("monday", vec![json!("2026-12-14")])?;
    expect("may", vec![])?;
    // 3/4 reads both ways until the user picks a date format.
    expect("3%2F4", vec![json!("2026-04-03"), json!("2026-03-04")])?;
    ws.patch(
        "/me",
        json!({ "preferences": { "date_format": "month_day" } }),
    )?;
    expect("3%2F4", vec![json!("2026-03-04")])?;
    // A filter still applies to them.
    let tagged = ws.get("/search?q=december&tag=home")?;
    if !tagged.pluck("/pages", "title").is_empty() {
        return Err("a tag filter let untagged daily notes through".into());
    }
    Ok(())
}

/// Events match by title and location, and records of an extension whose
/// manifest names a title field match by it. A kind filter leaves both
/// out, and so do the filters they have no field for.
fn search_events_and_records(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let day = today();
    let event = |title: &str, location: &str| {
        ws.create(
            "/calendar_events",
            json!({ "title": title, "location": location,
                "starts_at": format!("{day}T09:00:00Z"), "ends_at": format!("{day}T10:00:00Z") }),
        )
    };
    event("Garden club", "Hall")?;
    event("Lunch", "Botanic garden")?;
    event("Dentist", "Clinic")?;
    let mut people = super::extensions::manifest("people")?;
    people["references"] = json!([
        { "prefix": "@", "collection": "people", "title": "name", "view": "people" }
    ]);
    ws.made("PUT", "/extensions/people", people)?;
    let lee = ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Lee Garden" } }),
    )?;
    ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Sam" } }),
    )?;

    let resp = ws.get("/search?q=garden")?;
    resp.status(200)?;
    if resp.pluck("/events", "title") != vec![json!("Garden club"), json!("Lunch")] {
        return Err(format!("events: {:?}", resp.pluck("/events", "title")));
    }
    let records = resp.at("/records");
    let found = &records[0];
    if resp.pluck("/records", "id") != vec![json!(lee)]
        || found["extension_id"] != json!("people")
        || found["collection"] != json!("people")
        || found["title"] != json!("Lee Garden")
        || found["view"] != json!("people")
        || found.get("data").is_some()
    {
        return Err(format!("records: {records}"));
    }
    let kim = ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Kim", "other_names": ["Garden", "Кім"] } }),
    )?;
    for (query, ids) in [
        ("garden", json!([lee, kim])),
        ("%D0%BA%D1%96%D0%BC", json!([kim])),
    ] {
        let found = ws.get(&format!("/search?q={query}"))?;
        if json!(found.pluck("/records", "id")) != ids {
            return Err(format!("{query} found {}", found.at("/records")));
        }
    }
    for filter in ["kind=pages", "status=open", "tag=home", "archived=1"] {
        let resp = ws.get(&format!("/search?q=garden&{filter}"))?;
        resp.same("/events", json!([]))?;
        resp.same("/records", json!([]))?;
    }
    Ok(())
}

/// A blank query answers empty sections; a token that cannot read a family
/// gets that section empty, events and extension records included.
fn search_scoped(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create("/projects", json!({ "name": "Garden" }))?;
    ws.create("/tasks", json!({ "title": "Water the garden" }))?;
    ws.create(
        "/calendar_events",
        json!({ "title": "Garden club", "starts_at": format!("{}T09:00:00Z", today()),
            "ends_at": format!("{}T10:00:00Z", today()) }),
    )?;
    let mut people = super::extensions::manifest("people")?;
    people["references"] = json!([{ "prefix": "@", "collection": "people", "title": "name" }]);
    ws.made("PUT", "/extensions/people", people)?;
    ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Lee Garden" } }),
    )?;
    ws.get("/search?q=%20")?.same(
        "",
        json!({ "query": "", "pages": [], "tasks": [], "projects": [], "routines": [],
            "events": [], "records": [], "messages": [] }),
    )?;
    let search = |scopes: &[&str]| {
        let token = ws.scoped(scopes)?;
        env.call(
            "GET",
            "/search?q=garden",
            Some(&token),
            Some(&ws.account()),
            Body::None,
        )
    };
    let resp = search(&["read:tasks"])?;
    resp.same("/projects", json!([]))?;
    resp.same("/events", json!([]))?;
    resp.same("/records", json!([]))?;
    if resp.pluck("/tasks", "title") != vec![json!("Water the garden")] {
        return Err(format!("tasks found: {:?}", resp.pluck("/tasks", "title")));
    }
    let resp = search(&["read:calendar", "read:extensions:people"])?;
    resp.same("/tasks", json!([]))?;
    if resp.pluck("/events", "title") != vec![json!("Garden club")]
        || resp.pluck("/records", "title") != vec![json!("Lee Garden")]
    {
        return Err(format!("calendar and people token: {}", resp.at("")));
    }
    // Nor does it learn that something there comes close.
    let token = ws.scoped(&["read:notes", "read:extensions:recipes"])?;
    let account = ws.account();
    let close = "/search?q=gardening%20hose";
    let resp = env.call("GET", close, Some(&token), Some(&account), Body::None)?;
    resp.same(
        "",
        json!({ "query": "gardening hose", "pages": [], "tasks": [], "projects": [],
            "routines": [], "events": [], "records": [], "messages": [] }),
    )?;
    ws.get(close)?.same("/close", json!(true))?;
    // Another extension's scope does not reach People's records.
    let resp = search(&["read:tasks", "read:extensions:recipes"])?;
    resp.status(200)?;
    resp.same("/records", json!([]))?;
    Ok(())
}

/// A task completed today counts in this week's report; a date that is
/// not YYYY-MM-DD is refused.
fn report_counts(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let task = ws.create(
        "/tasks",
        json!({ "title": "Prune", "duration_minutes": 20 }),
    )?;
    let done = ws.made("POST", &format!("/tasks/{task}/complete"), json!({}))?;
    // The day it was completed on, which `today()` may have left since.
    let day = done["completed_at"]
        .as_str()
        .and_then(|at| at.get(..10))
        .ok_or("no completed_at")?;
    let resp = ws.get(&format!("/report?date={day}"))?;
    resp.same("/tasks_done", json!(1))?;
    resp.same("/empty", json!(false))?;
    resp.same(
        "/by_project",
        json!([{
            "project_id": null,
            "name": "No project",
            "keyword": null,
            "archived": false,
            "minutes": 20,
            "tasks": 1
        }]),
    )?;
    ws.get("/report?date=last%20week")?
        .refused(400, "date must be YYYY-MM-DD")
}

/// A scoped token sees only the families it reads, with the same cursor;
/// a deleted record comes back null.
fn changes_scoped(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create("/projects", json!({ "name": "Garden" }))?;
    let task = ws.create("/tasks", json!({ "title": "Weed" }))?;
    ws.delete(&format!("/tasks/{task}"))?.ok()?;
    let full = ws.get("/changes")?;
    let token = ws.scoped(&["read:tasks"])?;
    let resp = env.call(
        "GET",
        "/changes",
        Some(&token),
        Some(&ws.account()),
        Body::None,
    )?;
    resp.same("/cursor", full.at("/cursor").clone())?;
    if resp.pluck("/changes", "type") != vec![json!("Task"), json!("Task")] {
        return Err(format!("types: {:?}", resp.pluck("/changes", "type")));
    }
    resp.same("/changes/1/action", json!("deleted"))?;
    resp.same("/changes/0/record", json!(null))?;
    resp.same("/changes/1/record", json!(null))
}

fn changes_index(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let project = ws.create("/projects", json!({ "name": "Garden" }))?;
    let resp = ws.get("/changes?since=0")?;
    env.expect_free(&resp, "changes_index", &["/changes/*/record/data"])?;
    resp.same("/changes/0/record_id", json!(project))?;
    resp.same("/changes/0/type", json!("Project"))?;
    resp.same("/changes/0/action", json!("created"))?;
    let cursor = resp.at("/cursor").clone();
    ws.get("/me")?.same("/cursor", cursor.clone())?;
    let later = ws.get(&format!("/changes?since={cursor}"))?;
    later.same("/changes", json!([]))?;
    // Two updates of one project come as one, with the cursor past both.
    for name in ["Yard", "Orchard"] {
        ws.patch(&format!("/projects/{project}"), json!({ "name": name }))?
            .ok()?;
    }
    let later = ws.get(&format!("/changes?since={cursor}"))?;
    if later.pluck("/changes", "action") != [json!("updated")] {
        return Err(format!("the updates: {}", later.at("/changes")));
    }
    later.same("/changes/0/record/name", json!("Orchard"))?;
    ws.get("/me")?.same("/cursor", later.at("/cursor").clone())
}

/// The daily report job sends each member one summary per workday: two jobs
/// for the same slot, one of them late, and a third after the workspace
/// moves an hour east, where the same workday ends again at that moment,
/// send it once.
fn daily_report_once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, ana, ana_email, _) = env.identity("ana", Some("Ana"))?;
    env.member(ws.account_id, ana.ok_or("a user")?, 0)?;
    env.exec(
        sqlx::query(
            "UPDATE memberships SET preferences = COALESCE(preferences, '{}'::jsonb) \
             || '{\"daily_report_email\": true}'::jsonb WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    // A slot 22 minutes past the hour before last, 40 to 100 minutes ago.
    // The job reports for every workspace whose workday ended in the 15
    // minutes before the slot; the other contract workspaces end theirs at
    // 17:00 in whole- or half-hour zones, so that window holds none of
    // them. This one is switched off again at the end, so that a later
    // run's job does not report for it.
    let slot: String = env.scalar(sqlx::query_scalar(
        "SELECT to_char(date_trunc('hour', now() AT TIME ZONE 'UTC') - interval '38 minutes', \
         'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')",
    ))?;
    let result = daily_report_for(env, &ws, &ana_email, &slot);
    env.exec(
        sqlx::query(
            "UPDATE memberships SET preferences = preferences \
             || '{\"daily_report_email\": false}'::jsonb WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    result
}

/// The jobs and mail checks of [`daily_report_once`] for `slot`.
fn daily_report_for(env: &Env, ws: &Workspace, ana_email: &str, slot: &str) -> Outcome {
    // Checks the claim above instead of trusting it: no other workspace's
    // workday ends in the 15 minutes before the slot (a zone Postgres does
    // not know is taken as UTC).
    let others: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM accounts a, LATERAL (SELECT \
             CASE WHEN EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = a.preferences ->> 'timezone') \
             THEN a.preferences ->> 'timezone' ELSE 'UTC' END AS zone, \
             COALESCE(NULLIF(a.preferences ->> 'work_end', ''), '17:00')::time AS work_end) p \
             WHERE a.onboarded_at IS NOT NULL AND a.id <> $1 \
             AND mod((extract(epoch FROM ((($2::timestamptz) AT TIME ZONE p.zone)::time - p.work_end)) / 60)::int \
             + 1440, 1440) < 15",
        )
        .bind(ws.account_id)
        .bind(slot.to_string()),
    )?;
    if others != 0 {
        return Err(format!(
            "{others} other workspaces end their workday just before {slot}"
        ));
    }
    let hour: u32 = slot[11..13].parse().map_err(|_| "a slot hour")?;
    let ends_at = |zone: &str, end: String| {
        env.exec(
            sqlx::query(
                "UPDATE accounts SET preferences = preferences \
                 || jsonb_build_object('timezone', $2::text, 'work_end', $3::text) WHERE id = $1",
            )
            .bind(ws.account_id)
            .bind(zone.to_string())
            .bind(end),
        )
    };
    let run = || -> Outcome {
        let job: i64 = env.scalar(
            sqlx::query_scalar(
                "INSERT INTO queue_jobs (kind, args, run_at, max_attempts, created_at) \
                 VALUES ('DailyReportJob', jsonb_build_object('slot', $1::text), \
                 now() AT TIME ZONE 'UTC', 1, now() AT TIME ZONE 'UTC') RETURNING id",
            )
            .bind(slot),
        )?;
        wait_for_jobs(env, "id::text = $1", &job.to_string())
    };
    ends_at("UTC", slot[11..16].to_string())?;
    run()?;
    run()?;
    // An hour east, or west when that would be the next day; Etc zones
    // are named with the sign reversed.
    let (zone, local) = if hour < 23 {
        ("Etc/GMT-1", hour + 1)
    } else {
        ("Etc/GMT+1", hour - 1)
    };
    ends_at(zone, format!("{local:02}{}", &slot[13..16]))?;
    run()?;
    let mails = "kind = 'ReportMailer#daily' AND args ->> 'account_id' = $1";
    wait_for_jobs(env, mails, &ws.account())?;
    let dir = std::env::var("CONTRACT_MAIL_DIR").map_err(|e| e.to_string())?;
    let dir = std::path::PathBuf::from(dir);
    for address in [ws.email.as_str(), ana_email] {
        let mail = std::fs::read_to_string(dir.join(address)).unwrap_or_default();
        let sent = mail.lines().filter(|l| l.starts_with("Subject:")).count();
        if sent != 1 {
            return Err(format!("{address} got {sent} daily reports, not 1"));
        }
    }
    Ok(())
}

/// A Slack plan whose post failed, or that a stopped job left claimed, is
/// posted by the next report job while it is within 3 hours of its first
/// claim and has had fewer than 3 tries; others stay as they are.
fn daily_plan_retried(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let seed = |day: i32, state: &str, attempts: i32, age: &str, claimed: &str| {
        env.exec(
            sqlx::query(
                "INSERT INTO report_deliveries (account_id, local_date, kind, created_at, state, \
                 attempts, claimed_at) VALUES ($1, DATE '2026-01-01' + $2, 'daily_plan', \
                 now() AT TIME ZONE 'UTC' - $4::interval, $3, $5, \
                 now() AT TIME ZONE 'UTC' - $6::interval)",
            )
            .bind(ws.account_id)
            .bind(day)
            .bind(state.to_string())
            .bind(age.to_string())
            .bind(attempts)
            .bind(claimed.to_string()),
        )
    };
    seed(0, "failed", 1, "1 hour", "1 hour")?;
    seed(1, "sending", 1, "1 hour", "20 minutes")?;
    seed(2, "sending", 1, "1 hour", "1 minute")?;
    seed(3, "failed", 3, "1 hour", "1 hour")?;
    seed(4, "failed", 1, "4 hours", "4 hours")?;
    let job: i64 = env.scalar(sqlx::query_scalar(
        "INSERT INTO queue_jobs (kind, args, run_at, max_attempts, created_at) \
         VALUES ('DailyReportJob', '{}'::jsonb, now() AT TIME ZONE 'UTC', 1, \
         now() AT TIME ZONE 'UTC') RETURNING id",
    ))?;
    wait_for_jobs(env, "id::text = $1", &job.to_string())?;
    let states: Vec<String> = (0..5)
        .map(|day| {
            env.scalar(
                sqlx::query_scalar(
                    "SELECT state || ' ' || attempts FROM report_deliveries \
                     WHERE account_id = $1 AND local_date = DATE '2026-01-01' + $2",
                )
                .bind(ws.account_id)
                .bind(day),
            )
        })
        .collect::<Result<_, _>>()?;
    let expected = ["sent 2", "sent 2", "sending 1", "failed 3", "failed 1"];
    if states != expected {
        return Err(format!("plans after the job: {states:?}"));
    }
    Ok(())
}

/// Waits up to 20 seconds until no queued job matches `condition`, with
/// `$1` bound to `value` as text.
pub(super) fn wait_for_jobs(env: &Env, condition: &str, value: &str) -> Outcome {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        let left: i64 = env.scalar(
            sqlx::query_scalar(&format!(
                "SELECT COUNT(*) FROM queue_jobs WHERE {condition} AND failed_at IS NULL"
            ))
            .bind(value.to_string()),
        )?;
        if left == 0 {
            let failed: Option<String> = env.scalar(
                sqlx::query_scalar(&format!(
                    "SELECT (SELECT COALESCE(last_error, 'no error') FROM queue_jobs \
                     WHERE {condition} AND failed_at IS NOT NULL LIMIT 1)"
                ))
                .bind(value.to_string()),
            )?;
            return match failed {
                Some(error) => Err(format!("a job where {condition} failed: {error}")),
                None => Ok(()),
            };
        }
        if std::time::Instant::now() > deadline {
            return Err(format!("queued jobs where {condition} did not run"));
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
}
