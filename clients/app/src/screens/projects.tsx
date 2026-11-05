import { createSignal, onCleanup, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Project } from "../types";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { ColorSwatches, Field, Picker, knownTags } from "./shared_fields";
import { tagChipClass } from "../views/task_views";
import { attempt } from "../notify";
import { confirm } from "./confirm";
import { draggable, dropTarget, type Payload } from "../dnd";
import { moveTask } from "../task_drop";

// The server's Project::COLORS; the shared stylesheet has a `c-<name>` class for each.
export const PROJECT_COLORS = ["gray", "blue", "teal", "green", "amber", "rose", "violet"];

// Active projects in their order, with the archived ones below. Rows drag
// to reorder; a click opens the editor.
export function Projects(props: { store: Store; nav: Pick<Nav, "openTab"> }) {
  const store = useStore(props.store);
  const [name, setName] = createSignal("");
  const [color, setColor] = createSignal("blue");
  const openCount = (p: Project) => [...store().tasks.values()].filter((t) => t.project_id === p.id && t.status !== "done").length;

  async function add(e: SubmitEvent) {
    e.preventDefault();
    const title = name().trim();
    if (!title) return;
    const ok = await attempt(() => props.store.createProject({ name: title, color: color() }));
    if (ok) setName("");
  }

  // A task dropped on a project row moves into that project.
  function taskTarget(el: HTMLElement, projectId: string) {
    const clear = () => el.classList.remove("drop-into");
    onCleanup(dropTarget(el, {
      accepts: (p: Payload) => p.type === "task",
      over: () => el.classList.add("drop-into"),
      leave: clear,
      drop: (p) => {
        if (p.type === "task" && p.task_id) attempt(() => moveTask(props.store, p.task_id!, { kind: "project", project_id: projectId }));
      }
    }));
  }

  // The insertion index comes from the pointer against each row's middle.
  function reorderTarget(list: HTMLElement) {
    const rows = () => [...list.querySelectorAll<HTMLElement>(".project-row")];
    const indexAt = (e: MouseEvent) => {
      const i = rows().findIndex((r) => { const b = r.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; });
      return i < 0 ? rows().length : i;
    };
    const clear = () => { for (const r of rows()) r.classList.remove("drop-before", "drop-after"); };
    onCleanup(dropTarget(list, {
      accepts: (p: Payload) => p.type === "project",
      over: (_p, e) => {
        clear();
        const all = rows();
        const i = indexAt(e);
        (all[i] || all[all.length - 1])?.classList.add(all[i] ? "drop-before" : "drop-after");
      },
      leave: clear,
      drop: (p, e) => {
        if (p.type !== "project") return;
        const ids = props.store.projectList.map((x) => x.id);
        const from = ids.indexOf(p.project_id);
        if (from < 0) return;
        let to = indexAt(e);
        ids.splice(from, 1);
        if (to > from) to -= 1;
        ids.splice(to, 0, p.project_id);
        attempt(() => props.store.reorderProjects(ids));
      }
    }));
  }

  return (
    <>
      <header><h1>Projects</h1></header>
      <div class="list" ref={reorderTarget}>
        <For each={store().projectList} fallback={<div class="empty">No projects yet</div>}>{(p) => (
          <div
            class={`project-row c-${p.color || "gray"}`}
            tabIndex={0}
            ref={(el) => taskTarget(el, p.id)}
            {...draggable({ type: "project", project_id: p.id }, p.name)}
            onClick={() => projectEditor(props.store, p.id)}
            onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) projectEditor(props.store, p.id); }}
          >
            <span class="dot" />
            <span class="name">{p.name}</span>
            <Show when={p.keyword}>{(keyword) => <span class={tagChipClass(store().tagColors[keyword()])}>{keyword()}</span>}</Show>
            <span class="count">{openCount(p)} open</span>
            <Button size="sm" variant="ghost" onClick={(e: MouseEvent) => { e.stopPropagation(); props.nav.openTab("tasks/list", { filter: { project_id: p.id } }); }}>Tasks</Button>
          </div>
        )}</For>
      </div>
      <form class="new-project" onSubmit={add}>
        <input type="text" placeholder="New project" aria-label="New project" maxlength={80} value={name()} onInput={(e) => setName(e.currentTarget.value)} />
        <ColorSwatches colors={PROJECT_COLORS} value={color()} label="Colour" onChange={setColor} />
        <Button type="submit" variant="outline" disabled={!name().trim()}>Add</Button>
      </form>
      <Show when={store().archivedProjects.length}>
        <section class="section">
          <h2>Archived <span class="count">{store().archivedProjects.length}</span></h2>
          <For each={store().archivedProjects}>{(p) => (
            <div class={`project-row archived c-${p.color || "gray"}`}>
              <span class="dot" />
              <span class="name">{p.name}</span>
              <Button size="sm" variant="ghost" onClick={() => attempt(() => props.store.restoreProject(p.id))}>Restore</Button>
            </div>
          )}</For>
        </section>
      </Show>
    </>
  );
}

