import { createMemo, createSignal, For, Show, Suspense } from "solid-js";
import { lazy } from "../lazy";
import { spread } from "solid-js/web";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Project } from "../types";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "~/ui/dropdown-menu";
import { FormActions, FormMenu } from "~/ui/form-actions";
import { EmptyState } from "~/ui/empty-state";
import type { TabDrop } from "~/ui/tabs";
import type { MenuEntry } from "../actions/action";
import type { OwnTab } from "../views/generic/view_tabs";
import type { Nav } from "./shell";
import { Field, PageLinkField, knownTags, linkedPage } from "./shared_fields";
import { ColorSwatches } from "~/ui/color-swatches";
import { ChipCombobox } from "~/ui/chip-combobox";
import { TextRows } from "~/ui/text-rows";
import { attempt, deleteNote, undoNote } from "../notify";
import { mergeEntry } from "../merge_menu";
import { unsavedGuard } from "./confirm";
import { draggable, dropTarget, markAt, type Payload } from "../dnd";
import { draggedTask, moveTask, type TaskDestination } from "../task_drop";
import { normalizeFilter, ownedTasks, type TaskFilter } from "../views/task_filters";
import { isSnoozed } from "../views/task_meta";
import { isClosed } from "../task_status";
import { freeColor, PROJECT_COLORS } from "../project_colors";
import { Archive, FileText, Inbox, ListChecks, PanelTop, Pencil, Trash2 } from "lucide-solid";

// Lists' own tabs, before the saved views: every open task, the unscheduled
// ones, then each active project. A tab sets the view's filter; a task dropped
// on one moves into it; project tabs drag to reorder.
export function projectTabs(props: { store: Store; nav: Nav; filter: () => TaskFilter; onFilter: (filter: TaskFilter) => void }) {
  const store = useStore(props.store);
  const f = () => normalizeFilter(props.filter());
  const openCounts = createMemo(() => {
    const counts = new Map<string, number>();
    for (const t of ownedTasks(store(), [...store().tasks.values()])) if (t.project_id && !isClosed(t) && !isSnoozed(t)) counts.set(t.project_id, (counts.get(t.project_id) ?? 0) + 1);
    return counts;
  });
  // Snoozed tasks are left out, as the rows leave them out.
  const inboxCount = () => ownedTasks(store(), store().inbox).filter((t) => !isSnoozed(t)).length;
  const isProject = (id: string) => id !== ALL && id !== UNSCHEDULED;
  const patchOf = (id: string): Partial<TaskFilter> => (id === ALL ? { project_id: "", status: "open" } : id === UNSCHEDULED ? { project_id: "", status: "inbox" }
    // A project keeps the status shown ("Done", "All"), except the inbox,
    // which belongs to the Unscheduled tab.
    : { project_id: id, status: f().status === "inbox" ? "open" : f().status });
  const filterOf = (id: string): TaskFilter => ({ ...f(), ...patchOf(id) });
  const pick = (id: string) => props.onFilter(filterOf(id));

  async function add() {
    const made = await projectEditor(props.store);
    if (made) pick(made);
  }
  async function edit(id: string) {
    await projectEditor(props.store, id);
    if (f().project_id === id && !props.store.projects.has(id)) props.onFilter({ ...f(), project_id: "" });
  }

  const newTab = (id: string) => props.nav.openTab("tasks/list", { filter: id === ALL ? { status: "open" } : id === UNSCHEDULED ? { status: "inbox" } : { project_id: id } });
  const projectMenu = (p: Project) => (): MenuEntry[] => [
    { label: "Open in new tab", glyph: PanelTop, run: () => newTab(p.id) },
    ...(p.page_id ? [{ label: "Project note", glyph: FileText, run: () => props.nav.page(p.page_id!) }] : []),
    { label: "Edit project", glyph: Pencil, run: () => void edit(p.id) },
    ...mergeEntry(props.store, null, p.id, pick)
  ];
  const own = (): OwnTab[] => [
    { id: ALL, label: "All", icon: ListChecks },
    { id: UNSCHEDULED, label: "Unscheduled", icon: Inbox, count: inboxCount() },
    ...store().projectList.map((p) => ({ id: p.id, label: p.name, color: p.color || "gray", count: openCounts().get(p.id), menu: projectMenu(p) }))
  ];
  const value = () => f().project_id || (f().status === "inbox" ? UNSCHEDULED : ALL);

  const drop = (id: string): TabDrop | undefined => {
    if (id === ALL || (isProject(id) && !props.store.projects.has(id))) return undefined;
    const to: TaskDestination = id === UNSCHEDULED ? { kind: "inbox" } : { kind: "project", project_id: id };
    return {
      accepts: (p) => p.type === "task",
      drop: (p) => { if (p.type === "task" && p.task_id) attempt(() => moveTask(props.store, p.task_id!, to, draggedTask(props.store, p))); }
    };
  };
  const attach = (id: string, el: HTMLButtonElement) => {
    if (!isProject(id) || !props.store.projects.has(id)) return;
    spread(el, draggable({ type: "project", project_id: id }, () => props.store.projects.get(id)?.name ?? ""), false, true);
    el.addEventListener("dblclick", () => void edit(id));
  };
  // Project tabs in More aren't measured: a drop after the last one shown
  // lands before them.
  const reorderIn = (row: HTMLElement) => {
    const tabs = () => [...row.querySelectorAll<HTMLElement>('[role="tab"][data-drag="project"]:not([hidden])')];
    const indexAt = (e: MouseEvent) => {
      const i = tabs().findIndex((c) => { const b = c.getBoundingClientRect(); return e.clientX < b.left + b.width / 2; });
      return i < 0 ? tabs().length : i;
    };
    const clear = () => markAt(tabs(), null);
    return dropTarget(row, {
      accepts: (p: Payload) => p.type === "project",
      over: (_p, e) => markAt(tabs(), indexAt(e)),
      leave: clear,
      drop: (p, e) => {
        clear();
        if (p.type !== "project") return;
        const shown = tabs().map((t) => t.dataset.tab!);
        const at = indexAt(e);
        const ids = props.store.projectList.map((x) => x.id).filter((id) => id !== p.project_id);
        const beside = at < shown.length ? shown.slice(at).find((id) => id !== p.project_id) : undefined;
        const before = shown.filter((id) => id !== p.project_id).at(-1);
        ids.splice(beside ? ids.indexOf(beside) : before ? ids.indexOf(before) + 1 : 0, 0, p.project_id);
        attempt(() => props.store.reorderProjects(ids));
      }
    });
  };
  return { own, value, filterOf, pick, newTab, add, drop, attach, reorderIn };
}

