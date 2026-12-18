// A booking page in the visitor's own zone: every <time> in the booking
// block is rewritten from its UTC datetime, and the times are regrouped by
// the visitor's days into a row of day buttons with one day's times shown.
// Without this script the server's page lists the days in the workspace's
// zone, each collapsible.
const block = document.querySelector(".published-booking");
if (block) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const dayName = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
  const dayNumber = new Intl.DateTimeFormat(undefined, { day: "numeric" });
  const dateKey = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" });

  for (const time of block.querySelectorAll("time[datetime]")) {
    const at = new Date(time.dateTime);
    if (Number.isNaN(at.getTime())) continue;
    time.textContent = time.classList.contains("booking-on") ? dayName.format(at) : clock.format(at);
  }
  const note = block.querySelector(".booking-zone");
  if (note && zone) note.textContent = `Times in ${zone.replace(/^Etc\//, "").replaceAll("_", " ")}`;

  const fieldset = block.querySelector(".booking-days");
  const labels = fieldset ? [...fieldset.querySelectorAll(".booking-time")] : [];
  if (labels.length) {
    const days = new Map();
    for (const label of labels) {
      const at = new Date(label.querySelector("input").value);
      const key = dateKey.format(at);
      if (!days.has(key)) days.set(key, { at, labels: [] });
      days.get(key).labels.push(label);
    }
    const strip = document.createElement("div");
    strip.className = "booking-strip";
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", "Day");
    const panels = [];
    const buttons = [];
    const show = (n) => {
      panels.forEach((panel, i) => { panel.hidden = i !== n; });
      buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(i === n)));
    };
    let picked = 0;
    [...days.values()].forEach((day, n) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "booking-strip-day";
      button.setAttribute("aria-label", dayName.format(day.at));
      button.innerHTML = "<span></span><span></span>";
      button.children[0].textContent = weekday.format(day.at);
      button.children[1].textContent = dayNumber.format(day.at);
      button.addEventListener("click", () => show(n));
      strip.append(button);
      buttons.push(button);
      const panel = document.createElement("div");
      panel.className = "booking-times";
      panel.setAttribute("role", "group");
      panel.setAttribute("aria-label", dayName.format(day.at));
      panel.append(...day.labels);
      panels.push(panel);
      if (day.labels.some((label) => label.querySelector("input").checked)) picked = n;
    });
    for (const details of fieldset.querySelectorAll(".booking-day")) details.remove();
    const legend = fieldset.querySelector("legend");
    legend.after(strip, ...panels);
    show(picked);
  }
}
