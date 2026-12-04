import { createSignal } from "solid-js";
import type { Store } from "../../store";
import { Button } from "~/ui/button";
import { attempt, note } from "../../notify";
import { saveFile } from "../../platform";
import { markdownExport } from "../../markdown_export";
import { Row } from "./row";

export function Export(props: { store: Store }) {
  const [busy, setBusy] = createSignal<string | null>(null);
  async function download(format: "json" | "zip") {
    setBusy(format);
    await attempt(async () => {
      const file = format === "zip" ? await markdownExport(props.store) : { ...(await props.store.api.exportWorkspace(format)), skipped: 0 };
      if (!(await saveFile(file.filename, file.bytes, file.type))) return;
      const n = file.skipped;
      note(n ? `Saved ${file.filename}. ${n === 1 ? "1 locked note wasn't" : `${n} locked notes weren't`} included.` : `Saved ${file.filename}`);
    });
    setBusy(null);
  }
  return (
    <>
      <Row label="Everything as JSON">
        <Button size="sm" variant="outline" disabled={busy() !== null} onClick={() => download("json")}>{busy() === "json" ? "Preparing" : "Download"}</Button>
      </Row>
      <Row label="Pages as Markdown" hint="A zip that opens in Obsidian, one folder per page with subpages.">
        <Button size="sm" variant="outline" disabled={busy() !== null} onClick={() => download("zip")}>{busy() === "zip" ? "Preparing" : "Download"}</Button>
      </Row>
    </>
  );
}
