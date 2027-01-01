import { createEffect, createSignal, on, For, Show } from "solid-js";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import { X } from "lucide-solid";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { Segmented } from "~/ui/segmented";
import { IconButton } from "~/ui/icon-button";
import { ThemeSwatch } from "~/ui/theme-swatch";
import { attempt, notice } from "../../notify";
import { saveFile } from "../../platform";
import { confirm } from "../confirm";
import { MoreMenu, Row } from "./row";
import { TOKENS, applyTheme, cleanSaved, cleanSchemeTokens, isStyle, contrast, type Preset, type Scheme, type PresetFamily, type SchemeTokens, type ThemeSnapshot, type Tokens } from "../../theme";
import { activeScheme, exportTheme, familyVariant, importTheme, matchingPreset, presetFamilies, presetPrefs, snapshot, snapshotPrefs, swatchColors } from "../../theme_edit";

// The Default family's three are their own tiles, first: System, Light, Dark.
const families = presetFamilies().flatMap((f) => (f.name === "Default" ? f.presets.map((p) => ({ name: p.variant!, presets: [p] })) : [f]));
const GROUPS = [
  { label: "Colours", families: families.filter((f) => !f.presets.some(isStyle)) },
  { label: "Styles", families: families.filter((f) => f.presets.some(isStyle)) }
];

// Each tile is drawn in its preset's own colours. A preset with one scheme
// (Paper and Mono are light only) stays in that scheme under any theme, since
// that is what picking it gives; System and the families follow the scheme in use.
export function PresetButton(props: { preset: Preset; label: string; pressed: boolean; onClick: () => void }) {
  const t = () => swatchColors(props.preset);
  return (
    <button
      type="button"
      class="preset"
      aria-pressed={props.pressed}
      style={{ "--p-bg": t().bg, "--p-line": t().line, "--p-ink": t().ink }}
      onClick={() => props.onClick()}
    ><ThemeSwatch class="swatches" colors={t()} />{props.label}</button>
  );
}

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

function hex6(value: string): string | null {
  const v = value.trim();
  if (!HEX.test(v)) return null;
  return v.length === 4 ? "#" + [...v.slice(1)].map((c) => c + c).join("") : v.toLowerCase();
}

function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error("Could not read that file"));
    reader.readAsText(file);
  });
}

// Presets keep the default accent, so a preset's style names it instead.
function describe(snap: ThemeSnapshot) {
  return `${snap.look.theme}, ${snap.style ? `${snap.style} style` : snap.look.accent}`;
}

