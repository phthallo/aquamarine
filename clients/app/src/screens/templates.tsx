import type { Store } from "../store";
import type { Nav } from "./shell";
import { attempt } from "../notify";

// The picker loads when asked for (importers/template_picker.tsx), to keep
// it out of the startup bundle.
const picker = () => import("../importers/ui");

// The templates to start a note from; resolves the picked one.
export async function pickTemplate(store: Store) {
  return (await picker()).pickTemplate(store);
}

// Asks for a template and opens a new note made from it.
export async function newFromTemplate(store: Store, nav: Pick<Nav, "page">) {
  return (await picker()).newFromTemplate(store, nav);
}

// Marks a note as a template, or stops using it as one.
export function setTemplate(store: Store, id: string, on: boolean) {
  return attempt(() => store.updatePage(id, { template: on }));
}
