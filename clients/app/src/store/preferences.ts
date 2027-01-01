import type { OnboardingStep, OnboardingUpdate, SheetPress } from "../types";
import type { SetupUpdate } from "../onboarding_plan";
import { QUIET_PREFS, type Entry, type ViewChanges, withApprovals, withViews } from "./shared";
import { StoreProjects } from "./projects";

export abstract class StorePreferences extends StoreProjects {
  async updatePreferences(prefs: Record<string, unknown>) {
    if (this.me) this.me = { ...this.me, account: { ...this.me.account, preferences: { ...this.me.account.preferences, ...prefs } } };
    // Preferences are independent of the other writes, so a burst (a colour
    // picker drag, a pane resize) folds into the queued entry that has not
    // been sent yet instead of sending one request each.
    const waiting = this.outbox.find((e): e is Extract<Entry, { kind: "prefs" }> => e.kind === "prefs" && e !== this._sending);
    const quiet = Object.keys(prefs).every((k) => QUIET_PREFS.has(k));
    if (waiting) {
      Object.assign(waiting.prefs, prefs);
      this.snapshot();
      if (quiet) this.changedQuietly();
      else this.changed();
      return;
    }
    this.enqueue({ kind: "prefs", prefs: { ...prefs } });
  }

  // Changes saved views by id. Only what changed goes to the server, so
  // another device's change to another view, or to another setting, stays.
  async updateViews(changes: ViewChanges) {
    if (this.me) {
      const { preferences } = this.me.account;
      this.me = { ...this.me, account: { ...this.me.account, preferences: { ...preferences, saved_views: withViews(preferences?.saved_views, changes) } } };
    }
    const waiting = this.outbox.find((e): e is Extract<Entry, { kind: "views" }> => e.kind === "views" && e !== this._sending);
    if (!waiting) return void this.enqueue({ kind: "views", changes });
    for (const [id, change] of Object.entries(changes)) waiting.changes[id] = change && { ...waiting.changes[id], ...change };
    this.snapshot();
    this.changed();
  }

  // Sets or, with null, removes extensions' synced approvals. Only the ids
  // in `change` go to the server, so another device's change to a different
  // extension is not overwritten.
  setExtensionApprovals(change: Record<string, object | null>) {
    if (this.me) {
      const preferences = this.me.account.preferences;
      this.me = { ...this.me, account: { ...this.me.account, preferences: { ...preferences, extensions: withApprovals(preferences?.extensions, change) } } };
    }
    const waiting = this.outbox.find((e): e is Extract<Entry, { kind: "ext_approvals" }> => e.kind === "ext_approvals" && e !== this._sending);
    if (waiting) {
      Object.assign(waiting.approvals, change);
      this.snapshot();
      this.changed();
      return;
    }
    this.enqueue({ kind: "ext_approvals", approvals: change });
  }

  // The cards of Needs you put off with Tomorrow, by key, with the day each is
  // back. Kept on this device too, so that none shows while the app starts.
  get snoozed(): Readonly<Record<string, string>> {
    const key = this.keptKey("snoozed");
    const text = (key && this.read(key)) || "{}";
    if (text !== this.snoozedText) {
      this.snoozedText = text;
      try { this.snoozedAll = JSON.parse(text); } catch { this.snoozedAll = {}; }
    }
    return this.snoozedAll;
  }
  private snoozedText = "{}";
  private snoozedAll: Record<string, string> = {};
  private keepSnoozed(all: Record<string, string>) {
    const key = this.keptKey("snoozed");
    if (key) this.write(key, Object.keys(all).length ? JSON.stringify(all) : null);
  }
  snooze(key: string, back_on: string | null) {
    const { [key]: _, ...rest } = this.snoozed;
    this.keepSnoozed(back_on ? { ...rest, [key]: back_on } : rest);
    this.outbox = this.outbox.filter((e) => e === this._sending || e.kind !== "need.snooze" || e.key !== key);
    this.enqueue({ kind: "need.snooze", key, back_on });
  }
  pressSheet(run: string, press: SheetPress) { this.enqueue({ kind: "sheet", run, press }); }
  // The server's list, with the writes still queued laid over it.
  takeSnoozed(list: { key: string; back_on: string }[]) {
    const all = Object.fromEntries(list.map((s) => [s.key, s.back_on]));
    for (const e of this.outbox) if (e.kind === "need.snooze") {
      if (e.back_on) all[e.key] = e.back_on;
      else delete all[e.key];
    }
    this.keepSnoozed(all);
    this.changed();
  }
  protected override forgetSnooze(key: string) {
    const { [key]: _, ...rest } = this.snoozed;
    this.keepSnoozed(rest);
  }

  // Onboarding writes go straight to the server: each step is validated
  // there, and finishing adds projects and starter content the client then
  // fetches with a refresh.
  onboarding() { return this.api.onboarding(); }

  async onboardingStep(step: OnboardingStep | "questions" | null, body: OnboardingUpdate | SetupUpdate) {
    const state = await this.api.updateOnboarding(step, body);
    if (this.me) {
      const { account } = this.me;
      const setup_pending = !!account.setup_pending && !state.member?.done;
      const questions_pending = !!account.questions_pending && !!state.member?.owed;
      this.me = { ...this.me, account: { ...account, onboarded: state.done, setup_pending, questions_pending, preferences: { ...this.me.account.preferences, ...state.preferences } } };
    }
    this.changed();
    if (state.done) await this.refresh();
    return state;
  }

  // After a model is connected here: opens the questions setup left for it,
  // when the server says there are some, and closes them when the model went
  // again.
  async askQuestions() {
    this.write("asking", this.me?.user.id);
    const { account } = await this.api.me();
    if (!account.questions_pending) this.endQuestions();
    else if (this.me?.account.id === account.id) {
      this.me = { ...this.me, account: { ...this.me.account, questions_pending: true } };
      this.changed();
    }
  }
  async finishQuestions(body: SetupUpdate) {
    await this.onboardingStep("questions", body);
    this.endQuestions();
  }
  // `later`: they could not load, so they are asked once the server answers.
  endQuestions(later = false) {
    if (!later) this.write("asking", null);
    if (this.me) this.me = { ...this.me, account: { ...this.me.account, questions_pending: false } };
    this.changed();
  }
}
