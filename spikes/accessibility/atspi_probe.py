#!/usr/bin/env python3
"""Inspect the spike's AT-SPI tree, the way Orca sees it.

Needs org.a11y.Status IsEnabled = true on the session bus, otherwise
AccessKit does not publish a tree.

  atspi_probe.py dump            print the tree with roles, states, text, values
  atspi_probe.py focused         print the focused object
  atspi_probe.py click NAME      run the default action of the object named NAME
  atspi_probe.py settext NAME T  set the editable text of the object named NAME
"""
import sys
import warnings

import gi

warnings.simplefilter("ignore", DeprecationWarning)

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi  # noqa: E402

WINDOW_TITLE = "Aquamarine a11y spike"
STATES = [
    "focused", "focusable", "enabled", "sensitive", "checked", "checkable",
    "selected", "selectable", "modal", "editable", "showing", "visible",
    "active", "multi_line", "single_line", "read_only",
]


def find_app():
    desktop = Atspi.get_desktop(0)
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if app is None:
            continue
        for j in range(app.get_child_count()):
            win = app.get_child_at_index(j)
            if win is not None and win.get_name() == WINDOW_TITLE:
                return app
    sys.exit("spike window not found in the AT-SPI tree")


def walk(obj, depth=0, path="0"):
    yield obj, depth, path
    for i in range(obj.get_child_count()):
        child = obj.get_child_at_index(i)
        if child is not None:
            yield from walk(child, depth + 1, f"{path}.{i}")


def describe(obj):
    parts = [f"role={obj.get_role_name()!r}", f"name={obj.get_name()!r}"]
    desc = obj.get_description()
    if desc:
        parts.append(f"desc={desc!r}")
    state_set = obj.get_state_set()
    on = [s for s in STATES if state_set.contains(getattr(Atspi.StateType, s.upper()))]
    parts.append("states=[" + ",".join(on) + "]")
    text = obj.get_text_iface()
    if text is not None:
        parts.append(f"text={Atspi.Text.get_text(text, 0, Atspi.Text.get_character_count(text))!r}")
    value = obj.get_value_iface()
    if value is not None:
        parts.append(f"value={Atspi.Value.get_current_value(value)}")
    attrs = obj.get_attributes() or {}
    if attrs:
        parts.append(f"attrs={dict(attrs)}")
    action = obj.get_action_iface()
    if action is not None:
        names = [Atspi.Action.get_action_name(action, i) for i in range(Atspi.Action.get_n_actions(action))]
        parts.append(f"actions={names}")
    sel = obj.get_selection_iface()
    if sel is not None:
        parts.append(f"n_selected={Atspi.Selection.get_n_selected_children(sel)}")
    parts.append(f"children={obj.get_child_count()} index={obj.get_index_in_parent()}")
    return " ".join(parts)


def by_name(app, name):
    for obj, _, _ in walk(app):
        if obj.get_name() == name:
            return obj
    sys.exit(f"no object named {name!r}")


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "dump"
    app = find_app()
    if cmd == "dump":
        for obj, depth, path in walk(app):
            print("  " * depth + f"[{path}] " + describe(obj))
    elif cmd == "focused":
        frame = app.get_child_at_index(0)
        active = frame.get_state_set().contains(Atspi.StateType.ACTIVE)
        print(f"(window active={active})")
        found = [(o, p) for o, _, p in walk(app)
                 if p != "0.0" and o.get_state_set().contains(Atspi.StateType.FOCUSED)]
        for obj, path in found:
            print(f"[{path}] " + describe(obj))
        if not found:
            print("nothing focused")
    elif cmd == "click":
        obj = by_name(app, sys.argv[2])
        action = obj.get_action_iface()
        print("do_action:", Atspi.Action.do_action(action, 0))
    elif cmd == "settext":
        obj = by_name(app, sys.argv[2])
        editable = obj.get_editable_text_iface()
        if editable is None:
            sys.exit("no EditableText interface")
        print("set_text_contents:", Atspi.EditableText.set_text_contents(editable, sys.argv[3]))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
