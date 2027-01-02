// "Which Sam?" under an entry whose words name one of several people.
import { createSignal, For, Show } from "solid-js";
import { CircleHelp } from "lucide-solid";
import { attempt } from "../notify";
import type { Store } from "../store";
import { answer, choices, type Person, type Which } from "../which_person";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Choices, ResultRow, Results } from "~/ui/result-row";
import { SearchList } from "~/ui/search-list";
import "../styles/merge_with.css";

const keyOf = (which: Which) => `${which.run} ${which.key}`;
const FOUND = 50;

// The questions that the person opened, until the next entry closes them: how
// many entries were after each.
const [opened, setOpened] = createSignal<ReadonlyMap<string, number>>(new Map());
export const openAgain = (which: Which, later: number) => setOpened(new Map(opened()).set(keyOf(which), later));

function search(people: Person[], title: string) {
  return openDialog<string | null>((close) => (
    <Dialog open onOpenChange={(open) => { if (!open) close(null); }}>
      <DialogContent class="merge-with">
        <div class="stack">
          <DialogTitle>{title}</DialogTitle>
          <SearchList open label="people" placeholder="Search" empty="Nothing matches" value="" limit={FOUND} options={people.map((p) => ({ value: p.id, label: p.name, hint: p.detail, text: `${p.name} ${p.detail}` }))} onChoose={close} />
        </div>
      </DialogContent>
    </Dialog>
  ));
}

// `later`: how many entries are after this one. The next one closes it to a line. `answered`: once
// the choices are gone.
export function WhichPerson(props: { store: Store; which: Which; of: string; later: number; answered: () => void }) {
  // The buttons stay enabled, as a disabled one loses the focus.
  let busy = false;
  const open = () => !props.later || opened().get(keyOf(props.which)) === props.later;
  const choose = async (person: string) => {
    if (busy) return;
    busy = true;
    try { if (await attempt(() => answer(props.store, props.which, person))) props.answered(); } finally { busy = false; }
  };
  const find = () => void attempt(async () => {
    const id = await search(await choices(props.store), props.which.title);
    if (id) await choose(id);
  });
  const rows = () => [
    ...props.which.likely.map((p) => ({ label: p.name, detail: p.detail, run: () => void choose(p.id) })),
    ...(props.which.more ? [{ label: "Search people", run: find }] : []),
    { label: "Someone new", run: () => void choose("new") }
  ];
  const count = () => `${rows().length} ${rows().length === 1 ? "choice" : "choices"}`;
  return (
    <Results open={open()} onToggle={props.later ? () => openAgain(props.which, open() ? -1 : props.later) : undefined} of={props.of} listed
      line={{ icon: CircleHelp, name: props.which.title, state: count(), asks: true }}
      rows={<ResultRow icon={CircleHelp} tone="ask" name={props.which.title} below={<Choices label={props.which.title} of={rows()} />} />} />
  );
}

export const WhichPeople = (props: { store: Store; list: Which[]; of: string; later: number; answered: () => void }) => (
  <For each={props.list.map(keyOf)}>{(key) => <Show when={props.list.find((w) => keyOf(w) === key)}>{(which) => <WhichPerson store={props.store} which={which()} of={props.of} later={props.later} answered={props.answered} />}</Show>}</For>
);
