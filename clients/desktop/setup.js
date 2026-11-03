const form = document.getElementById("form");
const server = document.getElementById("server");
const status = document.getElementById("status");

aquaticDesktop.settings().then((s) => { server.value = s.server || ""; });

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  let url;
  try {
    url = new URL(server.value.trim()).origin;
  } catch {
    status.textContent = "Enter an address that starts with http";
    status.className = "error";
    return;
  }
  status.textContent = "Checking";
  status.className = "";
  try {
    const response = await fetch(`${url}/up`);
    if (!response.ok) throw new Error();
  } catch {
    status.textContent = "Can't reach that server";
    status.className = "error";
    return;
  }
  await aquaticDesktop.setServer(url);
});
