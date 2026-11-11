import type { Store } from "../store";
import type { Nav } from "./shell";
import { hostFor } from "../extensions/host";
import { viewRoute } from "../extensions/view";
import { note } from "../notify";

// Opens an extension's record in the view its reference claim names: the
// claim whose prefix starts `label`, else the extension's first.
export function openRecord(store: Store, nav: Pick<Nav, "go">, extensionId: string, recordId: string, label = "") {
  const host = hostFor(store);
  const claim = host?.referenceFor(extensionId, label);
  if (claim) return nav.go(viewRoute(extensionId, claim.view, recordId));
  const name = host?.states().find((s) => s.id === extensionId)?.manifest.name;
  note(name ? `Turn on ${name} under Settings, Extensions to open this.` : `This links to the ${extensionId} extension, which is not installed.`);
}
