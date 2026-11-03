const text = document.getElementById("text");
const status = document.getElementById("status");

async function add() {
  const value = text.value.trim();
  if (!value) return;
  status.textContent = "Adding";
  status.className = "";
  try {
    const result = await aquaticDesktop.capture(value);
    text.value = "";
    const n = result.tasks.length;
    status.textContent = n === 1 ? "Added" : `Added ${n}`;
    status.className = "ok";
    setTimeout(() => aquaticDesktop.closeCapture(), 600);
  } catch (e) {
    status.textContent = e.message.includes("unauthorized") ? "Sign in to Aquatic first" : "Couldn't add that";
    status.className = "error";
  }
}

document.getElementById("add").addEventListener("click", add);
text.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); add(); }
  if (event.key === "Escape") aquaticDesktop.closeCapture();
});
window.addEventListener("focus", () => text.focus());
