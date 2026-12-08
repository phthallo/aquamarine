import { createMemo, createSignal, onCleanup, For, Show } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Project } from "../types";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { Chip } from "~/ui/chip";
import { Field, PageLinkField, knownTags, linkedPage } from "./shared_fields";
import { ColorSwatches } from "~/ui/color-swatches";
import { ChipCombobox } from "~/ui/chip-combobox";
import { attempt, deleteNote, undoNote } from "../notify";
import { unsavedGuard } from "./confirm";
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
  const openCounts = createMemo(() => {
    const counts = new Map<string, number>();
    for (const t of store().tasks.values()) if (t.project_id && t.status !== "done") counts.set(t.project_id, (counts.get(t.project_id) ?? 0) + 1);
    return counts;
  });
  const openCount = (p: Project) => openCounts().get(p.id) ?? 0;
  const isAll = () => !f().project_id && f().status === "open";
  const isInbox = () => !f().project_id && f().status === "inbox";
  const active = () => (f().project_id ? store().projects.get(f().project_id) : undefined);
  const pick = (patch: Partial<TaskFilter>) => props.onFilter({ ...f(), status: "open", project_id: "", ...patch });
  // A project keeps the status shown ("Done", "All"), except the inbox,
  // which belongs to the Unscheduled chip.
  const pickProject = (id: string) => pick({ project_id: id, status: f().status === "inbox" ? "open" : f().status });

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

  async function edit(id: string) {
    await projectEditor(props.store, id);
    if (f().project_id === id && !props.store.projects.has(id)) props.onFilter({ ...f(), project_id: "" });
  }

  return (
    <div class="project-bar" role="toolbar" aria-label="Projects" ref={reorderTarget}>
      <Chip size="md" pressed={isAll()} onClick={() => pick({})}>All</Chip>
      <Chip size="md" pressed={isInbox()} ref={(el: HTMLButtonElement) => taskTarget(el, { kind: "inbox" })} onClick={() => pick({ status: "inbox" })}>
        Unscheduled<Show when={store().inbox.length}><span class="count">{store().inbox.length}</span></Show>
      </Chip>
      <For each={store().projectList}>{(p) => (
        <Chip
          size="md"
          class={`project c-${p.color || "gray"}`}
          pressed={f().project_id === p.id}
          ref={(el: HTMLButtonElement) => taskTarget(el, { kind: "project", project_id: p.id })}
          onClick={() => pickProject(p.id)}
          onDblClick={() => edit(p.id)}
          title={p.name}
          {...draggable({ type: "project", project_id: p.id }, p.name)}
        >
          <span class="dot" /><span class="name">{p.name}</span><Show when={openCount(p)}><span class="count">{openCount(p)}</span></Show>
        </Chip>
      )}</For>
      <Chip size="md" class="add" aria-label="New project" title="New project" onClick={add}><Plus size={13} /></Chip>
      <Show when={store().archivedProjects.length}>
        <Chip size="md" class="quiet" onClick={() => archivedProjects(props.store)}>Archived<span class="count">{store().archivedProjects.length}</span></Chip>
      </Show>
      <Show when={active()}>{(p) => (
        <span class="project-tools">
          <Show when={p().page_id}>{(pageId) => (
            <IconButton label="Open project note" onClick={() => props.openPage(pageId())}><FileText size={14} /></IconButton>
          )}</Show>
          <IconButton label="Edit project" onClick={() => edit(p().id)}><Pencil size={14} /></IconButton>
        </span>
      )}</Show>
    </div>
  );
}

// Edits one project's name, colour, capture keyword and page, and archives
// or deletes it; without an id, makes a new one. Resolves with the project's
// id once saved, or null.
export function projectEditor(store: Store, id?: string): Promise<string | null> {
  return openDialog<string | null>((close) => {
    const guard = unsavedGuard(() => close(null));
    return (
      <Dialog open onOpenChange={(next) => { if (!next) guard.dismiss(); }}>
        <DialogContent class="project-editor" sheetAction="Save" onInput={guard.touched} onChange={guard.touched}>
          <Show when={!id || store.projects.get(id)} fallback={<p class="muted">This project was deleted.</p>}>
            <ProjectEditor store={store} project={id ? store.projects.get(id) : undefined} onClose={close} />
          </Show>
        </DialogContent>
      </Dialog>
    );
  });
}

