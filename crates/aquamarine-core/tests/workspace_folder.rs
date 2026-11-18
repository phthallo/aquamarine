// The workspace folder kept in step with the store, and Markdown import,
// against a folder in memory and a store whose server cannot be reached.
mod common;

use aquamarine_core::workspace_folder::files::{hash, title_from_path};
use aquamarine_core::workspace_folder::import::{
    self, Action, ImportError, ImportFile, Imported, Skip,
};
use aquamarine_core::workspace_folder::{self as wf, FolderError, Moved, Report};
use common::*;
use serde_json::{Value, json};

fn run(folder: &MemoryFolder, store: &TestStore) -> Report {
    block_on(wf::run(folder, store, &[])).unwrap()
}

fn index(folder: &MemoryFolder) -> Value {
    serde_json::from_str(&folder.get(".aquamarine/index.json").unwrap()).unwrap()
}

#[test]
fn the_index_hash_is_the_earlier_clients() {
    // djb2 with xor over UTF-16 units, in base 36, worked by hand.
    assert_eq!(hash(""), "45h");
    assert_eq!(hash("a"), "3t1g");
}

#[test]
fn notes_are_named_as_the_markdown_export_names_them() {
    let world = World::new();
    let store = world.store();
    let folder = MemoryFolder::default();
    folder.put(
        ".aquamarine/index.json",
        &json!({ "account": ACCOUNT, "pages": {}, "tasks": ["kept"] }).to_string(),
    );
    note(&store, "Plan", "one");
    note(&store, "plan", "two");
    note(&store, "a/b: c?", "three");
    note(&store, "  ", "four");
    note(&store, "..", "dots");
    let work = create(&store, "folder", None, "Work", "");
    create(&store, "page", Some(&work), "Child", "five");
    let tasks = create(&store, "folder", None, "Tasks", "");
    create(&store, "page", Some(&tasks), "Inbox", "not the task list");
    let section = create(&store, "section", None, "Areas", "");
    create(&store, "page", Some(&section), "Inside", "six");

    run(&folder, &store);

    // Which of "Plan" and "plan" is numbered follows the order of their ids.
    let mut paths: Vec<String> = folder.paths().iter().map(|p| p.to_lowercase()).collect();
    paths.sort();
    assert_eq!(
        paths,
        [
            "a-b- c-.md",
            "inside.md",
            "plan (2).md",
            "plan.md",
            "tasks/inbox (2).md",
            "untitled (2).md",
            "untitled.md",
            "work/child.md"
        ]
    );
    assert_eq!(
        folder.get("Inside.md").unwrap(),
        "---\nupdated: 2026-11-12\n---\nsix"
    );
    assert_eq!(index(&folder)["tasks"], json!(["kept"]));
    assert_eq!(title_from_path("Work/Plan (2).md"), "Plan");
}

#[test]
fn an_app_edit_writes_the_file_and_its_own_write_reads_back_as_no_edit() {
    let world = World::new();
    let store = world.store();
    let folder = MemoryFolder::default();
    let id = note(&store, "Plan", "---\ntags: [a]\n---\nfirst");
    run(&folder, &store);
    assert_eq!(folder.get("Plan.md").unwrap(), "---\ntags: [a]\n---\nfirst");

    edit_body(&store, &id, "---\ntags: [a]\n---\nsecond");
    let unsent = store.status().unsent;
    let report = run(&folder, &store);
    assert_eq!((report.written, report.updated), (1, 0));
    assert_eq!(
        folder.get("Plan.md").unwrap(),
        "---\ntags: [a]\n---\nsecond"
    );

    let writes = folder.writes.get();
    let report = run(&folder, &store);
    assert_eq!(report, Report::default());
    assert_eq!(folder.writes.get(), writes);
    assert_eq!(store.status().unsent, unsent);
}

#[test]
fn an_edited_file_replaces_the_body_and_is_not_written_back() {
    let world = World::new();
    let store = world.store();
    let folder = MemoryFolder::default();
    let id = note(&store, "Plan", "first");
    run(&folder, &store);

    folder.put("Plan.md", "edited on disk");
    let writes = folder.writes.get();
    let report = run(&folder, &store);
    assert_eq!((report.updated, report.written), (1, 0));
    assert_eq!(body(&store, &id), "edited on disk");
    assert_eq!(page(&store, &id).title(), Some("Plan"));

    let report = run(&folder, &store);
    assert_eq!(report, Report::default());
    // Only the index was written.
    assert_eq!(folder.writes.get(), writes + 1);
    assert_eq!(folder.get("Plan.md").unwrap(), "edited on disk");
}

