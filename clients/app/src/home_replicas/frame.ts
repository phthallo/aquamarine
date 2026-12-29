import type { JSX } from "solid-js";

export type Mount = (slot: HTMLElement, view: () => JSX.Element, extra?: string) => void;

// Layout for the copies only: how big each one is drawn and where its parts
// sit. Colours, type and every component's own look come from the app's
// stylesheets.
export const HOME_CSS = `
:host { overflow: hidden; container-type: inline-size; }
/* The slot is the case (home.css .home-replica) and its copy a module on it. */
:host(.home-replica:not(.is-devices)) > div { border: 1px solid transparent; border-radius: var(--radius-module); background: var(--bg); overflow: clip; }
.doc { padding-top: 28px; }
.doc .title-input { pointer-events: none; }
.doc .prose { flex: none; }
.canvas-copy { display: flex; height: 100%; }
.canvas-copy > * { flex: 1; min-width: 0; min-height: 0; }
.doc .prose:has(+ .suggest-copy) { margin-bottom: 0; }
.suggest-copy { position: relative; margin-top: 4px; }
.suggest-copy > .sg-card { max-width: 380px; box-sizing: border-box; }
/* On the paragraph's last line, in the note's right padding. */
.suggest-copy-dot { position: absolute; right: -10px; top: -17px; }
.suggest-copy-words { border-radius: var(--radius-sm); background: color-mix(in srgb, var(--mark-agent) 18%, transparent); }
.search-copy { padding: 24px 28px; display: grid; gap: 12px; align-content: start; }
.search-copy header h1 { margin: 0; font-size: var(--text-page-title); }
.app-preview.is-widget .page { padding: 12px; }
/* A Today copy too short for the timeline and the daily note tray, as the
   app drops the tray in a narrow pane. */
.is-short .today-timeline > .today-tray { display: none; }
.calendar-copy, .calendar-copy .workspace, .calendar-copy .leaf, .calendar-copy .leaf-body, .calendar-copy .main, .calendar-copy .page { height: 100%; box-sizing: border-box; }
.calendar-copy .page { padding: 16px 20px; }
.mcp-copy { display: grid; gap: 8px; align-content: start; height: 100%; padding: 14px 16px; box-sizing: border-box; background: var(--bg); color: var(--ink); font-size: var(--text-sm); line-height: 1.5; }
.mcp-copy p { margin: 0; }
.mcp-copy header { display: flex; align-items: center; justify-content: space-between; padding-bottom: 8px; }
.mcp-me { justify-self: end; max-width: 90%; padding: 6px 10px; border-radius: var(--radius-lg); background: var(--surface); }
.mcp-tool { justify-self: start; display: flex; gap: 8px; padding: 2px 8px; border-radius: var(--radius-sm); background: var(--key); font: var(--text-xs) var(--font-mono); color: var(--ink-2); }
.mcp-tool span { color: var(--link); }
/* The copies are drawn whole: the app skips off-screen tree rows, which an
   inert copy never brings back. */
.page-tree:not(.detail) .tree-row { content-visibility: visible; }
/* The small copies in the knowledge base tiles. */
.is-compact .page { padding: 0; }
.is-compact .doc { padding: 16px 20px 0; }
.is-compact .note-head { display: none; }
.is-compact .title-heading { font-size: 22px; }
.is-compact .doc .prose { font-size: var(--text-base); }
.is-compact .doc .prose { margin-bottom: 0; }
.is-compact .doc .note-links { margin-top: 12px; }
.is-compact .doc .note-links ul { gap: 2px; }
.is-compact .search-copy { padding: 14px 16px; gap: 8px; }
.is-compact .search-copy header h1 { font-size: 16px; }
.side-tree-copy { padding: 12px 8px; }
/* The [[ list opens under the caret, not fixed to the window. */
.link-typing { position: relative; }
.link-typing .ref-picker { position: absolute; top: calc(100% + 2px); left: 52px; display: block; width: 200px; line-height: 1.4; }
.caret-copy { display: inline-block; width: 1.5px; height: 1.1em; margin-left: 1px; vertical-align: -0.15em; background: var(--ink); }
.devices-copy { position: relative; width: 760px; height: 500px; }
/* A desktop window: the case, with the Notes panel and the note as modules on it. */
.devices-desktop { position: absolute; inset: 0 160px 80px 0; display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: var(--gutter); padding: var(--gutter); box-sizing: border-box; background: var(--case); border-radius: calc(var(--radius-module) + var(--gutter)); box-shadow: var(--shadow); }
.devices-side { border-radius: var(--radius-module); background: var(--surface); overflow: hidden; }
.devices-main { border-radius: var(--radius-module); background: var(--bg); overflow: hidden; }
.devices-main .doc { padding: 28px 32px 0; }
/* The phone's body is the case colour, so its top bar and bottom nav run
   into the bezel as on a phone, and the note between them is edge to edge. */
.devices-phone { position: absolute; right: 0; top: 30px; width: 236px; height: 470px; overflow: hidden; border: 8px solid var(--case); border-radius: 38px; background: var(--case); box-shadow: var(--shadow); }
/* Drawn at a 390px phone's size and scaled to the frame, so the app's own
   sizes apply: the 52px bar, 44px buttons and rows, the 28px note title. */
.devices-phone-screen { display: flex; flex-direction: column; width: 390px; height: calc(100% * 390 / 220); transform: scale(calc(220 / 390)); transform-origin: 0 0; }
.devices-phone .mobile-bar { display: flex; flex: none; align-items: center; gap: 2px; height: 52px; padding: 0 4px; background: var(--case); color: var(--case-ink); }
.devices-phone .mobile-bar .icon-btn { flex: none; min-width: 44px; min-height: 44px; color: var(--case-ink-3); }
.devices-phone .mobile-bar .pane-title { font-size: 16px; font-weight: 600; color: var(--case-ink); }
.devices-phone-body { flex: 1; min-height: 0; overflow: hidden; background: var(--bg); }
.devices-phone-body .doc { padding: 12px 16px 0; }
.devices-phone-body .doc .title-heading { font-size: 28px; }
.devices-phone-body .doc .prose { font-size: var(--text-lg); }
.devices-phone .bottom-nav { flex: none; }
/* A phone-width note copy takes the app's own narrow note padding. */
@container (max-width: 520px) {
  .app-preview .page:has(.doc) { padding: 0; }
  .doc { padding: 20px 20px 0; }
  .doc .prose { font-size: var(--text-base); }
}
@container (max-width: 700px) {
  .devices-copy { width: 100%; }
  .devices-desktop { display: none; }
  .devices-phone { position: relative; inset: auto; margin: 0 auto; }
}
`;
