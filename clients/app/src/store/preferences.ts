import type { OnboardingStep, OnboardingUpdate } from "../types";
import { QUIET_PREFS, type Entry, withApprovals } from "./shared";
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

  // Sets or, with null, removes one extension's synced approval. Only that
  // id goes to the server, so another device's change to a different
  // extension is not overwritten.
  setExtensionApproval(id: string, approval: object | null) {
    const change = { [id]: approval };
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

  // Onboarding writes go straight to the server: each step is validated
  // there, and finishing adds projects and starter content the client then
  // fetches with a refresh.
  onboarding() { return this.api.onboarding(); }

  async onboardingStep(step: OnboardingStep | null, body: OnboardingUpdate) {
    const state = await this.api.updateOnboarding(step, body);
    if (this.me) {
      const setup_pending = !!this.me.account.setup_pending && !state.member?.done;
      this.me = { ...this.me, account: { ...this.me.account, onboarded: state.done, setup_pending, preferences: { ...this.me.account.preferences, ...state.preferences } } };
    }
    this.changed();
    if (state.done) await this.refresh();
    return state;
  }
}
