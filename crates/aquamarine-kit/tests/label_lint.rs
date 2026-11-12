// build.rs runs the directory scan; this test uses only the parsing half.
#[allow(dead_code)]
#[path = "../lint/labels.rs"]
mod labels;

const KIT: &str = r#"
export component Switch {
    in property <string> label;
    in-out property <bool> checked;
}
export component Plain {
    in property <string> text;
}
export component Actions {
    in property <string> label: "Form actions";
}
export component Card {
    in property <string> title;
}
export component Chart {
    in property <string> label;
    in property <string> summary;
}
export component CardButton inherits Card {
    accessible-role: button;
}
export component Inbox inherits Card {
    title: "Inbox";
}
"#;

#[test]
fn a_kit_component_without_a_label_fails_the_lint() {
    let labelled = labels::labelled_components(KIT, "kit.slint");
    let names: Vec<_> = labelled
        .iter()
        .map(|(c, p)| (c.as_str(), p.as_str()))
        .collect();
    assert_eq!(
        names,
        [
            ("Switch", "label"),
            ("Card", "title"),
            ("Chart", "label"),
            ("Chart", "summary"),
            ("CardButton", "title"),
        ]
    );
    assert!(labels::unlabelled(KIT, "kit.slint", &labelled).is_empty());

    let screen = r#"
import { Switch, Plain, Actions, Card, Chart, CardButton, Inbox } from "kit.slint";
export component Screen {
    Switch { checked: true; }
    Switch { label: ""; }
    Switch { label: "Dark mode"; }
    Switch { label <=> root.name; }
    Plain { }
    Actions { }
    Card { label: "Recent"; }
    Card { title: "Recent"; }
    Chart { label: "Tasks done"; }
    Chart { label: "Tasks done"; summary: "Highest on Tuesday"; }
    CardButton { }
    Inbox { }
    in-out property <string> name;
}
"#;
    let errors = labels::unlabelled(screen, "screen.slint", &labelled);
    assert_eq!(
        errors,
        [
            "screen.slint:4: Switch needs a non-empty `label`",
            "screen.slint:5: Switch needs a non-empty `label`",
            "screen.slint:10: Card needs a non-empty `title`",
            "screen.slint:12: Chart needs a non-empty `summary`",
            "screen.slint:14: CardButton needs a non-empty `title`",
        ]
    );
}
