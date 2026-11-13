//! The Data tab and the Workspace tab's folder row against a fake server
//! and a fake file dialog: an import's plan shows before anything is sent,
//! the exports land where the save dialog says, the workspace folder is
//! written, refused when another workspace has it, and stopped, and
//! renders.

mod common;

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::rc::Rc;

use aquamarine_app::{App, DataState, FolderState, SettingsNote, ShellState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State, Viewport};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::{ComponentHandle, Model};

use common::{FakeServer, TempDir, match_references, page, signed_in_with, wait_until};

/// Tall enough to show the Workspace tab down to the folder row.
const PHONE_TALL: Viewport = Viewport {
    name: "phone-tall",
    width: 390,
    height: 1400,
};

/// The Workspace tab's button, apart from the sidebar's "New folder".
const NEW_FOLDER: &str = "Make a workspace folder named after the workspace";

fn server() -> FakeServer {
    FakeServer {
        pages: Some(json!([
            page("n1", "page", "Garden plan", None, 0),
            page("n2", "page", "Seeds", None, 1),
        ])),
        bodies: [
            ("n1".to_string(), "Beds by the fence.".to_string()),
            ("n2".to_string(), "Tomatoes and beans.".to_string()),
        ]
        .into(),
        ..FakeServer::default()
    }
}

fn opened(dir: &TempDir, server: FakeServer, route: &str) -> (Rc<FakeServer>, Live<App>) {
    let server = Rc::new(server);
    let app = signed_in_with(dir, Os::Linux, server.clone());
    app.component
        .window
        .global::<ShellState>()
        .invoke_go(route.into());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (server, app)
}

/// Presses the shown button labelled `label`, with `description` if given.
fn press(app: &Live<App>, label: &str, description: Option<&str>) {
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(&app.component.window, label)
        .find(|e| {
            e.accessible_role() == Some(AccessibleRole::Button)
                && e.size().height > 0.0
                && description.is_none_or(|d| e.accessible_description().as_deref() == Some(d))
        })
        .unwrap_or_else(|| panic!("no {label:?} button"))
        .invoke_accessible_default_action();
}

fn note(app: &Live<App>) -> String {
    app.component
        .window
        .global::<SettingsNote>()
        .get_message()
        .into()
}

fn wait_for_note(app: &Live<App>, wanted: &str) {
    wait_until(&format!("the note {wanted:?}"), || note(app) == wanted);
}

