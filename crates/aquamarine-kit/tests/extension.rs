//! The extension vocabulary's validation and the slot registry.

use aquamarine_kit::extension::{
    Contribution, MAX_DEPTH, MAX_NODES, Node, Problem, Slot, SlotError, Slots,
};
use aquamarine_kit::shortcuts::{BindError, Os, Owner, Registry, ScopeId, Shortcut};

const SAMPLE: &str = include_str!("fixtures/extension-sample.json");

#[test]
fn the_sample_tree_is_valid_and_uses_every_node() {
    let tree = Node::from_json(SAMPLE).unwrap();
    let mut kinds = Vec::new();
    let mut stack = vec![&tree];
    while let Some(node) = stack.pop() {
        kinds.push(node.kind());
        stack.extend(node.children());
    }
    for kind in aquamarine_kit::extension::KINDS {
        assert!(kinds.contains(kind), "the sample has no {kind}");
    }
}

#[test]
fn invalid_trees_are_rejected_at_the_path_of_the_problem() {
    let wrap = |child: &str| {
        format!(r#"{{ "stack": {{ "children": [{{ "heading": {{ "text": "A" }} }}, {child}] }} }}"#)
    };
    type Case = (String, &'static str, fn(&Problem) -> bool);
    let cases: Vec<Case> = vec![
        (
            wrap(r#"{ "marquee": { "text": "Hi" } }"#),
            "/stack/children/1/marquee",
            |p| matches!(p, Problem::UnknownNode(k) if k == "marquee"),
        ),
        (
            wrap(r#"{ "button": { "label": "Save", "action": "save", "color": "red" } }"#),
            "/stack/children/1/button/color",
            |p| matches!(p, Problem::UnknownProp { prop, .. } if prop == "color"),
        ),
        (
            wrap(r#"{ "button": { "label": "Save", "action": "save", "variant": "huge" } }"#),
            "/stack/children/1/button/variant",
            |p| matches!(p, Problem::BadChoice { value, .. } if value == "huge"),
        ),
        (
            wrap(r#"{ "button": { "label": 3, "action": "save" } }"#),
            "/stack/children/1/button/label",
            |p| matches!(p, Problem::WrongType { .. }),
        ),
        (
            wrap(r#"{ "button": { "label": "Save" } }"#),
            "/stack/children/1/button/action",
            |p| matches!(p, Problem::Missing),
        ),
        (
            wrap(r#"{ "button": { "label": "Save", "action": "Save Now" } }"#),
            "/stack/children/1/button/action",
            |p| matches!(p, Problem::BadAction),
        ),
        (
            wrap(r#"{ "badge": { "label": "  " } }"#),
            "/stack/children/1/badge/label",
            |p| matches!(p, Problem::Empty),
        ),
        (
            wrap(r#"{ "heading": { "text": "A", "level": 7 } }"#),
            "/stack/children/1/heading/level",
            |p| matches!(p, Problem::OutOfRange { .. }),
        ),
        (
            wrap(r#"{ "button": { "label": "A", "action": "a" }, "badge": { "label": "B" } }"#),
            "/stack/children/1",
            |p| matches!(p, Problem::NotANode),
        ),
        (
            wrap(
                r#"{ "table": { "label": "T", "columns": [{ "title": "A" }, { "title": "B" }], "rows": [["1", "2"], ["3"]] } }"#,
            ),
            "/stack/children/1/table/rows/1",
            |p| matches!(p, Problem::RowLength { expected: 2 }),
        ),
        (
            wrap(
                r#"{ "select": { "label": "Shelf", "options": [{ "value": "a", "label": "A" }], "value": "b" } }"#,
            ),
            "/stack/children/1/select/value",
            |p| matches!(p, Problem::BadChoice { value, .. } if value == "b"),
        ),
        (
            wrap(r#"{ "date-field": { "label": "Due", "value": "2026-02-30" } }"#),
            "/stack/children/1/date-field/value",
            |p| matches!(p, Problem::BadDate),
        ),
        (
            wrap(
                r#"{ "form": { "label": "F", "action": "f", "children": [{ "checkbox": { "label": "On" } }] } }"#,
            ),
            "/stack/children/1/form/children/0/checkbox",
            |p| matches!(p, Problem::NeedsName),
        ),
        (
            wrap(
                r#"{ "form": { "label": "F", "action": "f", "children": [{ "checkbox": { "name": "a", "label": "A" } }, { "switch": { "name": "a", "label": "B" } }] } }"#,
            ),
            "/stack/children/1/form/children/1/switch/name",
            |p| matches!(p, Problem::DuplicateName(n) if n == "a"),
        ),
        (
            wrap(
                r#"{ "form": { "label": "F", "action": "f", "children": [{ "form": { "label": "G", "action": "g" } }] } }"#,
            ),
            "/stack/children/1/form/children/0/form",
            |p| matches!(p, Problem::NestedForm),
        ),
        (
            wrap(
                r#"{ "row": { "children": [{ "badge": { "label": "B" } }, { "text-area": { "label": "Notes" } }] } }"#,
            ),
            "/stack/children/1/row/children/1/text-area",
            |p| matches!(p, Problem::NotInline),
        ),
        (
            wrap(r#"{ "list": { "label": "L", "items": [{ "title": "A", "style": "bold" }] } }"#),
            "/stack/children/1/list/items/0/style",
            |p| matches!(p, Problem::UnknownProp { .. }),
        ),
        (r#"{ "stack": { "children": [ }"#.to_string(), "", |p| {
            matches!(p, Problem::Json(_))
        }),
    ];
    for (json, path, problem) in cases {
        let error = Node::from_json(&json).expect_err(&json);
        assert_eq!(error.path, path, "{json}");
        assert!(problem(&error.problem), "{json}: {error}");
    }
}

#[test]
fn trees_past_the_depth_and_node_limits_are_rejected() {
    let nested = |depth: usize| {
        let mut json = r#"{ "separator": {} }"#.to_string();
        for _ in 1..depth {
            json = format!(r#"{{ "stack": {{ "children": [{json}] }} }}"#);
        }
        json
    };
    assert!(Node::from_json(&nested(MAX_DEPTH)).is_ok());
    let error = Node::from_json(&nested(MAX_DEPTH + 1)).unwrap_err();
    assert!(matches!(error.problem, Problem::TooDeep { .. }), "{error}");
    assert_eq!(error.path.matches("/children/").count(), MAX_DEPTH);

    let wide = |nodes: usize| {
        let children = vec![r#"{ "separator": {} }"#; nodes - 1].join(",");
        format!(r#"{{ "stack": {{ "children": [{children}] }} }}"#)
    };
    assert!(Node::from_json(&wide(MAX_NODES)).is_ok());
    let error = Node::from_json(&wide(MAX_NODES + 1)).unwrap_err();
    assert!(
        matches!(error.problem, Problem::TooManyNodes { .. }),
        "{error}"
    );
}

fn command(id: &str, shortcut: Option<&str>) -> Contribution {
    Contribution {
        slot: Slot::PaletteCommand,
        id: id.to_string(),
        label: format!("Run {id}"),
        shortcut: shortcut.map(|s| Shortcut::parse(s).unwrap()),
        tree: None,
    }
}

fn panel(slot: Slot, id: &str) -> Contribution {
    Contribution {
        slot,
        id: id.to_string(),
        label: format!("Show {id}"),
        shortcut: None,
        tree: Some(Node::from_json(r#"{ "text": { "text": "Hello" } }"#).unwrap()),
    }
}

fn extension_bindings(registry: &Registry, extension: &str) -> usize {
    let owner = Owner::Extension(extension.to_string());
    registry
        .bindings()
        .iter()
        .filter(|b| b.owner == owner)
        .count()
}

#[test]
fn unregistering_an_extension_removes_all_its_contributions_and_shortcuts() {
    let registry = Registry::new(Os::Linux);
    let mut slots = Slots::new(registry.clone(), |_| {});
    slots
        .register("books", command("add-book", Some("Primary+Shift+B")))
        .unwrap();
    slots.register("books", panel(Slot::Tile, "shelf")).unwrap();
    slots
        .register("books", panel(Slot::SettingsPanel, "options"))
        .unwrap();
    slots
        .register("weather", panel(Slot::Tile, "forecast"))
        .unwrap();
    assert_eq!(extension_bindings(&registry, "books"), 1);

    slots.unregister("books");

    assert_eq!(extension_bindings(&registry, "books"), 0);
    assert_eq!(slots.entries(Slot::PaletteCommand).count(), 0);
    assert_eq!(slots.entries(Slot::SettingsPanel).count(), 0);
    let tiles: Vec<_> = slots
        .entries(Slot::Tile)
        .map(|e| e.extension.as_str())
        .collect();
    assert_eq!(tiles, ["weather"]);
    // The id is free again.
    slots
        .register("books", command("add-book", Some("Primary+Shift+B")))
        .unwrap();
}

#[test]
fn an_extension_shortcut_that_clashes_with_a_built_in_is_refused() {
    let registry = Registry::new(Os::Linux);
    let _sync = registry
        .bind_default(ScopeId::GLOBAL, "sync.now", || {})
        .unwrap();
    let mut slots = Slots::new(registry.clone(), |_| {});

    let error = slots
        .register("books", command("refresh", Some("Primary+R")))
        .unwrap_err();

    let SlotError::Shortcut(error) = error else {
        panic!("expected a shortcut error, got {error:?}");
    };
    let built_in = match &error {
        BindError::Reserved { reserved, .. } => reserved.to_string(),
        BindError::Conflict(c) => c.bound_action.clone(),
        other => panic!("expected a clash, got {other:?}"),
    };
    assert!(built_in.contains("sync.now"), "{error}");
    assert_eq!(slots.entries(Slot::PaletteCommand).count(), 0);
    assert_eq!(extension_bindings(&registry, "books"), 0);
}
