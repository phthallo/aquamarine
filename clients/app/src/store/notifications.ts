import type { NoticeAction, Notification } from "../types";
import { CRASH_SCOPE } from "../crash_queue";
import { clockNow, fmtDay, parseTime } from "../format";
import { dayOf } from "../zone";
import { CRASH_NOTICE_ID, CRASH_NOTICE_KEY, startPassed } from "./shared";
import { StoreFocus } from "./focus";

export abstract class StoreNotifications extends StoreFocus {
  // The crash report question, asked on this device as one notification
  // until it is answered here, on another device or in Settings. It is kept
  // out of onboarding and a joining member's steps, which ask it themselves.
  protected crashNotice(): Notification | null {
    const user = this._me?.user?.id;
    if (!user || !this.signedIn || !this.hasWorkspace || this.diagnosticsConsent != null) return null;
    if (this.needsOnboarding || this.needsMemberSetup || this.workspacePending) return null;
    const key = `${CRASH_NOTICE_KEY}.${user}`;
    let seen: { at: string; read: boolean } | null = null;
    try { seen = JSON.parse(localStorage.getItem(key) || "null"); } catch { /* starts over */ }
    if (!seen?.at) {
      seen = { at: new Date().toISOString(), read: false };
      try { localStorage.setItem(key, JSON.stringify(seen)); } catch { /* storage unavailable */ }
    }
    const read_at = seen.read ? seen.at : null;
    // The list redraws a row with actions when its object changes, which
    // would take the focus off its buttons.
    const last = this._crashNotice;
    if (last && last.created_at === seen.at && last.read_at === read_at) return last;
    const actions: NoticeAction[] = [{ label: "Turn on", run: () => this.setDiagnosticsConsent("granted") }, { label: "Settings", go: "settings/about/diagnostics" }];
    return this._crashNotice = { id: CRASH_NOTICE_ID, kind: "crash_reports_off", title: "Crash reports are off", body: CRASH_SCOPE, path: null, read_at, created_at: seen.at, actions };
  }

  // What a notification says under its title. A reminder names its start in
  // the workspace's zone and time format, with the day when that isn't today.
  // One without `starts_at` says what the server wrote.
  noticeBody(n: Notification) {
    const starts = parseTime(n.data?.starts_at);
    let body = n.body;
    if (starts) {
      const day = fmtDay(dayOf(starts, this.timezone), dayOf(new Date(clockNow()), this.timezone));
      const on = day === "today" ? "" : /^\w+$/.test(day) ? ` ${day}` : ` on ${day}`;
      body = `Starts at ${this.clock(n.data?.starts_at)}${on}`;
    }
    return startPassed(n) ? body?.replace(/^Starts at /, "Was due to start at ") : body;
  }

  // Adds an unread notification of this device's own; one with the same id
  // replaces it.
  notice(id: string, title: string, actions: NoticeAction[]) {
    this.notices.set(id, { id, kind: "device_notice", title, body: null, path: null, read_at: null, created_at: new Date().toISOString(), actions });
    this.changed();
  }

  // The notification answered by one of its `run` actions leaves the list.
  dismissNotice(id: string) {
    if (this.notices.delete(id)) this.changed();
  }

  protected readCrashNotice() {
    const notice = this.crashNotice();
    if (!notice || notice.read_at) return;
    try { localStorage.setItem(`${CRASH_NOTICE_KEY}.${this._me!.user.id}`, JSON.stringify({ at: notice.created_at, read: true })); } catch { /* storage unavailable */ }
    this.changed();
  }

  async markNotification(id: string, read = true) {
    if (id === CRASH_NOTICE_ID) return void this.readCrashNotice();
    const own = this.notices.get(id);
    if (own) {
      this.notices.set(id, { ...own, read_at: read ? own.read_at || new Date().toISOString() : null });
      return void this.changed();
    }
    const known = this.notifications.get(id);
    if (!known) return null;
    const notification = { ...known, read_at: read ? known.read_at || new Date().toISOString() : null };
    this.notifications.set(id, notification);
    this.enqueue({ kind: "notification.read", id, read });
    return notification;
  }

  async readAllNotifications() {
    const now = new Date().toISOString();
    for (const n of this.notifications.values()) if (!n.read_at) this.notifications.set(n.id, { ...n, read_at: now });
    for (const n of this.notices.values()) if (!n.read_at) this.notices.set(n.id, { ...n, read_at: now });
    this.readCrashNotice();
    this.enqueue({ kind: "notification.read_all" });
  }
}