/// A zip at `path` holding `files`.
fn zip(path: &Path, files: &[(&str, &[u8])]) {
    let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
    for (name, bytes) in files {
        zip.start_file(*name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap();
}

fn plan_rows(app: &Live<App>) -> Vec<Vec<String>> {
    let plan = app.component.window.global::<DataState>().get_plan();
    plan.iter()
        .map(|row| row.iter().map(String::from).collect())
        .collect()
}

/// A zip with one new note in a folder, one changed, one unchanged, one too
/// large and a picture; the plan lists the notes only.
fn import_zip(dir: &Path) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    let path = dir.join("notes.zip");
    let large = vec![b'a'; 2 * 1024 * 1024 + 1];
    zip(
        &path,
        &[
            ("Garden plan.md", b"Beds by the shed."),
            ("Seeds.md", b"Tomatoes and beans."),
            ("Kitchen/Bread.md", b"Flour, water, salt."),
            ("Huge.md", &large),
            ("photo.png", b"\x89PNG"),
        ],
    );
    path
}

#[test]
fn an_import_shows_its_plan_before_anything_is_sent() {
    let dir = TempDir::new("settings-data-import");
    let mut fake = server();
    fake.answers = vec![
        (
            Method::Post,
            "/pages".to_string(),
            201,
            json!(page("k1", "folder", "Kitchen", None, 2)),
        ),
        (
            Method::Post,
            "/pages".to_string(),
            201,
            json!(page("b1", "page", "Bread", Some("k1"), 0)),
        ),
        (
            Method::Patch,
            "/pages/n1".to_string(),
            200,
            json!(page("n1", "page", "Garden plan", None, 0)),
        ),
    ]
    .into();
    let (server, app) = opened(&dir, fake, "settings/data");
    *server.picked_files.borrow_mut() = vec![import_zip(&dir.0.join("picked"))];

    press(&app, "Choose files", None);
    wait_until("the plan", || !plan_rows(&app).is_empty());
    let g = app.component.window.global::<DataState>();
    assert_eq!(
        plan_rows(&app),
        [
            ["Garden plan.md", "Replaces the note's text"],
            ["Seeds.md", "Unchanged"],
            ["Kitchen/Bread.md", "New note"],
            ["Huge.md", "Skipped: over 2 MB"],
        ]
        .map(|r| r.map(String::from).to_vec())
        .to_vec()
    );
    assert_eq!(
        g.get_summary(),
        "1 new note, 1 overwritten, 1 unchanged, 1 skipped."
    );
    assert_eq!(g.get_overwrites(), 1);
    let writes = |server: &FakeServer| {
        server
            .log
            .borrow()
            .iter()
            .filter(|(m, p, _)| *m != Method::Get && p.starts_with("/pages"))
            .count()
    };
    assert_eq!(writes(&server), 0, "the plan sent a write");

    press(&app, "Import", None);
    wait_for_note(&app, "1 page added, 1 updated, 1 skipped as too large.");
    let log = server.log.borrow();
    let bodies: Vec<&str> = log
        .iter()
        .filter(|(m, p, _)| *m != Method::Get && p.starts_with("/pages"))
        .map(|(_, _, body)| body.as_str())
        .collect();
    assert_eq!(bodies.len(), 3, "{bodies:#?}");
    assert!(bodies.iter().any(|b| b.contains("Beds by the shed.")));
    assert!(bodies.iter().any(|b| b.contains("Flour, water, salt.")));
    assert!(!g.get_sending());
}

#[test]
fn a_file_that_is_not_a_zip_is_refused() {
    let dir = TempDir::new("settings-data-not-zip");
    let (server, app) = opened(&dir, server(), "settings/data");
    std::fs::create_dir_all(&dir.0).unwrap();
    let path = dir.0.join("notes.zip");
    std::fs::write(&path, "not a zip").unwrap();
    *server.picked_files.borrow_mut() = vec![path];

    press(&app, "Choose files", None);
    wait_for_note(&app, "That file is not a zip archive.");
    assert!(plan_rows(&app).is_empty());
}

#[test]
fn chosen_files_without_notes_are_reported() {
    let dir = TempDir::new("settings-data-no-notes");
    let (server, app) = opened(&dir, server(), "settings/data");
    let path = dir.0.join("picked.zip");
    std::fs::create_dir_all(&dir.0).unwrap();
    zip(&path, &[("photo.png", b"\x89PNG")]);
    *server.picked_files.borrow_mut() = vec![path];

    press(&app, "Choose files", None);
    wait_for_note(&app, "No Markdown notes found.");
}

#[test]
fn the_exports_are_saved_where_the_dialog_says() {
    let dir = TempDir::new("settings-data-export");
    let mut fake = server();
    let export = json!({ "account": { "name": "Home" }, "pages": [] });
    fake.answers = vec![(
        Method::Get,
        "/settings/export".to_string(),
        200,
        export.clone(),
    )]
    .into();
    let (server, app) = opened(&dir, fake, "settings/data");
    let date = chrono::Local::now().date_naive();

    let json_path = dir.0.join("saved.json");
    *server.save_to.borrow_mut() = Some(json_path.clone());
    press(&app, "Download", Some("Everything as JSON"));
    wait_for_note(&app, "Saved saved.json");
    let saved: Value = serde_json::from_str(&std::fs::read_to_string(&json_path).unwrap()).unwrap();
    assert_eq!(saved, export);

    let zip_path = dir.0.join("saved.zip");
    *server.save_to.borrow_mut() = Some(zip_path.clone());
    press(&app, "Download", Some("Pages as Markdown"));
    wait_for_note(&app, "Saved saved.zip");
    assert_eq!(
        *server.dialogs.borrow(),
        [
            format!("Save export: aquamarine-home-{date}.json"),
            format!("Save export: home-notes-{date}.zip"),
        ]
    );
    let mut archive = zip::ZipArchive::new(std::fs::File::open(&zip_path).unwrap()).unwrap();
    let mut names: Vec<String> = archive
        .file_names()
        .map(|name| name.unwrap().into_owned())
        .collect();
    names.sort();
    assert_eq!(names, ["Garden plan.md", "Seeds.md"]);
    let mut text = String::new();
    archive
        .by_name("Garden plan.md")
        .unwrap()
        .read_to_string(&mut text)
        .unwrap();
    assert!(text.contains("Beds by the fence."), "{text}");
}

#[test]
fn the_workspace_folder_is_written_refused_for_another_workspace_and_stopped() {
    let dir = TempDir::new("settings-data-folder");
    let taken = dir.0.join("Work notes");
    std::fs::create_dir_all(&dir.0).unwrap();
    std::fs::write(
        dir.0.join("workspace_folders.json"),
        json!({ "a2": { "path": taken, "name": "Work" } }).to_string(),
    )
    .unwrap();
    let (server, app) = opened(&dir, server(), "settings/workspace");
    let g = app.component.window.global::<FolderState>();
    assert!(g.get_shown() && !g.get_has_folder());

    *server.picked_folder.borrow_mut() = Some(taken.clone());
    press(&app, "Use existing folder", None);
    wait_for_note(
        &app,
        "That folder belongs to Work. Each workspace needs its own folder.",
    );
    assert!(!g.get_has_folder());

    *server.picked_folder.borrow_mut() = Some(dir.0.join("picked"));
    press(&app, "New folder", Some(NEW_FOLDER));
    let folder = dir.0.join("picked/Home");
    wait_until("the notes written", || {
        folder.join("Garden plan.md").exists() && folder.join("Seeds.md").exists()
    });
    let text = std::fs::read_to_string(folder.join("Garden plan.md")).unwrap();
    assert!(text.contains("Beds by the fence."), "{text}");
    wait_until("the status", || g.get_status() == "Mirrored just now");
    assert!(g.get_has_folder());
    assert!(g.get_path().ends_with("picked/Home"), "{}", g.get_path());

    press(&app, "Stop", None);
    assert!(!g.get_has_folder());
    assert!(
        folder.join("Garden plan.md").exists(),
        "stopping removed files"
    );
    assert_eq!(
        *server.dialogs.borrow(),
        [
            "Choose the workspace folder",
            "Choose where to make the workspace folder",
        ]
    );
}

/// The Data tab, the import plan and the folder row, at desktop and phone
/// sizes.
#[test]
fn renders_match_the_references() {
    let dir = TempDir::new("settings-data-render");
    let mut fake = server();
    fake.answers = vec![(
        Method::Get,
        "/publishing_domains".to_string(),
        200,
        json!([]),
    )]
    .into();
    let (server, app) = opened(&dir, fake, "settings/data");
    let data_desktop = app.render(State::Default, DESKTOP, 1.0).unwrap();
    let data_phone = app.render(State::Default, PHONE, 1.0).unwrap();

    *server.picked_files.borrow_mut() = vec![import_zip(&dir.0.join("picked"))];
    press(&app, "Choose files", None);
    wait_until("the plan", || !plan_rows(&app).is_empty());
    let plan_desktop = app.render(State::Default, DESKTOP, 1.0).unwrap();
    let plan_phone = app.render(State::Default, PHONE, 1.0).unwrap();
    press(&app, "Cancel", None);

    // A fixed path, so the row reads the same on every machine.
    let folder = PathBuf::from("/tmp/aquamarine-settings-data-render/Home");
    let _ = std::fs::remove_dir_all(&folder);
    *server.picked_folder.borrow_mut() = folder.parent().map(Path::to_path_buf);
    app.component
        .window
        .global::<ShellState>()
        .invoke_go("settings/workspace".into());
    press(&app, "New folder", Some(NEW_FOLDER));
    let g = app.component.window.global::<FolderState>();
    wait_until("the status", || g.get_status() == "Mirrored just now");
    let folder_desktop = app.render(State::Default, DESKTOP, 1.0).unwrap();
    let folder_phone = app.render(State::Default, PHONE_TALL, 1.0).unwrap();
    let _ = std::fs::remove_dir_all(folder.parent().unwrap());

    match_references(
        "settings-data-references",
        &[
            ("settings-data-desktop", data_desktop),
            ("settings-data-phone", data_phone),
            ("settings-data-import-desktop", plan_desktop),
            ("settings-data-import-phone", plan_phone),
            ("settings-folder-desktop", folder_desktop),
            ("settings-folder-phone", folder_phone),
        ],
    );
}
