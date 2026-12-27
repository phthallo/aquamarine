import * as ui from "./src/extensions/ui.js";
const { html } = ui;
const raw = (s) => new ui.Html(String(s));
const ref = (icon, text) => html`<button type="button" class="ext-ref"><span class="ref-icon" data-icon="${icon}"></span>${text}</button>`;
const hours = (m) => (m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`);
const head = () => raw(ui.recordHeader({ back: { label: "Goals", go: "" }, title: "Grow our own vegetables",
  actions: [{ label: "Mark done", action: "status" , primary: true }, { label: "Edit", icon: "pencil", go: "e" }, { label: "Drop goal", action: "drop" }, { label: "Delete goal", action: "delete", danger: true }] }));
const bar = html`<div class="g-bar"><div class="g-facts"><strong>3 of 7 tasks</strong><span>Due 30 May</span></div><progress value="3" max="7" aria-label="Tasks"></progress></div>`;
const WEEKS = [["2 Nov", 60], ["9 Nov", 150], ["16 Nov", 90], ["23 Nov", 180], ["30 Nov", 120], ["7 Dec", 45], ["14 Dec", 0], ["21 Dec", 60]];
const time = html`<section class="g-side"><div class="g-facts"><h2>Time</h2><span>1h of 3h this week</span></div><div class="g-chart">${raw(ui.chart({ type: "bar", label: "", format: hours, data: WEEKS.map(([label, value]) => ({ label, value })) }))}</div></section>`;
const why = html`<p class="g-why">Salad from the garden all summer, and something to do outside with Mum.</p>`;
const project = html`<p class="g-project">${ref("folder", "Garden plan")}</p>`;
const STEPS = [
  ["bed", "Mark out the corners of the raised bed", "“Build the raised bed” has waited 16 days", "Add task"],
  ["seeds", "Order the seeds by 8 Jan", "Seeds take about two weeks to arrive", "Set due date"]
];
const step = html`<section class="g-next" aria-label="Goal keeper">${STEPS.map(([id, text, note, yes], i) => html`<div class="g-step" data-id="${id}"${raw(i ? " hidden" : "")}><h2>${text}</h2><p>${note}</p><div class="g-actions"><button type="button" class="btn g-fill" data-do="yes">${yes}</button><button type="button" class="btn-quiet" data-do="no">Dismiss</button><span class="g-more">${i ? "" : "1 more"}</span></div></div>`)}</section>`;
const said = html`<p class="g-said" role="status" hidden><span></span><button type="button" class="btn-quiet small" data-undo>Undo</button></p>`;
const TASKS = [["seeds", "Order the seeds"], ["build", "Build the raised bed"], ["tap", "Fix the leaking tap"], ["mum", "Ask Mum for the compost bin"]];
const row = (id, t, cls = "") => html`<li data-task="${id}"${raw(cls)}><label><input type="checkbox"><span>${t}</span></label><span class="g-due"></span></li>`;
const tasks = (inline) => html`<section class="g-tasks"><h2>Open tasks</h2><ul>${inline ? STEPS.map(([id, text, note, yes]) => html`<li class="g-ghost g-step" data-id="${id}"><div><strong>${text}</strong><span>${note}</span></div><div class="g-actions"><button type="button" class="btn small" data-do="yes">${yes}</button><button type="button" class="btn-quiet small" data-do="no">Dismiss</button></div></li>`) : ""}${row("bed", STEPS[0][1], " hidden")}${TASKS.map(([id, t]) => row(id, t))}</ul></section>`;
const earlier = html`<details class="g-earlier"><summary>Earlier suggestions</summary><ul>${[["Buy potting soil", "Added"], ["Repaint the shed", "Dismissed"], ["Beds first, then the seeds", "Your answer"]].map(([a, b]) => html`<li><span>${a}</span><span>${b}</span></li>`)}</ul></details>`;
const keeper = html`<section class="g-side g-keeper"><div class="g-facts"><h2>Goal keeper</h2><button type="button" class="ext-switch" role="switch" aria-checked="true" aria-label="Goal keeper"><span class="ext-switch-thumb"></span></button></div><p class="g-checked">Checked today at 07:00</p><p class="g-offer">Suggests next steps once a day, with your AI model</p>${earlier}</section>`;

export const VIEWS2 = {
  a: html`<div class="g">${head()}${bar}${step}${said}${tasks()}<div class="g-low"><div>${time}</div><div>${why}${project}${keeper}</div></div></div>`,
  b: html`<div class="g g-two"><div class="g-main">${head()}${step}${said}${tasks()}</div><aside>${bar}${time}${keeper}${why}${project}</aside></div>`,
  c: html`<div class="g">${head()}${bar}${said}${tasks(true)}<div class="g-low"><div>${time}</div><div>${why}${project}${keeper}</div></div></div>`
};

export const CSS2 = `
.g h1 { font-size: 24px; }
.g h2 { margin: 0; font-size: var(--text-sm); font-weight: 600; color: var(--ink-2); }
.g p { margin: 0; }
.g .ext-record-head { display: flex; flex-wrap: nowrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
.g .ext-record-head > .actions { flex: none; margin-left: auto; }
.g-bar progress { appearance: none; border: 0; border-radius: 3px; overflow: hidden; background: var(--surface-2); }
.g-bar progress::-webkit-progress-bar { background: var(--surface-2); }
.g-bar progress::-webkit-progress-value { background: var(--ink-2); }
.g-bar progress::-moz-progress-bar { background: var(--ink-2); }
.g-keeper .g-facts { align-items: center; }
.g-facts { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; font-size: var(--text-sm); color: var(--ink-2); }
.g-facts strong { font-weight: 600; font-size: var(--text-base); color: var(--ink); }
.g-bar progress { display: block; width: 100%; height: 6px; margin-top: 8px; }
.g-next { margin: 20px 0 0; padding: 20px 24px; border-radius: var(--radius-lg); background: var(--surface); }
.g-next h2 { font-size: 20px; line-height: 1.3; color: var(--ink); }
.g-next p { margin-top: 4px; color: var(--ink-2); }
.g-actions { display: flex; align-items: center; gap: 6px; }
.g-next .g-actions { margin-top: 16px; }
.g-more { margin-left: auto; font-size: var(--text-sm); color: var(--ink-2); }
.g .g-fill { background: var(--accent); border-color: transparent; color: var(--accent-ink); }
.g-said { display: flex; align-items: center; gap: 8px; margin-top: 8px !important; font-size: var(--text-sm); color: var(--ink-2); }
.g-tasks { margin-top: 28px; }
.g-tasks ul, .g-earlier ul { list-style: none; margin: 4px 0 0; padding: 0; }
.g-tasks li { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 40px; border-bottom: 1px solid var(--line); }
.g-tasks li:last-child { border-bottom: 0; }
.g-tasks label { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; min-height: 40px; font-size: 15px; cursor: pointer; }
.g-due { flex: none; font-size: var(--text-sm); color: var(--ink-2); }
.g-ghost { padding: 8px 0; }
.g-ghost > div:first-child { min-width: 0; padding-left: 26px; }
.g-ghost strong { display: block; font-size: 15px; font-weight: 600; }
.g-ghost span { font-size: var(--text-sm); color: var(--ink-2); }
.g-ghost .g-actions { flex: none; }
.g-chart { --accent: var(--line-strong); margin-top: 4px; }
.g-chart figure { margin: 0; }
.g-why { font-size: var(--text-base); color: var(--ink-2); }
.g-project { margin-top: 10px !important; }
.g-low { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px 40px; margin-top: 36px; }
.g-low .g-keeper { margin-top: 24px; }
.g-checked, .g-offer { font-size: var(--text-sm); color: var(--ink-2); }
.g [data-off] .g-checked, .g .g-keeper:not([data-off]) .g-offer, .g [data-off] .g-earlier { display: none; }
.g-earlier { margin-top: 6px; font-size: var(--text-sm); color: var(--ink-2); }
.g-earlier summary { min-height: 28px; cursor: pointer; }
.g-earlier li { display: flex; justify-content: space-between; gap: 12px; padding: 4px 0; }
.g-two { display: grid; grid-template-columns: minmax(0, 1fr) 260px; gap: 48px; }
.g-two aside { display: grid; align-content: start; gap: 28px; padding-top: 34px; }
.g-two .g-project { margin-top: -18px !important; }
[data-phone="on"] .g-two, [data-phone="on"] .g-low { grid-template-columns: minmax(0, 1fr); gap: 28px; }
[data-phone="on"] .g-two aside { padding-top: 0; }
[data-phone="on"] .g-next { padding: 16px; }
[data-phone="on"] .g-actions button, [data-phone="on"] .g-tasks label, [data-phone="on"] .g-earlier summary { min-height: 44px; }
[data-phone="on"] .g-earlier summary { line-height: 44px; }
[data-phone="on"] .g-ghost { display: block; }
[data-phone="on"] .g-ghost .g-actions { padding: 8px 0 0 26px; }
`;

export const JS2 = `
(function(){var g=document.querySelector(".g");if(!g)return;var ghost=!!g.querySelector(".g-ghost"),steps=[].slice.call(g.querySelectorAll(".g-step")),next=g.querySelector(".g-next"),said=g.querySelector(".g-said"),k=g.querySelector(".g-keeper"),done=[],off=false,last=null;
var task=function(id){return g.querySelector('[data-task="'+id+'"]')};
var draw=function(){var open=steps.filter(function(s){return done.indexOf(s.dataset.id)<0});
steps.forEach(function(s){s.hidden=off||(ghost?open.indexOf(s)<0:s!==open[0])});
steps.forEach(function(s){var m=s.querySelector(".g-more");if(m)m.textContent=open.length>1?(open.length-1)+" more":""});
if(next)next.hidden=off||!open.length;said.hidden=!last};
g.addEventListener("click",function(e){var b=e.target.closest("button");if(!b)return;
if(b.dataset.do){var id=b.closest(".g-step").dataset.id,yes=b.dataset.do==="yes";done.push(id);last={id:id,yes:yes};
if(yes&&id==="bed")task("bed").hidden=false;if(yes&&id==="seeds")task("seeds").querySelector(".g-due").textContent="8 Jan";
said.firstElementChild.textContent=yes?(id==="bed"?"Task added":"Due date set"):"Dismissed";draw();said.querySelector("button").focus()}
else if("undo" in b.dataset&&last){done=done.filter(function(d){return d!==last.id});if(last.id==="bed")task("bed").hidden=true;else task("seeds").querySelector(".g-due").textContent="";last=null;draw()}
else if(b.getAttribute("role")==="switch"){off=!off;b.setAttribute("aria-checked",String(!off));k.toggleAttribute("data-off",off);last=null;draw()}});draw()})();`;