export function projectsScreen(store: Store, nav: Nav): Screen {
  return mountScreen(() => <Projects store={store} nav={nav} />, "page projects");
}

// Edits one project's name, colour and capture keyword, and archives or
// deletes it. Resolves once the dialog closes.
export function projectEditor(store: Store, id: string): Promise<void> {
  return new Promise((resolve) => {
    const dispose = render(() => {
      const close = () => {
        queueMicrotask(dispose);
        resolve();
      };
      return (
        <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
          <DialogContent class="project-editor">
            <Show when={store.projects.get(id)} fallback={<p class="muted">This project was deleted.</p>}>
              {(project) => <ProjectEditor store={store} project={project()} onClose={close} />}
            </Show>
          </DialogContent>
        </Dialog>
      );
    }, document.createElement("div"));
  });
}

function ProjectEditor(props: { store: Store; project: Project; onClose: () => void }) {
  const [name, setName] = createSignal(props.project.name);
  const [color, setColor] = createSignal(props.project.color || "gray");
  const [keyword, setKeyword] = createSignal(props.project.keyword || "");

  async function save(e: SubmitEvent) {
    e.preventDefault();
    const title = name().trim();
    if (!title) return;
    const ok = await attempt(() => props.store.updateProject(props.project.id, { name: title, color: color(), keyword: keyword().trim() || null }));
    if (ok) props.onClose();
  }

  async function archive() {
    await attempt(() => props.store.archiveProject(props.project.id));
    props.onClose();
  }

  async function remove() {
    if (!(await confirm(`Delete ${props.project.name}?`, { body: "Its tasks stay, without a project.", action: "Delete", danger: true }))) return;
    await attempt(() => props.store.deleteProject(props.project.id));
    props.onClose();
  }

  return (
    <>
      <DialogTitle>Edit project</DialogTitle>
      <form class="stack tight" onSubmit={save}>
        <Field id="project-name" label="Name">
          <input type="text" id="project-name" maxlength={80} value={name()} onInput={(e) => setName(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.select())} />
        </Field>
        <div class="field">
          <span class="label" id="project-color">Colour</span>
          <ColorSwatches colors={PROJECT_COLORS} value={color()} labelledBy="project-color" onChange={setColor} />
        </div>
        <Field id="project-keyword" label="Keyword" after={<span class="hint">Captured text with #keyword goes to this project.</span>}>
          <Picker id="project-keyword" hash options={knownTags(props.store)} value={keyword() ? [keyword()] : []} onChange={(values) => setKeyword(values[0] || "")} />
        </Field>
        <div class="form-actions">
          <Button type="submit" disabled={!name().trim()}>Save</Button>
          <Button type="button" variant="outline" onClick={archive}>Archive</Button>
          <Button type="button" variant="ghost" onClick={remove}>Delete</Button>
        </div>
      </form>
    </>
  );
}