const ALL = "all";
const UNSCHEDULED = "unscheduled";

// Edits one project's name, other names, colour, capture keyword and page,
// and archives or deletes it; without an id, makes a new one, which has no
// fields for the other names and the keyword. Resolves with the project's
// id once saved, or null.
export function projectEditor(store: Store, id?: string): Promise<string | null> {
  return openDialog<string | null>((close) => {
    const there = () => !id || !!store.projects.get(id);
    let left = false;
    const guard = unsavedGuard(() => { left = true; close(null); });
    const leave = async (then: () => void) => { await guard.dismiss(); if (left) then(); };
    return (
      <Dialog open onOpenChange={(next) => { if (!next) guard.dismiss(); }}>
        <DialogContent class="project-editor" sheet closeButton={!there()} sheetAction="Save" onInput={guard.touched} onChange={guard.touched}>
          <Show when={there()} fallback={<EmptyState size="line" title="This project was deleted." />}>
            <ProjectEditor store={store} project={id ? store.projects.get(id) : undefined} onClose={close} leave={leave} />
          </Show>
        </DialogContent>
      </Dialog>
    );
  });
}

const FactsPart = lazy(() => import("./facts_part"));
const MergedLine = lazy(() => import("./merged_from"));

const MAX_OTHER_NAMES = 20;
const NAME_LENGTH = 80;

