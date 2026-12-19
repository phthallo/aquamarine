// The member's best hours (G26), which the Best hours agent finds each
// week from focus sessions and done tasks. Today's timeline shows them as
// a band. Times are "HH:MM" on the workspace's clock.
import type { Store } from "./store";

export interface BestHours { start: string; end: string }

export async function fetchBestHours(store: Store): Promise<BestHours | null> {
  try {
    const page: { best_hours: BestHours | null } = await store.api.send("GET", "/best_hours", {});
    return page.best_hours;
  } catch {
    // Offline or a scoped session: no band.
    return null;
  }
}
