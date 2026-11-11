// The recovery code window. Its capability allows only keys_recovery_code
// and closing itself, and the code goes straight to the Rust key store.
import "../../../app/assets/stylesheets/application.css";
import "./styles/ui.css";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

const form = document.querySelector("form")!;
const input = document.querySelector<HTMLInputElement>("#code")!;
const error = document.querySelector<HTMLElement>("#error")!;

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const code = input.value;
  input.value = "";
  try {
    await invoke("keys_recovery_code", { code });
  } catch (err) {
    error.textContent = (err as { message?: string })?.message ?? String(err);
  }
});

document.querySelector("#cancel")!.addEventListener("click", () => getCurrentWindow().close());
