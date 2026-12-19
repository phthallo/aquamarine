// The Workflows screen (plan W1): the member's workflows, those proposed to
// them and those extensions set up, with one open in a side sheet for its
// form or its runs. Loaded on first visit (routes.ts).
import { mountScreen } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import { ModelsPanel } from "./settings/ai";
import "../styles/workflows_screen.css";

// `query`: `workflow=<id>` opens that workflow; `automate=<task|note>:<id>`
// opens a new one that starts when that record changes; `draft=<json>`
// opens a new one filled from the composer's Workflow reading.
export function workflowsScreen(store: Store, nav: Nav, query: string): Screen {
  const params = new URLSearchParams(query);
  const workflow = params.get("workflow") || undefined;
  const automate = params.get("automate") || undefined;
  const draft = params.get("draft") || undefined;
  // A reload or a saved tab must not fill a new form again.
  if (automate || draft) nav.replace("workflows");
  return mountScreen(() => <ModelsPanel store={store} part="workflows" workflow={workflow} automate={automate} draft={draft} />, "page workflows-screen");
}