// Every change saves as it is made. Dragging a colour picker previews
// without saving until the picker closes.
export function ThemeEditor(props: { store: Store; part: "presets" | "colours" | "saved" }) {
  const store = useStore(props.store);
  const prefs = () => store().preferences;
  const scheme = () => activeScheme(String(prefs().theme || "system"));
  // The scheme the colour fields edit; the one on screen until another is picked.
  const [picked, setPicked] = createSignal<Scheme | null>(null);
  const editing = () => picked() ?? scheme();
  const onScreen = () => editing() === scheme();
  const all = () => cleanSchemeTokens(prefs().theme_tokens);
  const tokens = (): Tokens => all()[editing()] || {};
  const saved = () => cleanSaved(prefs().themes);
  const preset = () => matchingPreset(prefs());
  const activeFamily = () => families.find((f) => f.presets.some((p) => p.id === preset()?.id));
  // A family's card shows the variant in use, or the one picking it would apply.
  const shownVariant = (f: PresetFamily) => (activeFamily() === f ? preset()! : familyVariant(f, scheme()));
  const withVariants = () => {
    const f = activeFamily();
    return f && f.presets.length > 1 ? f : undefined;
  };
  const [name, setName] = createSignal("");
  let picker!: HTMLInputElement;

  const save = (patch: Record<string, unknown>) => attempt(() => props.store.updatePreferences(patch));

  function withToken(key: string, value: string): SchemeTokens {
    const next = { ...tokens() };
    if (value.trim()) next[key] = value.trim(); else delete next[key];
    const schemes = { ...all() };
    if (Object.keys(next).length) schemes[editing()] = next; else delete schemes[editing()];
    return schemes;
  }
  const setToken = (key: string, value: string) => save({ theme_tokens: withToken(key, value) });
  const previewToken = (key: string, value: string) => {
    const preview = { ...prefs(), theme_tokens: withToken(key, value) };
    applyTheme(document, preview);
    void import("../../extensions/frame_host").then((m) => m.previewFrameLook(preview));
  };

  // The computed value stands in for a blank field, and seeds the colour
  // picker. It is read a microtask after the preferences change, once the
  // app's effect has put them on the document.
  const [applied, setApplied] = createSignal(0);
  createEffect(on(prefs, () => queueMicrotask(() => setApplied((n) => n + 1))));
  // The other scheme's own values are not on the document, so its blank
  // fields show no value.
  const computed = (key: string) => {
    applied();
    return onScreen() ? getComputedStyle(document.documentElement).getPropertyValue(`--${key}`).trim() : "";
  };
  const swatch = (key: string) => hex6(tokens()[key] || "") || hex6(computed(key)) || "#888888";
  // Text pairs below WCAG AA (4.5:1) in the scheme being edited.
  const lowContrast = () => {
    const colour = (key: string) => hex6(tokens()[key] || "") || hex6(computed(key));
    return ([["ink", "bg"], ["ink-2", "bg"], ["accent-ink", "accent"]] as const).flatMap(([fg, bg]) => {
      const [a, b] = [colour(fg), colour(bg)];
      if (!a || !b) return [];
      const ratio = contrast(a, b);
      const label = (k: string) => TOKENS.find((t) => t.key === k)!.label;
      return ratio < 4.5 ? [`${label(fg)} on ${label(bg)} is ${ratio.toFixed(1)}:1`] : [];
    });
  };

  function saveCurrent() {
    const n = name().trim();
    if (!n) return;
    save({ themes: { ...saved(), [n]: snapshot(prefs()) } });
    setName("");
  }

  async function exportSnapshot(n: string, snap: ThemeSnapshot) {
    const file = `${n.replace(/[\\/:*?"<>|]/g, "-")}.theme.json`;
    const bytes = new TextEncoder().encode(exportTheme(n, snap));
    if (await saveFile(file, bytes, "application/json")) notice({ text: `Saved ${file}` });
  }

  const replacesCss = (snap: ThemeSnapshot) => {
    const live = String(prefs().custom_css || "");
    return !!snap.css.trim() && !!live.trim() && live !== snap.css;
  };

  async function apply(n: string) {
    const snap = saved()[n];
    if (replacesCss(snap) && !(await confirm(`Replace your custom CSS with the CSS of "${n}"?`, { action: "Apply" }))) return;
    save(snapshotPrefs(snap));
  }

  async function importFile(file: File | undefined) {
    if (!file) return;
    try {
      const { name: n, snapshot: snap } = importTheme(await readText(file));
      const replaces = replacesCss(snap) ? " It replaces your custom CSS." : "";
      const body = `Custom CSS can restyle or hide any part of the app, and load images or fonts from the web.${replaces}`;
      if (snap.css.trim() && !(await confirm(`Import "${n}" with its custom CSS?`, { action: "Import", body }))) return;
      if (await save({ ...snapshotPrefs(snap), themes: { ...saved(), [n]: snap } })) notice({ text: `Imported ${n}` });
    } catch (e) {
      notice({ kind: "failed", text: (e as Error).message });
    } finally {
      picker.value = "";
    }
  }

  async function remove(n: string) {
    if (!(await confirm(`Delete the theme "${n}"?`, { action: "Delete", danger: true }))) return;
    const rest = { ...saved() };
    delete rest[n];
    save({ themes: rest });
  }

  return (
    <>
      <Show when={props.part === "presets"}>
        <div class="row block">
          <div class="hint">Styles also change the font or frame colour.</div>
          <For each={GROUPS}>{(g) => (
            <div class="preset-group">
              <span class="preset-group-label group-label" id={`preset-group-${g.label}`}>{g.label}</span>
              <div class="preset-grid" role="group" aria-labelledby={`preset-group-${g.label}`}>
                <For each={g.families}>{(f) => (
                  <PresetButton
                    preset={shownVariant(f)}
                    label={f.name}
                    pressed={activeFamily()?.name === f.name}
                    onClick={() => activeFamily()?.name !== f.name && save(presetPrefs(familyVariant(f, scheme())))}
                  />
                )}</For>
              </div>
            </div>
          )}</For>
          <Show when={withVariants()}>{(f) => (
            <div class="preset-grid variants" role="group" aria-label={`${f().name} variants`}>
              <For each={f().presets}>{(p) => (
                <PresetButton preset={p} label={p.variant || p.name} pressed={preset()?.id === p.id} onClick={() => save(presetPrefs(p))} />
              )}</For>
            </div>
          )}</Show>
        </div>
      </Show>
      <Show when={props.part === "colours"}>
        <div class="row block tokens">
          <div class="token-scheme">
            <Segmented<Scheme> label="Scheme" options={[["light", "Light"], ["dark", "Dark"]]} value={editing()} onChange={setPicked} />
            <span class="hint">A blank field keeps the theme's own value.</span>
          </div>
          <div class="token-grid">
            <For each={TOKENS}>{(t) => (
              <div class="token-field">
                <span class="name" title={`--${t.key}`}>{t.label}</span>
                <Show when={t.kind === "color"}>
                  <input
                    type="color"
                    value={swatch(t.key)}
                    aria-label={`${t.label} colour`}
                    onInput={(e) => previewToken(t.key, e.currentTarget.value)}
                    onChange={(e) => setToken(t.key, e.currentTarget.value)}
                  />
                </Show>
                <input
                  type="text"
                  aria-label={t.label}
                  value={tokens()[t.key] || ""}
                  placeholder={computed(t.key)}
                  spellcheck={false}
                  onChange={(e) => setToken(t.key, e.currentTarget.value)}
                />
                <Show when={tokens()[t.key]} fallback={<span class="clear" />}>
                  <IconButton size="sm" class="clear" label={`Reset ${t.label}`} title="Reset" onClick={() => setToken(t.key, "")}><X size={16} /></IconButton>
                </Show>
              </div>
            )}</For>
          </div>
          <div class="theme-sample" aria-hidden="true">
            <div class="preview-page">
              <div class="preview-card">
                <b>Page title</b>
                <span class="muted">Muted text and a <a>link</a></span>
                <span class="btn-primary">Button</span>
              </div>
              <div class="preview-raised">Raised surface</div>
            </div>
          </div>
          <Show when={lowContrast().length}>
            <div class="row-warning" role="status">Hard to read: {lowContrast().join("; ")}. Aim for at least 4.5:1.</div>
          </Show>
        </div>
      </Show>
      <Show when={props.part === "saved"}>
        <Row label="Save the current look" block>
          <div class="row">
            <input type="text" placeholder="Name" aria-label="Theme name" maxlength={60} value={name()} onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && saveCurrent()} />
            <Button size="sm" variant="outline" onClick={saveCurrent} disabled={!name().trim()}>Save current</Button>
            <Button size="sm" variant="outline" onClick={() => picker.click()}>Import</Button>
            <Button size="sm" variant="outline" onClick={() => exportSnapshot(name().trim() || "Theme", snapshot(prefs()))}>Export…</Button>
            <input ref={picker} type="file" accept=".json,application/json" hidden aria-label="Theme file" onChange={(e) => importFile(e.currentTarget.files?.[0])} />
          </div>
        </Row>
        <For each={Object.keys(saved())} fallback={<EmptyState size="line" title="No saved themes" />}>{(n) => (
          <Row label={n} hint={describe(saved()[n])}>
            <div class="row">
              <Button size="sm" variant="outline" onClick={() => apply(n)}>Apply</Button>
              <MoreMenu label={`${n} actions`} actions={[{ label: "Export…", run: () => exportSnapshot(n, saved()[n]) }, { label: "Delete", run: () => remove(n) }]} />
            </div>
          </Row>
        )}</For>
      </Show>
    </>
  );
}