function ProjectEditor(props: { store: Store; project?: Project | undefined; onClose: (saved: string | null) => void; leave: (then: () => void) => void }) {
  const [name, setName] = createSignal(props.project?.name || "");
  const [color, setColor] = createSignal(props.project ? props.project.color || "blue" : freeColor(props.store));
  const [keyword, setKeyword] = createSignal(props.project?.keyword || "");
  const hadNames = props.project?.other_names ?? [];
  const [otherNames, setOtherNames] = createSignal(hadNames);
  const [pageId, setPageId] = createSignal(props.project?.page_id || "");
  const [error, setError] = createSignal("");

  async function save(e?: SubmitEvent) {
    e?.preventDefault();
    const title = name().trim();
    if (!title) return null;
    setError("");
    const word = keyword().trim().toLowerCase();
    if (word && [...props.store.projects.values()].some((p) => p.id !== props.project?.id && p.keyword?.toLowerCase() === word)) {
      setError(`Another project already uses #${word}. Pick a different keyword.`);
      return null;
    }
    const names = otherNames().map((n) => n.trim().replace(/\s+/g, " ")).filter((n, i, all) => n && ![title, ...all.slice(0, i)].some((m) => m.toLowerCase() === n.toLowerCase()));
    setPageId(linkedPage(props.store, pageId(), title) || "");
    // The list replaces the saved one whole, so a list not changed here
    // would undo what another device saved since.
    const changed = JSON.stringify(otherNames()) !== JSON.stringify(hadNames);
    const attrs = { name: title, color: color(), keyword: keyword().trim() || null, ...(changed && { other_names: names }), page_id: pageId() || null };
    let saved: Project | undefined;
    const ok = await attempt(async () => {
      saved = props.project ? await props.store.updateProject(props.project.id, attrs) : await props.store.createProject(attrs);
    });
    if (!ok || !saved) return null;
    // A new project the server refuses keeps its values here to fix.
    if (!props.project) {
      const refused = await props.store.refusalOf(saved.id);
      if (refused) {
        setError(refused);
        return null;
      }
    }
    const made = props.store.serverId(saved.id);
    props.onClose(made);
    return made;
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
          <input type="text" id="project-name" maxlength={NAME_LENGTH} value={name()} onInput={(e) => setName(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.select())} />
        </Field>
        <Show when={props.project}>
          <TextRows id="project-other-names" label="Other names" itemLabel="Other name" removeLabel="Remove this name" addLabel="Add a name" values={otherNames()} max={MAX_OTHER_NAMES} maxLength={NAME_LENGTH} onChange={setOtherNames} />
        </Show>
        <div class="field">
          <span class="label" id="project-color">Colour</span>
          <ColorSwatches colors={PROJECT_COLORS} value={color()} labelledBy="project-color" onChange={setColor} />
        </div>
        <Show when={props.project}>
          <Field id="project-keyword" label="Keyword" after={<span class="hint">Captured text with #keyword goes to this project.</span>}>
            <ChipCombobox id="project-keyword" hash options={knownTags(props.store)} value={keyword() ? [keyword()] : []} onChange={(values) => setKeyword(values[0] || "")} />
          </Field>
        </Show>
        <Show when={error()}><p class="form-error" role="alert">{error()}</p></Show>
        <Field id="project-page_id" label="Note">
          <PageLinkField store={props.store} id="project-page_id" value={pageId()} newTitle={name} onChange={setPageId} onOpen={openPage} />
        </Field>
        <Show when={props.project}>{(p) => (
          <Suspense>
            <MergedLine store={props.store} of={null} id={p().id} leave={props.leave} />
            <FactsPart store={props.store} of={`aquamarine/project-${p().id}`} fold go={(route) => props.leave(() => { location.hash = `#/${route}`; })} />
          </Suspense>
        )}</Show>
        <FormActions submit="Save" disabled={!name().trim()} start={
          <Show when={props.project}>
            <FormMenu>
              <DropdownMenuItem onSelect={archive}><Archive /> Archive</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem danger onSelect={remove}><Trash2 /> Delete</DropdownMenuItem>
            </FormMenu>
          </Show>
        } />
      </form>
    </>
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

export function archivedProjects(store: Store) {
  void openDialog((close) => {
    const live = useStore(store);
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent class="project-editor">
          <DialogTitle>Archived projects</DialogTitle>
          <For each={live().archivedProjects} fallback={<EmptyState size="line" title="Nothing archived." />}>{(p) => <ArchivedRow store={store} project={p} />}</For>
        </DialogContent>
      </Dialog>
    );
  });
}
