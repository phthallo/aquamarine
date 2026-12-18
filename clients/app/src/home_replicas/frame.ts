import type { JSX } from "solid-js";

export type Mount = (slot: HTMLElement, view: () => JSX.Element, extra?: string) => void;

// Layout for the copies only: how big each one is drawn and where its parts
// sit. Colours, type and every component's own look come from the app's
// stylesheets.
export const HOME_CSS = `
:host { overflow: hidden; container-type: inline-size; }
.doc { padding-top: 28px; }
.doc .title-input { pointer-events: none; }
.doc .prose { flex: none; }
.canvas-copy { display: flex; height: 100%; }
.canvas-copy > * { flex: 1; min-width: 0; min-height: 0; }
.doc .prose:has(+ .suggest-copy) { margin-bottom: 0; }
.suggest-copy { position: relative; margin-top: 4px; max-width: 380px; }
.search-copy { padding: 24px 28px; display: grid; gap: 12px; align-content: start; }
.search-copy header h1 { margin: 0; font-size: var(--text-xl, 22px); }
.app-preview.is-widget .page { padding: 12px; }
/* A Today copy too short for the timeline and the daily note tray, as the
   app drops the tray in a narrow pane. */
.is-short .today-timeline > .today-tray { display: none; }
.calendar-copy, .calendar-copy .workspace, .calendar-copy .leaf, .calendar-copy .leaf-body, .calendar-copy .main, .calendar-copy .page { height: 100%; box-sizing: border-box; }
.calendar-copy .page { padding: 16px 20px; }
.mcp-copy { display: grid; gap: 8px; align-content: start; height: 100%; padding: 14px 16px; box-sizing: border-box; background: var(--bg); color: var(--ink); font-size: var(--text-sm); line-height: 1.5; }
.mcp-copy p { margin: 0; }
.mcp-copy header { display: flex; align-items: center; justify-content: space-between; padding-bottom: 8px; border-bottom: 1px solid var(--line); }
.mcp-me { justify-self: end; max-width: 90%; padding: 6px 10px; border-radius: var(--radius-lg); background: var(--surface-2); }
.mcp-tool { justify-self: start; display: flex; gap: 8px; padding: 2px 8px; border: 1px solid var(--line); border-radius: 999px; font: var(--text-xs) var(--font-mono); color: var(--ink-2); }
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
.is-compact .doc .backlinks { margin-top: 4px; }
.is-compact .doc .backlinks a { padding: 1px 0; }
.is-compact .search-copy { padding: 14px 16px; gap: 8px; }
.is-compact .search-copy header h1 { font-size: 18px; }
.side-tree-copy { padding: 12px 8px; }
/* The [[ list opens under the caret, not fixed to the window. */
.link-typing { position: relative; }
.link-typing .ref-picker { position: absolute; top: calc(100% + 2px); left: 52px; display: block; width: 200px; line-height: 1.4; }
.caret-copy { display: inline-block; width: 1.5px; height: 1.1em; margin-left: 1px; vertical-align: -0.15em; background: var(--ink); }
.devices-copy { position: relative; width: 760px; height: 500px; }
.devices-desktop { position: absolute; inset: 0 160px 80px 0; display: grid; grid-template-columns: 200px minmax(0, 1fr); border: 1px solid var(--line); border-radius: 14px; box-shadow: 0 30px 50px -24px rgb(2 6 18 / 0.35); }
.devices-side { background: var(--surface-2); border-right: 1px solid var(--line); overflow: hidden; }
.devices-main { overflow: hidden; }
.devices-main .doc { padding: 28px 32px 0; }
.devices-phone { position: absolute; right: 0; top: 30px; width: 236px; height: 470px; overflow: hidden; border: 8px solid #0a1633; border-radius: 38px; box-shadow: 0 30px 50px -20px rgb(2 6 18 / 0.45); }
/* Drawn at a 390px phone's size and scaled to the frame, so the app's own
   sizes apply: the 48px bar, 44px buttons and rows, the 26px note title. */
.devices-phone-screen { display: flex; flex-direction: column; width: 390px; height: calc(100% * 390 / 220); transform: scale(calc(220 / 390)); transform-origin: 0 0; }
.devices-phone .mobile-bar { display: flex; flex: none; align-items: center; gap: 2px; height: 48px; padding: 0 4px; border-bottom: 1px solid var(--line); background: var(--surface-2); }
.devices-phone .mobile-bar .icon-btn { flex: none; }
.devices-phone .mobile-bar .pane-title { font-size: var(--text-lg); }
.devices-phone-body { flex: 1; min-height: 0; overflow: hidden; }
.devices-phone-body .doc { padding: 12px 16px 0; }
.devices-phone-body .doc .title-heading { font-size: var(--text-page-title); }
.devices-phone-body .doc .prose { font-size: var(--text-lg); }
.devices-phone .ai-review-bar { display: flex; flex: none; align-items: center; justify-content: space-between; gap: 12px; min-height: 44px; padding: 0 16px; border-top: 1px solid var(--line); background: var(--surface-2); color: var(--ink-2); font-size: var(--text-sm); }
.devices-phone .ai-review-go { color: var(--accent-text); font-weight: 600; }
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
