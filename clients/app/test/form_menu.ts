import { vi } from "vitest";

const press = (el: HTMLElement) => { el.focus(); el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); };

// Opens the "…" of the form in `form` by keyboard and gives its items.
export async function formMenu(form: string): Promise<HTMLElement[]> {
  press(document.querySelector<HTMLElement>(`${form} .form-actions [aria-label="More actions"]`)!);
  return vi.waitFor(() => {
    const items = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
    return items.length ? items : Promise.reject(new Error("no menu"));
  });
}

export const itemNames = async (form: string) => (await formMenu(form)).map((i) => i.textContent?.trim());

export async function pickInForm(form: string, name: string) {
  press((await formMenu(form)).find((i) => i.textContent?.trim() === name)!);
}
