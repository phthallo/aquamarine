import { createSignal } from "solid-js";
import type { Store } from "../../store";
import { Button } from "~/ui/button";
import { attempt, notice } from "../../notify";
import { saveFile } from "../../platform";
import { Row } from "./row";

export function Export(props: { store: Store }) {
  const [busy, setBusy] = createSignal<string | null>(null);
  async function download(format: "json" | "zip") {
    setBusy(format);
    await attempt(async () => {
      const file = format === "zip" ? await (await import("../../markdown_export")).markdownExport(props.store) : { ...(await props.store.api.exportWorkspace(format)), skipped: 0, missing: 0 };
      if (!(await saveFile(file.filename, file.bytes, file.type))) return;
      const n = file.skipped;
      const m = file.missing;
      const left = [
        n ? (n === 1 ? "1 locked note wasn't included." : `${n} locked notes weren't included.`) : "",
        m ? (m === 1 ? "1 file couldn't be downloaded." : `${m} files couldn't be downloaded.`) : ""
      ].filter(Boolean);
      notice({ text: left.length ? `Saved ${file.filename}. ${left.join(" ")}` : `Saved ${file.filename}` });
    });
    setBusy(null);
  }
  // The files exports.ts makes, which tell what they saved themselves.
  async function run(what: string, make: (m: typeof import("../../exports")) => Promise<unknown>) {
    setBusy(what);
    await attempt(async () => make(await import("../../exports")));
    setBusy(null);
  }
  return (
    <>
      <Row label="Everything as JSON">
        <Button size="sm" variant="outline" disabled={busy() !== null} onClick={() => download("json")}>{busy() === "json" ? "Preparing" : "Download"}</Button>
      </Row>
      <Row label="Notes as Markdown" hint="A zip that opens in Obsidian.">
        <Button size="sm" variant="outline" disabled={busy() !== null} onClick={() => download("zip")}>{busy() === "zip" ? "Preparing" : "Download"}</Button>
      </Row>
      <Row label="Tasks as CSV" hint="Opens in a spreadsheet.">
        <Button size="sm" variant="outline" disabled={busy() !== null} onClick={() => run("csv", (m) => m.exportAllTasks(props.store))}>{busy() === "csv" ? "Preparing" : "Download"}</Button>
      </Row>
      <Row label="Calendar as .ics" hint="Events from 60 days ago to 400 days ahead.">
        <Button size="sm" variant="outline" disabled={busy() !== null} onClick={() => run("ics", (m) => m.exportCalendar(props.store))}>{busy() === "ics" ? "Preparing" : "Download"}</Button>
      </Row>
    </>
  );
}