#[test]
fn a_new_file_becomes_a_note_under_a_folder_page_for_its_directory() {
    let world = World::new();
    let store = world.store();
    let folder = MemoryFolder::default();
    folder.put("Projects/Idea (2).md", "no frontmatter");
    folder.put("Projects/.hidden.md", "hidden");
    folder.put("Projects/photo.png", "png");
    folder.put("Tasks/Inbox.md", "- [ ] a task");

    let report = run(&folder, &store);

    assert_eq!((report.created, report.folders, report.written), (1, 1, 0));
    let projects = &titled(&store, "Projects")[0];
    assert_eq!(projects.fields.kind, "folder");
    let idea = &titled(&store, "Idea")[0];
    assert_eq!(idea.fields.parent_id.as_deref(), Some(projects.id()));
    assert_eq!(idea.body(), Some("no frontmatter"));
    assert_eq!(
        folder.get("Projects/Idea (2).md").unwrap(),
        "no frontmatter"
    );
    assert_eq!(store.pages().len(), 2);
}

#[test]
fn a_folder_indexed_for_another_workspace_has_its_notes_adopted_as_new() {
    let world = World::new();
    let store = world.store();
    let folder = MemoryFolder::default();
    folder.put(
        ".aquamarine/index.json",
        &json!({ "account": "another", "pages": { "x": { "path": "Old.md", "hash": hash("old") } } })
            .to_string(),
    );
    folder.put("Old.md", "old");

    let report = run(&folder, &store);

    assert_eq!((report.created, report.archived), (1, 0));
    assert_eq!(index(&folder)["account"], json!(ACCOUNT));
}

#[test]
fn renaming_or_moving_a_file_renames_and_moves_its_note() {
    let world = World::new();
    let store = world.store();
    let folder = MemoryFolder::default();
    let plan = note(&store, "Plan", "---\nx: 1\n---\nplan");
    let other = note(&store, "Other", "see [[Plan]]");
    let ideas = note(&store, "Ideas", "---\nx: 1\n---\nideas");
    run(&folder, &store);

    // Seen by the watcher, and edited after the move.
    folder.delete("Plan.md");
    folder.put("Work/Roadmap.md", "---\nx: 1\n---\nplan, edited");
    // Not seen: found by its text.
    folder.delete("Ideas.md");
    folder.put("Thoughts.md", "---\nx: 1\n---\nideas");
    let moved = [Moved {
        from: "Plan.md".into(),
        to: "Work/Roadmap.md".into(),
    }];
    let report = block_on(wf::run(&folder, &store, &moved)).unwrap();

    assert_eq!((report.renamed, report.created, report.archived), (2, 0, 0));
    let plan = page(&store, &plan);
    assert_eq!(plan.title(), Some("Roadmap"));
    assert_eq!(plan.body(), Some("---\nx: 1\n---\nplan, edited"));
    let work = &titled(&store, "Work")[0];
    assert_eq!(plan.fields.parent_id.as_deref(), Some(work.id()));
    assert_eq!(page(&store, &ideas).title(), Some("Thoughts"));
    assert_eq!(body(&store, &other), "see [[Roadmap]]");
    assert_eq!(
        folder.get("Other.md").unwrap(),
        "---\nupdated: 2026-11-12\n---\nsee [[Roadmap]]"
    );
    let mut paths = folder.paths();
    paths.sort();
    assert_eq!(paths, ["Other.md", "Thoughts.md", "Work/Roadmap.md"]);
}

#[test]
fn deleting_a_file_puts_its_note_in_the_trash() {
    let world = World::new();
    let store = world.store();
    let folder = MemoryFolder::default();
    let plan = note(&store, "Plan", "plan");
    note(&store, "Other", "other");
    run(&folder, &store);

    folder.delete("Plan.md");
    let report = run(&folder, &store);

    assert_eq!(report.archived, 1);
    let plan = page(&store, &plan);
    assert!(plan.fields.archived_at.is_some());
    assert_eq!(plan.body(), Some("plan"));
    assert_eq!(folder.paths(), ["Other.md"]);
    assert!(index(&folder)["pages"][plan.id()].is_null());
}

