import { createMemo, createSignal, onCleanup, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Project } from "../types";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { OverflowMenu } from "~/ui/overflow-menu";
import { TaskRow, byCompleted, byDue } from "./tasks";
import { PendingTasks } from "./ai_inline";
import { ColorSwatches, Field, PageLinkField, Picker, knownTags, linkedPage } from "./shared_fields";
import { attempt } from "../notify";
import { confirm } from "./confirm";
import { draggable, dropTarget, type Payload } from "../dnd";
import { moveTask, type TaskDestination } from "../task_drop";
import { normalizeFilter, type TaskFilter } from "../views/task_filters";
import { FileText, Pencil, Plus } from "lucide-solid";

// The server's Project::COLORS; the shared stylesheet has a `c-<name>` class for each.
export const PROJECT_COLORS = ["gray", "blue", "teal", "green", "amber", "rose", "violet"];

// The row above the task views: all open tasks, the inbox, then each active
// project. A chip sets the view's filter; a task dropped on one moves into
// it; project chips drag to reorder. The active project's page and editor
// sit at the end.
export function ProjectBar(props: { store: Store; filter: TaskFilter; onFilter: (filter: TaskFilter) => void; openPage: (id: string) => void }) {
  const store = useStore(props.store);
  const f = () => normalizeFilter(props.filter);
  const openCount = (p: Project) => [...store().tasks.values()].filter((t) => t.project_id === p.id && t.status !== "done").length;
  const isAll = () => !f().project_id && f().status === "open";
  const isInbox = () => !f().project_id && f().status === "inbox";
  const active = () => (f().project_id ? store().projects.get(f().project_id) : undefined);
  const pick = (patch: Partial<TaskFilter>) => props.onFilter({ ...f(), status: "open", project_id: "", ...patch });

  function taskTarget(el: HTMLElement, to: TaskDestination) {
    const clear = () => el.classList.remove("drop-into");
    onCleanup(dropTarget(el, {
      accepts: (p: Payload) => p.type === "task",
      over: () => el.classList.add("drop-into"),
      leave: clear,
      drop: (p) => {
        clear();
        if (p.type === "task" && p.task_id) attempt(() => moveTask(props.store, p.task_id!, to));
      }
    }));
  }

  function reorderTarget(list: HTMLElement) {
    const chips = () => [...list.querySelectorAll<HTMLElement>(".chip.project")];
    const indexAt = (e: MouseEvent) => {
      const i = chips().findIndex((c) => { const b = c.getBoundingClientRect(); return e.clientX < b.left + b.width / 2; });
      return i < 0 ? chips().length : i;
    };
    const clear = () => { for (const c of chips()) c.classList.remove("drop-before", "drop-after"); };
    onCleanup(dropTarget(list, {
      accepts: (p: Payload) => p.type === "project",
      over: (_p, e) => {
        clear();
        const all = chips();
        const i = indexAt(e);
        (all[i] || all[all.length - 1])?.classList.add(all[i] ? "drop-before" : "drop-after");
      },
      leave: clear,
      drop: (p, e) => {
        clear();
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

  async function add() {
    const made = await projectEditor(props.store);
    if (made) pick({ project_id: made });
  }

  return (
    <div class="project-bar" role="toolbar" aria-label="Projects" ref={reorderTarget}>
      <button type="button" class="chip" aria-pressed={isAll()} onClick={() => pick({})}>All</button>
      <button type="button" class="chip" aria-pressed={isInbox()} ref={(el) => taskTarget(el, { kind: "inbox" })} onClick={() => pick({ status: "inbox" })}>
        Inbox<Show when={store().inbox.length}><span class="count">{store().inbox.length}</span></Show>
      </button>
      <For each={store().projectList}>{(p) => (
        <button
          type="button"
          class={`chip project c-${p.color || "gray"}`}
          aria-pressed={f().project_id === p.id}
          ref={(el) => taskTarget(el, { kind: "project", project_id: p.id })}
          onClick={() => pick({ project_id: p.id })}
          onDblClick={() => projectEditor(props.store, p.id)}
          {...draggable({ type: "project", project_id: p.id }, p.name)}
        >
          <span class="dot" />{p.name}<Show when={openCount(p)}><span class="count">{openCount(p)}</span></Show>
        </button>
      )}</For>
      <button type="button" class="chip add" aria-label="New project" title="New project" onClick={add}><Plus size={13} /></button>
      <Show when={store().archivedProjects.length}>
        <button type="button" class="chip quiet" onClick={() => archivedProjects(props.store)}>Archived<span class="count">{store().archivedProjects.length}</span></button>
      </Show>
      <Show when={active()}>{(p) => (
        <span class="project-tools">
          <Show when={p().page_id}>{(pageId) => (
            <button type="button" class="icon-btn" title="Open project page" aria-label="Open project page" onClick={() => props.openPage(pageId())}><FileText size={14} /></button>
          )}</Show>
          <button type="button" class="icon-btn" title="Edit project" aria-label="Edit project" onClick={() => projectEditor(props.store, p().id)}><Pencil size={14} /></button>
        </span>
      )}</Show>
    </div>
  );
}

// Edits one project's name, colour, capture keyword and page, and archives
// or deletes it; without an id, makes a new one. Resolves with the project's
// id once saved, or null.
export function projectEditor(store: Store, id?: string): Promise<string | null> {
  return new Promise((resolve) => {
    const dispose = render(() => {
      const close = (saved: string | null) => {
        queueMicrotask(dispose);
        resolve(saved);
      };
      return (
        <Dialog open onOpenChange={(next) => { if (!next) close(null); }}>
          <DialogContent class="project-editor">
            <Show when={!id || store.projects.get(id)} fallback={<p class="muted">This project was deleted.</p>}>
              <ProjectEditor store={store} project={id ? store.projects.get(id) : undefined} onClose={close} />
            </Show>
          </DialogContent>
        </Dialog>
      );
    }, document.createElement("div"));
  });
}

function ProjectEditor(props: { store: Store; project?: Project; onClose: (saved: string | null) => void }) {
  const [name, setName] = createSignal(props.project?.name || "");
  const [color, setColor] = createSignal(props.project?.color || "blue");
  const [keyword, setKeyword] = createSignal(props.project?.keyword || "");
  const [pageId, setPageId] = createSignal(props.project?.page_id || "");

  async function save(e?: SubmitEvent) {
    e?.preventDefault();
    const title = name().trim();
    if (!title) return null;
    setPageId(linkedPage(props.store, pageId(), title) || "");
    const attrs = { name: title, color: color(), keyword: keyword().trim() || null, page_id: pageId() || null };
    let saved: Project | undefined;
    const ok = await attempt(async () => {
      saved = props.project ? await props.store.updateProject(props.project.id, attrs) : await props.store.createProject(attrs);
    });
    if (!ok || !saved) return null;
    props.onClose(saved.id);
    return saved.id;
  }

  async function openPage() {
    if (await save()) location.hash = `#/page/${pageId()}`;
  }

  async function archive() {
    await attempt(() => props.store.archiveProject(props.project!.id));
    props.onClose(null);
  }

  async function remove() {
    if (!(await confirm(`Delete ${props.project!.name}?`, { body: "Its tasks stay, without a project.", action: "Delete", danger: true }))) return;
    await attempt(() => props.store.deleteProject(props.project!.id));
    props.onClose(null);
  }

  return (
    <>
      <DialogTitle>{props.project ? "Edit project" : "New project"}</DialogTitle>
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
        <Field id="project-page_id" label="Page">
          <PageLinkField store={props.store} id="project-page_id" value={pageId()} newTitle={name} onChange={setPageId} onOpen={openPage} />
        </Field>
        <div class="form-actions">
          <Button type="submit" disabled={!name().trim()}>Save</Button>
          <Show when={props.project}>
            <Button type="button" variant="outline" onClick={archive}>Archive</Button>
            <Button type="button" variant="ghost" onClick={remove}>Delete</Button>
          </Show>
        </div>
      </form>
    </>
  );
}

// A project's top-level tasks, split into open and done.
export function projectTasks(store: Store, id: string) {
  const mine = [...store.tasks.values()].filter((t) => t.project_id === id && !t.parent_id);
  return { open: mine.filter((t) => t.status !== "done"), done: mine.filter((t) => t.status === "done") };
}

function Progress(props: { name: string; open: number; done: number }) {
  const total = () => props.open + props.done;
  return (
    <div class="project-progress">
      <progress max={Math.max(1, total())} value={props.done} aria-label={`${props.name} progress`} />
      <span>{total() ? `${props.done} of ${total()} done` : "No tasks"}</span>
    </div>
  );
}

function ArchivedRow(props: { store: Store; project: Project }) {
  return (
    <div class={`project-row archived c-${props.project.color || "gray"}`}>
      <span class="dot" />
      <span class="name">{props.project.name}</span>
      <Button size="sm" variant="ghost" onClick={() => attempt(() => props.store.restoreProject(props.project.id))}>Restore</Button>
    </div>
  );
}

const projectRoute = (id: string) => `project/${id}`;

// Every active project with its progress, then the archived ones to restore.
export function Projects(props: { store: Store; nav: Pick<Nav, "go"> }) {
  const store = useStore(props.store);
  const add = () => projectEditor(props.store).then((id) => { if (id) props.nav.go(projectRoute(id)); });
  return (
    <>
      <header>
        <h1>Projects</h1>
        <OverflowMenu actions={[{ label: "New project", icon: Plus, collapse: "never", run: add }]} />
      </header>
      <div class="project-cards">
        <For each={store().projectList} fallback={
          <div class="empty">No projects yet <Button size="sm" variant="outline" onClick={add}>New project</Button></div>
        }>{(p) => {
          const tasks = createMemo(() => projectTasks(store(), p.id));
          return (
            <div class={`card project-card c-${p.color || "gray"}`}>
              <header>
                <h2><a href={`#/${projectRoute(p.id)}`}><span class="dot" />{p.name}</a></h2>
                <Show when={tasks().open.length}><span class="count">{tasks().open.length}</span></Show>
                <button type="button" class="icon-btn" title={`Edit ${p.name}`} aria-label={`Edit ${p.name}`} onClick={() => projectEditor(props.store, p.id)}><Pencil size={14} /></button>
              </header>
              <Progress name={p.name} open={tasks().open.length} done={tasks().done.length} />
            </div>
          );
        }}</For>
      </div>
      <Show when={store().archivedProjects.length}>
        <section class="section">
          <h2>Archived <span class="count">{store().archivedProjects.length}</span></h2>
          <For each={store().archivedProjects}>{(p) => <ArchivedRow store={props.store} project={p} />}</For>
        </section>
      </Show>
    </>
  );
}

// One project: its progress, open tasks by due date and done tasks.
export function ProjectPage(props: { store: Store; nav: Pick<Nav, "go" | "page" | "newTask">; id: string }) {
  const store = useStore(props.store);
  const project = () => store().projects.get(props.id);
  const tasks = createMemo(() => {
    const { open, done } = projectTasks(store(), props.id);
    return { open: open.sort(byDue), done: done.sort(byCompleted) };
  });
  const newTask = () => props.nav.newTask({ project_id: props.id });
  return (
    <Show when={project()} fallback={<div class="empty">This project was deleted.</div>}>{(p) => (
      <>
        <header>
          <h1 class={`project-title c-${p().color || "gray"}`}><span class="dot" />{p().name}</h1>
          <OverflowMenu actions={[
            { label: "New task", icon: Plus, collapse: "never", run: newTask },
            ...(p().page_id ? [{ label: "Open project page", icon: FileText, run: () => props.nav.page(p().page_id!) }] : []),
            { label: "Edit project", icon: Pencil, run: () => projectEditor(props.store, p().id) },
            { label: "All projects", run: () => props.nav.go("projects") }
          ]} />
        </header>
        <Show when={p().archived_at}>
          <div class="flash">
            This project is archived. Its tasks stay in it.{" "}
            <Button size="sm" variant="outline" onClick={() => attempt(() => props.store.restoreProject(p().id))}>Restore</Button>
          </div>
        </Show>
        <Progress name={p().name} open={tasks().open.length} done={tasks().done.length} />
        <PendingTasks store={props.store} bulkKey={`project:${p().id}`} where={(t) => t.project_id === p().id && !t.parent_id} />
        <For each={tasks().open} fallback={
          <div class="empty">No open tasks <Button size="sm" variant="outline" onClick={newTask}>New task</Button></div>
        }>{(t) => <TaskRow store={props.store} task={t} showDue />}</For>
        <Show when={tasks().done.length}>
          <section class="section">
            <h2>Done <span class="count">{tasks().done.length}</span></h2>
            <For each={tasks().done}>{(t) => <TaskRow store={props.store} task={t} />}</For>
          </section>
        </Show>
      </>
    )}</Show>
  );
}

export function projectsScreen(store: Store, nav: Nav, id?: string): Screen {
  return mountScreen(() => (id ? <ProjectPage store={store} nav={nav} id={id} /> : <Projects store={store} nav={nav} />), "page projects");
}

// Lists archived projects to restore.
function archivedProjects(store: Store) {
  const dispose = render(() => {
    const live = useStore(store);
    return (
      <Dialog open onOpenChange={(next) => { if (!next) queueMicrotask(dispose); }}>
        <DialogContent class="project-editor">
          <DialogTitle>Archived projects</DialogTitle>
          <For each={live().archivedProjects} fallback={<p class="muted">Nothing archived.</p>}>{(p) => <ArchivedRow store={store} project={p} />}</For>
        </DialogContent>
      </Dialog>
    );
  }, document.createElement("div"));
}
