import { openExternal } from "../platform";
import { confirm } from "../screens/confirm";
import { attempt } from "../notify";

// An extension chooses the whole address, so it can put what it read into
// one. The person sees the address before anything is sent.
export async function openExtensionUrl(url: string): Promise<void> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return; }
  if (!/^(https?|mailto|tel):$/.test(parsed.protocol)) return;
  const name = parsed.host || parsed.pathname;
  if (await confirm(`Open ${name}?`, { body: url, action: "Open" })) await attempt(() => openExternal(url));
}