#[test]
fn a_folder_with_every_note_file_gone_changes_nothing() {
    let world = World::new();
    let store = world.store();
    let folder = MemoryFolder::default();
    let plan = note(&store, "Plan", "plan");
    run(&folder, &store);

    folder.delete("Plan.md");
    let failed = block_on(wf::run(&folder, &store, &[]));

    assert!(matches!(failed, Err(FolderError(_))));
    assert!(page(&store, &plan).fields.archived_at.is_none());
}

#[test]
fn a_note_and_its_file_both_edited_keep_the_app_text_as_a_conflict_copy() {
    let world = World::new();
    let store = world.store();
    let folder = MemoryFolder::default();
    let id = note(&store, "Plan", "---\nx: 1\n---\nfirst");
    run(&folder, &store);

    edit_body(&store, &id, "edited in the app");
    folder.put("Plan.md", "edited on disk");
    let report = run(&folder, &store);

    assert_eq!(report.conflicts.len(), 1);
    let conflict = &report.conflicts[0];
    assert_eq!(conflict.title, "Plan (conflict copy)");
    assert_eq!(store.server_id(&conflict.page_id), store.server_id(&id));
    assert_eq!(body(&store, &id), "edited on disk");
    assert_eq!(body(&store, &conflict.copy_id), "edited in the app");
    assert!(
        folder
            .get("Plan (conflict copy).md")
            .unwrap()
            .ends_with("edited in the app")
    );
    assert_eq!(folder.get("Plan.md").unwrap(), "edited on disk");
}

fn file(path: &str, text: &str) -> ImportFile {
    ImportFile {
        path: path.into(),
        bytes: text.as_bytes().to_vec(),
    }
}

#[test]
fn import_shows_what_it_will_do_and_writes_only_when_applied() {
    let world = World::new();
    let store = world.store();
    let work = create(&store, "folder", None, "Work", "");
    let plan = create(&store, "page", Some(&work), "Plan", "old");
    note(&store, "Same", "same");
    let unsent = store.status().unsent;

    let files = vec![
        file("Work/plan.md", "new"),
        file("Same.md", "same"),
        file("New/Idea.md", "idea"),
        file("pic.png", "png"),
        file(".obsidian/x.md", "x"),
        ImportFile {
            path: "Bad.md".into(),
            bytes: vec![0xff, 0xfe],
        },
        file("Dup.md", "first"),
        file("dup.md", "second"),
    ];
    let plan_made = block_on(import::preview(&store, files)).unwrap();

    let actions: Vec<&Action> = plan_made.items.iter().map(|i| &i.action).collect();
    assert_eq!(
        actions,
        [
            &Action::Overwrite {
                page_id: plan.clone(),
                title: "plan".into(),
                body: "new".into(),
                base: "old".into()
            },
            &Action::Skip(Skip::Unchanged),
            &Action::Create {
                folders: vec!["New".into()],
                title: "Idea".into(),
                body: "idea".into()
            },
            &Action::Skip(Skip::NotNote),
            &Action::Skip(Skip::NotNote),
            &Action::Skip(Skip::NotText),
            &Action::Skip(Skip::Replaced),
            &Action::Create {
                folders: vec![],
                title: "dup".into(),
                body: "second".into()
            },
        ]
    );
    assert_eq!(store.status().unsent, unsent);
    assert_eq!(body(&store, &plan), "old");

    let done = import::apply(&store, plan_made);

    assert_eq!(
        done,
        Imported {
            created: 2,
            updated: 1,
            folders: 1
        }
    );
    assert_eq!(body(&store, &plan), "new");
    let new = &titled(&store, "New")[0];
    assert_eq!(
        titled(&store, "Idea")[0].fields.parent_id.as_deref(),
        Some(new.id())
    );
    assert_eq!(titled(&store, "dup")[0].body(), Some("second"));
}

#[test]
fn import_refuses_without_the_key_or_with_too_many_files() {
    let world = World::new();
    let store = world.store();
    let many = (0..5001).map(|i| file(&format!("{i}.md"), "x")).collect();
    assert_eq!(
        block_on(import::preview(&store, many)),
        Err(ImportError::TooManyFiles)
    );

    world.keys.sealed_without_key.set(true);
    assert_eq!(
        block_on(import::preview(&store, vec![file("A.md", "a")])),
        Err(ImportError::NoKey)
    );
}