function ProjectEditor(props: { store: Store; project?: Project; onClose: (saved: string | null) => void }) {
  const [name, setName] = createSignal(props.project?.name || "");
  const [color, setColor] = createSignal(props.project?.color || "blue");
  const [keyword, setKeyword] = createSignal(props.project?.keyword || "");
  const [pageId, setPageId] = createSignal(props.project?.page_id || "");
  const [error, setError] = createSignal("");

  async function save(e?: SubmitEvent) {
    e?.preventDefault();
    const title = name().trim();
    if (!title) return null;
    setError("");
    const word = keyword().trim().toLowerCase();
    const taken = `Another project already uses #${word}. Pick a different keyword.`;
    if (word && [...props.store.projects.values()].some((p) => p.id !== props.project?.id && p.keyword?.toLowerCase() === word)) {
      setError(taken);
      return null;
    }
    setPageId(linkedPage(props.store, pageId(), title) || "");
    const attrs = { name: title, color: color(), keyword: keyword().trim() || null, page_id: pageId() || null };
    let saved: Project | undefined;
    const ok = await attempt(async () => {
      saved = props.project ? await props.store.updateProject(props.project.id, attrs) : await props.store.createProject(attrs);
    });
    if (!ok || !saved) return null;
    // A new project the server refuses keeps its values here to fix.
    if (!props.project) {
      const refused = await props.store.refusalOf(saved.id);
      if (refused) {
        setError(word && /keyword.*taken/i.test(refused) ? taken : refused);
        return null;
      }
    }
    props.onClose(saved.id);
    return saved.id;
  }

  async function openPage() {
    if (await save()) location.hash = `#/page/${pageId()}`;
  }

  async function archive() {
    const { id, name } = props.project!;
    if (!(await attempt(() => props.store.archiveProject(id)))) return;
    props.onClose(null);
    undoNote(`Archived ${name}`, () => props.store.restoreProject(id), () => props.store.archiveProject(id));
  }

  function remove() {
    const { id, name } = props.project!;
    props.onClose(null);
    deleteNote(`Deleted ${name}. Its tasks stay, without a project.`, props.store.holdDelete("project", id));
  }

  return (
    <>
      <DialogTitle>{props.project ? "Project" : "New project"}</DialogTitle>
      <form class="stack tight" onSubmit={save}>
        <Field id="project-name" label="Name">
          <input type="text" id="project-name" maxlength={80} value={name()} onInput={(e) => setName(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.select())} />
        </Field>
        <div class="field">
          <span class="label" id="project-color">Colour</span>
          <ColorSwatches colors={PROJECT_COLORS} value={color()} labelledBy="project-color" onChange={setColor} />
        </div>
        <Field id="project-keyword" label="Keyword" after={<span class="hint">Captured text with #keyword goes to this project.</span>}>
          <ChipCombobox id="project-keyword" hash options={knownTags(props.store)} value={keyword() ? [keyword()] : []} onChange={(values) => setKeyword(values[0] || "")} />
        </Field>
        <Show when={error()}><p class="form-error" role="alert">{error()}</p></Show>
        <Field id="project-page_id" label="Note">
          <PageLinkField store={props.store} id="project-page_id" value={pageId()} newTitle={name} onChange={setPageId} onOpen={openPage} />
        </Field>
        <div class="form-actions">
          <Show when={props.project}>
            <Button type="button" variant="danger-quiet" onClick={remove}>Delete</Button>
            <Button type="button" variant="outline" onClick={archive}>Archive</Button>
          </Show>
          <Button type="submit" class="end" disabled={!name().trim()}>Save</Button>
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

function ArchivedRow(props: { store: Store; project: Project }) {
  return (
    <div class={`project-row archived c-${props.project.color || "gray"}`}>
      <span class="dot" />
      <span class="name">{props.project.name}</span>
      <Button size="sm" variant="ghost" onClick={() => attempt(() => props.store.restoreProject(props.project.id))}>Restore</Button>
    </div>
  );
}

function archivedProjects(store: Store) {
  void openDialog((close) => {
    const live = useStore(store);
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent class="project-editor">
          <DialogTitle>Archived projects</DialogTitle>
          <For each={live().archivedProjects} fallback={<p class="muted">Nothing archived.</p>}>{(p) => <ArchivedRow store={store} project={p} />}</For>
        </DialogContent>
      </Dialog>
    );
  });
}
