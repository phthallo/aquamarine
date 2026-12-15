import { createSignal, onCleanup, Show } from "solid-js";
import type { Store } from "../../store";
import type { CalendarFeed } from "../../types";
import { Button } from "~/ui/button";
import { ColorSwatches } from "~/ui/color-swatches";
import { Switch, SwitchControl, SwitchThumb } from "~/ui/switch";
import { attempt, deleteNote, undoWindow } from "../../notify";
import { fmtRelative } from "../../format";
import { confirm } from "../confirm";
import { TAG_COLORS } from "./tags";
import { MoreMenu, Row, SettingsList, useLoad } from "./row";

const NAME_LIMIT = 100;
// Kept on the device per workspace once the notice was read, so it is said
// once in each.
const NOTICE_SEEN = "aquamarine.calendar-feed-notice";

function hint(f: CalendarFeed) {
  if (f.error) return f.error;
  if (!f.visible) return `${f.host}. Hidden`;
  const at = f.checked_at || f.synced_at;
  return at ? `${f.host}. Updated ${fmtRelative(at)}` : f.host;
}

// Feed events are fetched by the server, so in an encrypted calendar they
// stay readable to it. Said once, before the first feed is added there.
async function noticeAccepted(store: Store) {
  const seen = `${NOTICE_SEEN}:${store.accountId ?? ""}`;
  if (localStorage.getItem(seen)) return true;
  // Unknown counts as encrypted, as in convert.ts.
  const encrypted = await store.api.sealing?.encrypts("calendar_events").catch(() => true);
  if (!encrypted) return true;
  const ok = await confirm("Add a calendar feed?", {
    body: "Feed events aren't end-to-end encrypted: the server fetches them.",
    action: "Add"
  });
  if (ok) localStorage.setItem(seen, "1");
  return ok;
}

// Calendars subscribed to by ICS or webcal link: holidays, a timetable, a
// shared rota. Their events are read-only and refreshed every 15 minutes.
// `onChange` runs after anything that changes which events show. In setup
// (`setup`) an empty list says nothing and Add is not the step's main action.
export function CalendarFeeds(props: { store: Store; onChange?: () => void; setup?: boolean }) {
  const api = () => props.store.api;
  const { value: list, setValue: setList, error, load } = useLoad(() => api().calendarFeeds());
  const [url, setUrl] = createSignal("");
  const [adding, setAdding] = createSignal(false);
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const replace = (f: CalendarFeed) => setList((list() || []).map((x) => (x.id === f.id ? f : x)));
  // A feed's sync logs no changes, so Today is read again here.
  const changed = () => { props.onChange?.(); void props.store.refresh(); };

  async function add(e: SubmitEvent) {
    e.preventDefault();
    if (!url().trim() || adding()) return;
    if (!(await noticeAccepted(props.store))) return;
    setAdding(true);
    const ok = await attempt(async () => {
      const feed = await api().addCalendarFeed(url().trim());
      setList([...(list() || []), feed]);
    });
    setAdding(false);
    if (ok) { setUrl(""); changed(); }
  }

  async function update(f: CalendarFeed, attrs: Partial<Pick<CalendarFeed, "name" | "colour" | "visible">>) {
    if (await attempt(async () => replace(await api().updateCalendarFeed(f.id, attrs)))) changed();
  }

  async function refresh(f: CalendarFeed) {
    if (await attempt(async () => replace(await api().refreshCalendarFeed(f.id)))) changed();
    // A failed refresh is counted on the feed.
    else void load();
  }

  function rename(f: CalendarFeed, value: string) {
    setRenaming(null);
    const name = value.trim().slice(0, NAME_LIMIT);
    if (name && name !== f.name) void update(f, { name });
  }

  // Feeds being removed, by id, until their Undo window ends.
  const held = new Map<string, () => Promise<void>>();
  const [hidden, setHidden] = createSignal<string[]>([]);
  const shown = () => list() && list()!.filter((f) => !hidden().includes(f.id));

  function remove(f: CalendarFeed) {
    let settle!: () => void;
    const settled = new Promise<void>((done) => (settle = done));
    const current = () => held.get(f.id) === commit;
    const show = () => setHidden(hidden().filter((id) => id !== f.id));
    const commit = async () => {
      if (!current()) return;
      held.delete(f.id);
      settle();
      if (await attempt(() => api().deleteCalendarFeed(f.id))) {
        setList((list() || []).filter((x) => x.id !== f.id));
        changed();
      }
      show();
    };
    held.set(f.id, commit);
    setHidden([...hidden(), f.id]);
    void undoWindow().then(commit);
    deleteNote(`Removed ${f.name}`, {
      undo: () => {
        if (!current()) throw new Error("It was already removed, so it can't be brought back.");
        held.delete(f.id);
        settle();
        show();
      },
      settled
    });
  }
  onCleanup(() => { for (const commit of [...held.values()]) void commit(); });

  return (
    <div class="calendar-feeds">
      <h2 class="spaced">Calendar feeds</h2>
      <Show when={!props.setup || shown()?.length || error()}>
      <SettingsList items={shown()} error={error()} retry={load} empty="No calendar feeds" label="Calendar feeds">{(f) => (
        <Row
          label={
            <Show when={renaming() === f.id} fallback={f.name}>
              <input
                type="text"
                aria-label="Calendar name"
                value={f.name}
                maxlength={NAME_LIMIT}
                ref={(el) => queueMicrotask(() => el.select())}
                onKeyDown={(e) => {
                  if (e.key === "Enter") { e.preventDefault(); rename(f, e.currentTarget.value); }
                  if (e.key === "Escape") { e.preventDefault(); setRenaming(null); }
                }}
                onBlur={(e) => rename(f, e.currentTarget.value)}
              />
            </Show>
          }
          hint={hint(f)}
        >
          <div class="row">
            <ColorSwatches colors={TAG_COLORS} value={f.colour} label={`Colour of ${f.name}`} onChange={(colour) => update(f, { colour })} />
            <Switch checked={f.visible} onChange={(visible) => update(f, { visible })}>
              <SwitchControl size="sm" label={`Show ${f.name}`}><SwitchThumb /></SwitchControl>
            </Switch>
            <MoreMenu label={`${f.name} actions`} actions={[
              f.visible && { label: "Refresh", run: () => void refresh(f) },
              { label: "Rename", run: () => setRenaming(f.id) },
              { label: "Remove", run: () => remove(f) }
            ]} />
          </div>
        </Row>
      )}</SettingsList>
      </Show>
      <form class="row block" onSubmit={add}>
        <div><label for="calendar-feed-url">Add a calendar by link</label></div>
        <div class="row">
          <input
            type="url"
            id="calendar-feed-url"
            value={url()}
            placeholder="https://… or webcal://…"
            autocomplete="off"
            onInput={(e) => setUrl(e.currentTarget.value)}
          />
          <Button size="sm" variant={props.setup ? "outline" : "default"} type="submit" disabled={adding() || !url().trim()}>{adding() ? "Adding" : "Add"}</Button>
        </div>
      </form>
    </div>
  );
}
