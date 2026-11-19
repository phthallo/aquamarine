// Links between notes worked out on this device, and renames that carry
// them along.
mod common;

use std::slice;

use aquamarine_core::links::{self, CoreKind, CoreRef, LinkIndex, Renamed};
use aquamarine_core::store::{PageAction, Write};
use common::*;

fn index(store: &TestStore) -> LinkIndex {
    LinkIndex::new(&store.pages())
}

#[test]
fn links_go_to_a_title_before_an_alias_without_regard_to_case() {
    let world = World::new();
    let store = world.store();
    let from = note(
        &store,
        "From",
        "see [[project x]], [[Alias B|b]] and [[Gone]]",
    );
    let x = note(&store, "Project X", "");
    let aliased = note(&store, "B", "---\naliases: [\"Alias B\", Project X]\n---\n");
    let trashed = note(&store, "Alias B", "");
    store.write(Write::Page {
        id: trashed.clone(),
        action: PageAction::Archive {
            confirm_takedown: false,
        },
    });

    let index = index(&store);

    assert_eq!(index.resolve("PROJECT x "), Some(x.as_str()));
    assert_eq!(index.resolve("alias b"), Some(aliased.as_str()));
    assert_eq!(index.backlinks(&x), slice::from_ref(&from));
    assert_eq!(index.backlinks(&aliased), slice::from_ref(&from));
    assert!(index.backlinks(&trashed).is_empty());
    let targets: Vec<Option<String>> = index
        .outgoing(&from)
        .into_iter()
        .map(|o| o.target)
        .collect();
    assert_eq!(targets, [Some(x), Some(aliased), None]);
}

#[test]
fn an_unresolved_link_resolves_when_its_note_appears() {
    let world = World::new();
    let store = world.store();
    let from = note(&store, "From", "[[Later]]");
    let mut index = index(&store);
    store.take_events();
    assert_eq!(index.unresolved().get("later"), Some(&vec![from.clone()]));

    let later = note(&store, "Later", "");
    index.apply(&store, &store.take_events());

    assert_eq!(index.resolve("later"), Some(later.as_str()));
    assert_eq!(index.backlinks(&later), [from]);
    assert!(index.unresolved().is_empty());
}

#[test]
fn renaming_a_note_rewrites_links_to_it_outside_code() {
    let world = World::new();
    let store = world.store();
    let plan = note(&store, "Plan", "---\naliases: P\n---\n");
    let a = note(
        &store,
        "A",
        "[[Plan]] and `[[Plan]]`\n\n```\n[[Plan]]\n```\n",
    );
    let b = note(&store, "B", "[[plan#Goals|the plan]]");
    let c = note(&store, "C", "[[P]]");

    let renamed = block_on(links::rename_note(
        &store,
        &index(&store),
        &plan,
        " Roadmap ",
    ));

    assert_eq!(
        renamed,
        Renamed {
            changed: 2,
            skipped: 0
        }
    );
    assert_eq!(page(&store, &plan).title(), Some("Roadmap"));
    assert_eq!(
        body(&store, &a),
        "[[Roadmap]] and `[[Plan]]`\n\n```\n[[Plan]]\n```\n"
    );
    assert_eq!(body(&store, &b), "[[Roadmap#Goals|the plan]]");
    assert_eq!(body(&store, &c), "[[P]]");

    let renamed = block_on(links::rename_note(&store, &index(&store), &plan, "Q|R"));
    assert_eq!(
        renamed,
        Renamed {
            changed: 0,
            skipped: 2
        }
    );
    assert_eq!(page(&store, &plan).title(), Some("Q|R"));
    assert_eq!(body(&store, &b), "[[Roadmap#Goals|the plan]]");
}

#[test]
fn a_reference_shows_the_current_title_and_keeps_its_saved_label() {
    let world = World::new();
    let store = world.store();
    let target = note(&store, "Old name", "");
    let r = CoreRef {
        kind: CoreKind::Note,
        id: target.clone(),
    }
    .to_string();
    let saved = format!("[Old name](aquamarine:{r}) and `[x](aquamarine:{r}x)`");
    let from = note(&store, "From", &saved);

    block_on(links::rename_note(
        &store,
        &index(&store),
        &target,
        "New name",
    ));

    assert_eq!(
        links::references_in(&body(&store, &from)),
        slice::from_ref(&r)
    );
    assert_eq!(index(&store).notes_referencing(&r), slice::from_ref(&from));
    let parsed = CoreRef::parse(&r).unwrap();
    assert_eq!(
        links::core_label(&store, &parsed).as_deref(),
        Some("New name")
    );
    assert_eq!(body(&store, &from), saved);
}
