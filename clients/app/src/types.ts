// Records as the API serializes them. Fields the client never reads are
// left to the index signature.
import type { Allowed } from "./screens/settings/agent_allowed";
import type { Level } from "./workflow_levels";

// What a task was made from, as the server read it from the service or the
// extension gave it (`TaskSource` in aquamarine-core). Every text is somebody
// else's: shown as plain text only.
export interface TaskSource {
  // A listed service's key, such as "slack".
  service?: string;
  extension?: string;
  name: string;
  url?: string;
  person?: string;
  person_id?: string;
  person_unconfirmed?: boolean;
  place?: string;
  kind?: "pull_request" | "issue";
  number?: number;
  subject?: string;
  // A time in UTC, or a day as YYYY-MM-DD; `date_kind` says of what.
  date?: string;
  date_kind?: string;
  channel_id?: string;
  message_ts?: string;
  thread_id?: string;
  record_id?: string;
}

export interface Task {
  id: string;
  title: string;
  // `wont_do`: closed without being finished. See task_status.ts.
  status: "inbox" | "planned" | "done" | "wont_do";
  position?: number;
  parent_id?: string | null;
  project_id?: string | null;
  page_id?: string | null;
  // The HH:MM stamp of the journal entry in page_id the task came from.
  source_anchor?: string | null;
  // Only sent, as in JournalSource.
  entry_read?: false | undefined;
  // The name of the agent's token that made the task, when one did.
  created_by?: string | null;
  // What made it, as the server knows it: a token's name can't make a
  // workflow of a client. Missing from an older server: not a workflow.
  created_by_kind?: "client" | "workflow" | null;
  // The extension whose own token made the task.
  extension_id?: string | null;
  source?: TaskSource | null | undefined;
  subtasks_done?: number;
  subtasks_total?: number;
  tags: string[];
  notes?: string | null;
  location?: string | null;
  category?: string | null;
  // Extension records this links, each "<extension>/<record id>".
  record_refs?: string[];
  priority?: number;
  board_column?: number;
  due_on?: string | null;
  scheduled_at?: string | null;
  // When the block ends: the start plus the duration, or the default block.
  scheduled_end?: string | null;
  // The id of the time in `scheduled_at`, when it isn't the task's own, and
  // the task's other times (task_times.ts).
  time_id?: string | null;
  other_times?: TaskTime[];
  // Only sent, beside `scheduled_at`: the change is of this occurrence of a
  // repeating task, and the next keeps the clock time.
  this_one_only?: boolean;
  duration_minutes?: number | null;
  // The last length the person set; Autoplan and focus never change it.
  estimated_minutes?: number | null;
  // How long the person says the done task took.
  actual_minutes?: number | null;
  recurrence?: string | null;
  // The next occurrence counts from the completion day, not the due date.
  repeat_from_completion?: boolean;
  // Minutes before the scheduled time, or before "Work starts" on the due date,
  // that the server sends a reminder.
  reminder_minutes?: number | null;
  // The user id of the member the task is for; null is anyone's.
  assignee_id?: string | null;
  // Until then the task stays off Today, the task lists and autoplan.
  snoozed_until?: string | null;
  // The ids of the tasks to finish first.
  blocked_by?: string[];
  completed_at?: string | null;
  paused_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

// One of a task's times beside the one in `scheduled_at`.
export interface TaskTime {
  id: string;
  starts_at: string;
  ends_at: string;
  minutes: number | null;
  done: boolean;
}

// `POST /tasks/autoplan`: the tasks given a time (or that would be, in a
// preview) and the ones left without one.
export interface AutoplanPlacement {
  id: string;
  title: string;
  scheduled_at: string;
  duration_minutes: number;
  // Set when Autoplan filled the length in rather than taking the task's
  // own, with what it read: similar titles, the project, all tasks, or
  // the default length.
  given_minutes?: number | null;
  given_from?: { kind: "similar" | "project" | "all" | "default"; count: number | null } | null;
}
export interface AutoplanUnplaced {
  id: string;
  title: string;
  duration_minutes: number;
  reason: "too_long" | "no_room" | "hours_over" | "no_work_days" | "due_date" | "blocks" | "blocked" | "ai_hours"
    // The app's own word for "due_date" on a task already past due (screens/autoplan.tsx).
    | "overdue";
}
export interface Autoplan {
  from: string;
  to: string;
  preview: boolean;
  // Every day asked for is before today, so nothing was planned.
  past: boolean;
  planned: number;
  // Sent placements whose time was taken, so they were planned again.
  moved: number;
  placements: AutoplanPlacement[];
  unplaced: AutoplanUnplaced[];
  // How many of the tasks get another length with `realistic`.
  realistic?: number;
}

// What the server's capture parser reads out of a title.
export interface Parsed {
  title: string;
  due_on: string | null;
  scheduled_at: string | null;
  duration_minutes: number | null;
  priority: number;
  tags: string[];
  project_id: string | null;
  recurrence: string | null;
  // Only for an event's title: the repeat it names, as a rule.
  repeat?: string | null;
  location: string | null;
  // Only for a line of several sentences: those that aren't the title.
  notes?: string | undefined;
  // Only for a task's line: the member an "@name" in it names, by user id.
  assignee_id?: string | null;
  // Only for the tasks of indented lines: the id to make a task with, and
  // that of the task it is a subtask of.
  id?: string;
  parent_id?: string;
}

// What an answer to a card of `asks.rs` makes (moments::Make in
// aquamarine-core). In a reply's, `title` is empty: it is what was typed.
export type MomentMake =
  | { type: "task"; title: string; due_on: string | null; time?: string; project_id: string | null; tag: string | null; refs: string[] }
  | { type: "event"; title: string; day: string; time: string | null; minutes: number; refs: string[] }
  | { type: "goal" | "note"; title: string }
  | { type: "course"; title: string; term: string }
  | { type: "term"; title: string; starts: string; ends: string };
export interface MomentAnswer { label: string; detail?: string; on?: boolean; make: MomentMake[]; done?: string }
// A card that the app asks by itself: moments::Card with its kind and last day.
export interface MomentCard {
  kind: string; until: string | null; title: string; place?: string; why: string; row: string; on?: string;
  mark: "people" | "study" | "goal" | "project" | "date"; answers: MomentAnswer[]; ticks?: boolean; reply: MomentMake; ai?: boolean;
}

export interface CalendarEvent {
  id: string;
  title: string;
  starts_at: string;
  ends_at: string;
  all_day?: boolean;
  location?: string | null;
  meeting_url?: string | null;
  // Markdown.
  description?: string | null;
  record_refs?: string[];
  // "aquamarine" for events made here; anything else came from a connected calendar.
  source?: string;
  // End-to-end encrypted, and this device has no key: the text fields are null.
  locked?: boolean;
  task_id?: string | null;
  tags?: string[];
  // An extension's event, linked to one of its records.
  extension_id?: string | null;
  record_id?: string | null;
  // The rule a repeating event follows (see recurrence.ts). Each occurrence
  // keeps the event's id, with its own `starts_at` and `ends_at` and the
  // event's own in `series_starts_at` and `series_ends_at`.
  recurrence?: string | null;
  series_starts_at?: string | null;
  series_ends_at?: string | null;
  // Days (YYYY-MM-DD, on the event's clock) whose occurrence is skipped.
  excluded_dates?: string[];
  // On an event that replaces one occurrence of a repeating event: that
  // event's id and the day it replaces.
  series_id?: string | null;
  original_date?: string | null;
  // The start of the occurrence a member finished on Today (`eventDone` in
  // today_timeline.ts).
  done_start?: string | null;
  // The journal entry that Capture made it from.
  page_id?: string | null;
  source_anchor?: string | null;
  // IANA zone the times were entered in; null on imported events.
  timezone?: string | null;
  // When the member is reminded, in the words of `event_reminder`: "off", or
  // minutes before it starts. Theirs alone, and absent until they choose one:
  // the event then follows that setting.
  reminder?: string | null;
  updated_at?: string;
  // Only on an event from a calendar feed (source "feed"), which can't be changed here.
  feed?: { id: string; name: string; colour: string };
  read_only?: boolean;
  // Where the event stands with Google. Only while the workspace sends its
  // events there, and never on a feed's event or one standing for a task.
  google_sync?: "synced" | "pending" | "refused" | "repeating" | "encrypted" | "not_sent" | undefined;
}

// The note a member chose as agent instructions, and `text`: exactly what
// their outside agents would get of it, whether approved or not.
export interface AgentInstructionsPanel {
  note: string | null;
  title: string | null;
  state: "none" | "encrypted" | "archived" | "empty" | "not_approved" | "changed" | "approved";
  text: string | null;
  digest: string | null;
  // `text` holds only the start of the note.
  cut: boolean;
}

// A calendar subscribed to by ICS or webcal link. The link itself is never
// sent back, only its host.
export interface CalendarFeed {
  id: string;
  name: string;
  host: string;
  colour: string;
  visible: boolean;
  synced_at: string | null;
  checked_at: string | null;
  // Set once three fetches in a row have failed.
  error: string | null;
  created_at: string;
}

// One day of the calendar endpoint: events, tasks scheduled that day and
// unscheduled tasks due that day.
export interface CalendarDay {
  date: string;
  events: CalendarEvent[];
  scheduled: Task[];
  due: Task[];
}

export interface Calendar {
  from: string;
  to: string;
  today: string;
  // The workday's hours with one on each side, as the grid shows them.
  hours: number[];
  days: CalendarDay[];
}

// What the today endpoint answers for one date.
export interface Today {
  date: string;
  scheduled: Task[];
  due: Task[];
  overdue: Task[];
  events: CalendarEvent[];
  routines: (Routine & { finish_by?: string | null })[];
  inbox_count: number;
  next_task: Task | null;
}

export interface Project {
  id: string;
  name: string;
  color?: string | null;
  keyword?: string | null;
  other_names?: string[];
  page_id?: string | null;
  position?: number;
  archived_at?: string | null;
  updated_at?: string;
  // Sent with a project that an import makes; the server never answers it.
  imported?: boolean;
}

export type PageKind = "page" | "folder" | "section" | "canvas";

export interface PagePublication {
  path: string;
  // A custom domain's host; absent on the main address.
  domain?: string | null;
  live: boolean;
  stale: boolean;
  // A live form that can't take answers, such as when its extension's update
  // requires a field that a form can't show.
  closed?: boolean;
  published_at: string;
}

export const PUBLICATION_DISPLAY = ["author", "edited", "published", "outline", "counts", "properties", "badge"] as const;
export type PublicationDisplay = Record<(typeof PUBLICATION_DISPLAY)[number], boolean>;

export interface Publication extends PagePublication {
  id: string;
  slug: string;
  author_name: string | null;
  display: PublicationDisplay;
  edited_at: string | null;
  taken_down_at: string | null;
  takedown_reason: string | null;
  expires_at: string | null;
  password: boolean;
  domain_id: string | null;
  use_custom_css: boolean;
  kind?: PublicationKind | "canvas";
  options?: PublicationOptions;
  // The labels of the fields a form gets when it is published again, when
  // its collection no longer has any that it was published with.
  replacement_fields?: string[];
}

// What a note is published as: itself, a page that takes booking requests,
// a form that adds records to an extension's collection, or a gallery of
// its images.
export type PublicationKind = "page" | "booking" | "form" | "gallery";
export interface PublicationOptions { minutes?: number; days?: number; extension_id?: string; collection?: string; fields?: string[] }

// One link the pre-publish check found. `blocking` ones go grey for
// visitors; the rest are information.
export interface PublicationCheckItem {
  kind: "link" | "embed" | "properties" | "live_list";
  title: string;
  reason: string;
  blocking: boolean;
  // Of the web page that readers are sent to in place of a saved copy.
  host?: string;
}

// Fields PUT and PATCH accept. An empty password removes it; an empty
// expires_at clears it.
export interface PublicationSettings {
  display?: Partial<PublicationDisplay>;
  password?: string;
  expires_at?: string;
  slug?: string;
  domain_id?: string;
  use_custom_css?: boolean;
  kind?: PublicationKind;
  options?: PublicationOptions;
}

export interface PublishingDomain {
  id: string;
  host: string;
  status: "pending" | "verified" | "failed";
  failure: string | null;
  checked_at: string | null;
  verified_at: string | null;
  records: { type: string; name: string; value: string }[];
  publications: { title: string; path: string; live: boolean }[];
}

// Earlier text of a note, as `GET /pages/:id/versions` lists it.
export interface PageVersion {
  id: string;
  // When the note last held this text.
  saved_at: string;
  name?: string;
  // Set by the device: `name` stands in for one that it can't show.
  unreadable?: boolean;
  // A sealed name, for the device to open.
  ciphertext?: string;
  key_version?: number;
}

// One version; a sealed one comes as its ciphertext, for the device to open.
export interface PageVersionText {
  id: string;
  saved_at: string;
  page_id: string;
  title?: string;
  body?: string;
  ciphertext?: string;
  key_version?: number;
}

export interface Page {
  id: string;
  kind?: PageKind;
  publication?: PagePublication | null;
  title: string;
  body?: string;
  parent_id?: string | null;
  icon?: string | null;
  favorite?: boolean;
  template?: boolean;
  // Made by the AI from "make ..." and not yet kept or discarded.
  draft?: boolean;
  archived_at?: string | null;
  updated_at?: string;
  // When the content last changed; a move or reorder leaves it.
  edited_at?: string;
  // Who made that change, in a workspace with more than one member.
  edited_by?: { id: string; name: string };
  tags: string[];
  links: string[];
  // From the frontmatter; the server keeps none for an encrypted note.
  aliases?: string[];
  // End-to-end encrypted, and this device has no key: `body` is null.
  locked?: boolean;
  position?: number;
  // From the frontmatter.
  category?: string | null;
  date?: string | null;
  // Client only: the body is being fetched.
  loading?: boolean;
}

export interface RoutineStep {
  id?: string;
  name: string;
  icon?: string | null;
  estimated_seconds: number;
  optional?: boolean;
  position?: number;
  page_id?: string | null;
  predicted_seconds?: number;
}

// A step sent to the server: an id updates a step, `_destroy` removes it,
// no id adds one.
export type RoutineStepAttrs = Partial<RoutineStep> & { _destroy?: boolean };

export interface Routine {
  id: string;
  name: string;
  icon?: string | null;
  color?: string | null;
  // "HH:MM" or null.
  finish_by?: string | null;
  days?: string[];
  position?: number;
  steps?: RoutineStep[];
  predicted_seconds?: number;
  archived_at?: string | null;
  updated_at?: string;
}

// What create and update send; steps go as `steps_attributes`.
export interface RoutineAttrs {
  name?: string;
  icon?: string | null;
  color?: string | null;
  finish_by?: string | null;
  days?: string[];
  steps_attributes?: RoutineStepAttrs[];
}

export type FocusThen = "done" | "done_now" | "pause";

export interface FocusSession {
  id: string;
  task_id: string | null;
  task_title: string | null;
  started_at: string;
  ended_at: string | null;
  planned_minutes: number;
  outcome: "finished" | "stopped" | null;
  // Adds 15 minutes each time the planned time runs out.
  auto_extend?: boolean;
  task_scheduled_at?: string | null;
}

export interface Notification {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  // A path in the web app; the client maps the ones it has a screen for.
  path: string | null;
  read_at: string | null;
  created_at: string;
  // Whether it needs the member's decision or answer, read or not, and the
  // proposed changes a `workflow_review` counts.
  waits?: boolean;
  change_ids?: string[];
  // `workflow_limited`: the workflow, the client or connected account whose
  // changes started it and the kinds the run could not reach. `quiet`: over
  // the member's interruption budget, so no system notification.
  // `workflow_auto`: the workflow whose first run on Auto it tells of.
  // `event_reminder`, and `task_reminder` of a task with a time: its start,
  // and an event's end.
  // `workflow_notice`: how many titles its run added after the first.
  data?: { more?: number; starts_at?: string; ends_at?: string; workflow_id?: string; workflow_name?: string; ran?: boolean; client?: { id: string; name: string }; integration?: { provider: string; name: string }; unreached?: string[]; quiet?: boolean } | null;
  // Only on the ones this device makes itself; the first is the answer.
  actions?: NoticeAction[];
}

// `go` opens a screen and marks the notification read; `run` answers it,
// which takes it away.
export type NoticeAction = { label: string; go: string } | { label: string; run: () => unknown };

// What the search endpoint answers for one query; pages come without bodies.
export interface SearchResults {
  query: string;
  // `snippet`: a line of the body around the match, when the body matched.
  pages: (Page & { snippet?: string })[];
  // `snippet`: a line of the notes around the match, when the notes matched.
  tasks: (Task & { snippet?: string })[];
  projects: Project[];
  routines: Routine[];
  events: CalendarEvent[];
  records: SearchRecord[];
  // Not from an older server.
  messages?: FoundMessage[];
  // Nothing matches, and these come close (close_matches.ts).
  close?: boolean;
}

// A message in a channel, whose author's name and `snippet`, a line of it around
// the match, are others' words. `thread`: its thread's first message, or a task.
export interface FoundMessage { id: string; number: number; thread: string; channel: string; channel_name: string; author: { kind: "member" | "agent"; name: string }; snippet: string; at: string }

// An extension record Search found by the title field its manifest names.
// `view` is the extension's view that shows it, when it has one.
export interface SearchRecord {
  id: string;
  extension_id: string;
  collection: string;
  title: string;
  view: string | null;
  updated_at: string;
  // Set by saved_search.ts: the note with a saved page's text.
  note?: Page & { snippet?: string };
}

export interface ReportDay {
  date: string;
  focus_minutes: number;
  flow_sessions: number;
  tasks_done: number;
}

// One week's figures from the report endpoint. Dates are YYYY-MM-DD.
export interface Report {
  week: { start: string; end: string; previous: string; next: string };
  empty: boolean;
  focus_minutes: number;
  flow_sessions: number;
  tasks_done: number;
  // Flow time as a percentage of the week's planned work hours.
  flow_efficiency: number;
  // Sessions started this week and never ended; their time isn't counted.
  unended_sessions?: number;
  routines_finished: number;
  peak_day: string | null;
  by_day: ReportDay[];
  // Two projects may share a name; keyword is unique and archived marks an old one.
  by_project: { project_id: string | null; name: string; keyword: string | null; archived: boolean; minutes: number; tasks: number }[];
  routine_runs: { id: string; routine_id: string; name: string; icon: string | null; finished_at: string; actual_seconds: number }[];
}

// The model's answer to a question, in Markdown, with the pages it was given.
export interface Answer {
  answer: string;
  sources: (Pick<Page, "id" | "title" | "icon"> & { type: "note" | "event" | "task" })[];
  // The sources don't cover the question.
  unanswered: boolean;
}

export interface Account {
  id: string;
  name: string;
  // False until someone finished the workspace's onboarding.
  onboarded?: boolean;
  // Only on the workspace `me` describes: the signed-in user's role there.
  role?: Member["role"];
  // The signed-in user joined after its onboarding and has not yet done or
  // skipped their own steps. List entries leave it out when false.
  setup_pending?: boolean;
  // They connected their first model and setup left questions for it.
  questions_pending?: boolean;
  preferences?: Record<string, unknown>;
  // Only on the workspace `me` describes, and only when it has other members.
  others?: { user_id: string; name: string }[];
  // Only on the workspace `me` describes, and only when it has agents. They
  // are never among `others`.
  agents?: { user_id: string; name: string }[];
  // Only on the workspace `me` describes: whether its channels have someone to
  // talk to or are in use. An older server leaves it out.
  channels?: boolean;
}

export interface Me {
  user: {
    id: string;
    name: string;
    ai_enabled?: boolean;
    // Null until the person has answered the crash report question.
    diagnostics_consent?: "granted" | "declined" | null;
    // Only the app's own sessions are told; it opens Server stats.
    operator?: boolean;
  };
  account: Account;
  accounts: Account[];
  invitations?: { id: string; account_name: string }[];
  cursor: number;
  // Tag name to colour, for the tags not left gray.
  tag_colors?: Record<string, string>;
}

// GET /admin/stats. A breakdown count under `small_count` is null.
export interface AdminStats {
  small_count: number;
  days: {
    day: string;
    signups: number;
    workspaces: number;
    onboarded: number;
    daily_active: number;
    active_by_platform: Record<string, number | null>;
  }[];
  signups: number;
  weekly_active: number;
  monthly_active: number;
  retention_week_1: { cohort: number; retained: number } | null;
  retention_week_4: { cohort: number; retained: number } | null;
  sealed_workspaces: number;
  consent: { granted: number; declined: number; unasked: number };
  // Missing from a server older than the app.
  recurring?: RecurringJob[];
}

export interface RecurringJob {
  name: string;
  last_succeeded_at: string | null;
  // How the last try failed, or null when it worked.
  last_failure: "error" | "timeout" | "panic" | "interrupted" | null;
  stopped: boolean;
}

// GET /admin/signups: requests waiting come first.
export interface AccessRequest {
  id: string;
  email: string;
  note: string | null;
  // The address was proven by signing in.
  verified: boolean;
  approved_at: string | null;
  created_at: string;
}
export interface AdminSignups { open: boolean; requests: AccessRequest[] }
// GET /admin/launch_signups: the homepage's launch list. `enabled` shows its
// form; PUT sets it.
export interface LaunchList { count: number; max: number; enabled: boolean }

// GET /access_request: whether the signed-in person may make an account.
export interface Access { status: "admitted" | "pending" | "closed"; email: string }

// An entry of GET /admin/crashes.
export interface CrashGroup {
  fingerprint: string;
  error_name: string;
  top_frame: { function: string; file: string; line: number; column: number } | null;
  reports: number;
  last_seen: string;
  versions: string[];
  platforms: string[];
}

// Onboarding state: the step last reached on any device, the preferences its
// steps edit, the projects made so far and the first step's answers.
export interface Onboarding {
  done: boolean;
  step: OnboardingStep;
  preferences: Record<string, unknown>;
  projects: string[];
  answers: OnboardingAnswers;
}

// Ids from USES and HOURS in onboarding_plan.ts.
export interface OnboardingAnswers {
  uses: string[];
  hours: string | null;
}

export type OnboardingStep = "workday" | "look" | "first";

// `answers` saves alongside any step.
export interface OnboardingUpdate {
  preferences?: Record<string, unknown>;
  projects?: string[];
  starter?: boolean;
  at?: OnboardingStep;
  answers?: OnboardingAnswers;
}

// Where a GitHub or Google sign-in through the system browser starts: the
// page to open and the code the client polls with.
export type WebSignInProvider = "github" | "google";

export interface WebSignInStart {
  code: string;
  url: string;
}

// A session of the signed-in identity. `token` comes with a new device only.
// What an outside agent may do: its level, and the areas that differ from
// it. "full": every scope in every workspace.
export type AgentLevel = "none" | "read" | "suggest" | "change" | "full";
export interface AgentAccess { level: AgentLevel; areas: Record<string, Exclude<AgentLevel, "full">> }
// One change of it: the level or the areas it names. An area set to null is
// no longer an exception.
export interface AccessEdit { level?: AgentLevel; areas?: Record<string, Exclude<AgentLevel, "full"> | null> }

export interface Device {
  id: string;
  kind: "device" | "browser" | "extension" | "runner";
  name: string | null;
  user_agent: string | null;
  ip_address: string | null;
  last_used_at: string | null;
  last_used_ip?: string | null;
  created_at: string;
  expires_at?: string | null;
  scopes?: string[] | null;
  public_key?: string | null;
  // A token made with collection keys: aqm_<id>.<secret>.
  carries_keys?: boolean;
  collection_keys?: { extension_id: string; collection: string; key_version: number }[];
  // An MCP client with this token may call context_now.
  share_context?: boolean;
  // Only for an outside agent: a token made here or over OAuth.
  access?: AgentAccess;
  // After how many days without use it is signed out, 0 for never. Missing
  // where that never happens.
  idle_days?: number | undefined;
  // What the member answered its requests for more access (settings/agent_allowed.tsx).
  allowed?: Allowed[] | undefined;
  current: boolean;
  token?: string;
}

// A self-hosted runner. `registered`: it sent its device key; `approved`:
// a desktop granted it the decrypting half of the account key.
export interface Runner {
  id: string;
  name: string;
  registered: boolean;
  approved: boolean;
  created_at: string;
  last_used_at: string | null;
  runs_workflows: boolean;
}

// `secret` comes with a new webhook only.
export interface Webhook {
  id: string;
  url: string;
  events: string[];
  enabled: boolean;
  last_delivered_at: string | null;
  last_status: number | null;
  created_at: string;
  secret?: string;
}

export interface Member {
  id: string;
  role: "member" | "admin" | "owner";
  user_id: string;
  name: string;
  email_address: string;
  you: boolean;
  created_at: string;
}

export interface Invitation {
  id: string;
  email_address: string;
  created_at: string;
}

// A member's AI agent: it has no sign-in, tasks can be assigned to it, and
// its workflow runs on what is assigned. Only its owner sees its model and
// instructions.
export interface Agent {
  user_id: string;
  name: string;
  owner_id: string;
  owner_name: string;
  yours: boolean;
  memory_page_id: string | null;
  created_at: string;
  provider_id?: string | null;
  instructions?: string | null;
}

export interface Members {
  members: Member[];
  // An older server leaves it out.
  agents?: Agent[];
  invitations: Invitation[];
  // The bytes the workspace's files take and its limit; an older server leaves it out.
  files?: { used: number; limit: number };
}

export interface Passkey {
  id: string;
  name: string;
  created_at: string;
}

// GET /settings/sign_in_methods.
export interface LinkedProvider {
  offered: boolean;
  linked: boolean;
  // The GitHub login or the Google address, when linked.
  account: string | null;
  // False when not linked, or when it is the last way to sign in.
  can_disconnect: boolean;
}

export interface SignInMethodList {
  email_address: string;
  email_codes: boolean;
  passkeys: number;
  github: LinkedProvider;
  google: LinkedProvider;
}

// WebAuthn creation options as the server answers them, with the signed
// challenge the attestation is sent back with.
export interface PasskeyOptions {
  challenge: string;
  challenge_token: string;
  user: { id: string; name: string; displayName: string };
  excludeCredentials?: { type: "public-key"; id: string }[];
}

// A file added to notes, as the server keeps it. A sealed one has no name:
// its name, type and file key are in `ciphertext`.
// The length of a video or a sound, and a small picture of a video as a base64
// JPEG (media_preview.ts).
export interface MediaPreview { seconds?: number; picture?: string }

export interface StoredAttachment {
  id: string;
  name: string | null;
  content_type: string;
  size: number;
  sha256: string;
  sealed: boolean;
  ciphertext?: string;
  key_version?: number;
  // A sealed file's is in its ciphertext.
  preview?: MediaPreview;
  created_at: string;
  // When a newer version, or an earlier one restored, replaced the bytes.
  replaced_at?: string | null;
}

// Earlier bytes of an attachment. A sealed one's ciphertext opens, for the
// attachment's id, to its type and file key.
export interface StoredAttachmentVersion {
  id: string;
  content_type: string;
  size: number;
  sha256: string;
  sealed: boolean;
  ciphertext?: string;
  key_version?: number;
  created_by: string | null;
  // When these bytes became the file's, and when newer ones replaced them.
  saved_at: string;
  created_at: string;
}

// What an AI run read and chose not to propose, in GET /needs and the change
// feed. `data` is null in an encrypted workspace this device has no key for.
// `outside`: its run read text from outside the workspace.
export interface LeftOffItem {
  id: string;
  run_id: string;
  workflow_name: string | null;
  reason: "unsure" | "other_person" | "done" | "duplicate";
  data: { title: string; name: string | null } | null;
  source: LeftOffRecord | null;
  service: string | null;
  record: LeftOffRecord | null;
  // The type of the record it named, once that was deleted.
  deleted_record?: LeftOffRecord["type"] | null;
  outside: boolean;
  added_at: string | null;
  at: string;
}
export interface LeftOffRecord { type: "Task" | "CalendarEvent" | "Page"; id: string }

export interface Change {
  id: number;
  type: string;
  record_id: string;
  record: Record<string, unknown> | null;
  action: "created" | "updated" | "deleted";
  // The record that this one, now hidden, was merged into.
  merged_into?: string;
}

// Whether the member can ask on the Search page, and which of their own
// models answers; null when they have none set up.
export interface AskSettings {
  ai_enabled: boolean;
  answering: { id: string; name: string; model: string } | null;
}

// A model endpoint the user added for the AI bar. The key never comes back.
export interface AiProvider {
  id: string;
  name: string;
  kind: "anthropic" | "openai";
  base_url: string | null;
  endpoint: string;
  model: string;
  selected: boolean;
  // This device calls it, never the server. An older server leaves it out.
  local?: boolean;
  key_set: boolean;
  key_hint: string | null;
}

export interface AiTool {
  name: string;
  description?: string;
  // The server's own claim; it does not change whether the tool asks first.
  read_only: boolean;
  // The user chose to let it run without asking.
  allowed: boolean;
}

// A third-party MCP server the user added. Secrets are write-only.
export interface AiServer {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  auth_kind: "none" | "header" | "oauth";
  header_name: string | null;
  header_set: boolean;
  oauth_client_id: string | null;
  oauth_client_secret_set: boolean;
  status: "ready" | "disabled" | "needs_sign_in" | "error";
  last_error: string | null;
  tools: AiTool[];
  tools_refreshed_at: string | null;
  // The listed service it belongs to; absent on a server added by address.
  preset?: string | null;
}

// A service the server knows how to connect, with the member's connection.
export interface AiService {
  key: string;
  name: string;
  summary: string;
  // The server has no app for it, so the member brings their own.
  needs_app: boolean;
  // What to paste when making that app; null where none is made.
  manifest: string | null;
  // The tools that may be allowed without asking, in named groups.
  reads: { label: string; tools: string[] }[];
  // What always asks.
  asks: string[];
  account: string | null;
  // Whether the GitHub App is on any repository; null while unknown and for
  // every other service.
  installed: boolean | null;
  // Where on GitHub to install it or choose its repositories.
  install_url: string | null;
  server: AiServer | null;
  // What it can do for the member here; `reads` are labels of the ones above.
  // An older server leaves both out.
  jobs?: { key: string; title: string; example: string; reads: string[]; on: boolean; workflow_id: string | null }[];
  // The member signed in and hasn't chosen among them yet. `was_read`: a run
  // read something from it meanwhile.
  offers_jobs?: boolean;
  was_read?: boolean;
}

// The search API behind the AI's web_search tool. The key never comes back.
export interface AiWebSearch {
  kind: "brave" | "tavily" | "exa" | "serper" | "searxng";
  base_url: string | null;
  endpoint: string | null;
  key_set: boolean;
  key_hint: string | null;
}

export interface AiSettings {
  ai_enabled: boolean;
  ready: boolean;
  providers: AiProvider[];
  servers: AiServer[];
  web_search: AiWebSearch | null;
  ai_instructions: string;
  // What the assistant follows while ai_instructions is empty.
  ai_instructions_default?: string;
  // What the member wrote about themselves for the assistant; "" when
  // nothing. An older server leaves it out.
  ai_about_me?: string;
  decision_format: "system_one" | "cloudflare";
  /** Null means the format's default. */
  decision_base_url: string | null;
  decision_model: string | null;
  decision_key_set: boolean;
  // The kinds of start a workflow may have. An older server leaves it out.
  workflow_triggers?: WorkflowTrigger[];
  // The record kinds a change start may watch and the kinds of condition
  // the server checks. An older server leaves it out.
  workflow_blocks?: WorkflowBlocks;
  // The member's workflow runs today that "Runs a day" counts (reached a
  // model, not started by the member), and the tokens all of today's
  // workflow runs used, too low when `unreported`. An older server leaves it
  // out.
  workflow_usage_today?: { runs: number; tokens: number; unreported?: boolean };
}

export interface WorkflowBlocks {
  // `sealed`: the kind's collection is end-to-end encrypted, so the server
  // can't read its titles or fields. An `ExtensionRecord` entry is one
  // installed extension's collection, with the fields `record_field` can test.
  records: WorkflowRecordKind[];
  // Each names a kind of condition, as a string or as `{ kind, ... }`; see
  // `offeredConditions` in settings/workflow_blocks.
  conditions: unknown[];
}

export interface WorkflowRecordKind {
  record: string;
  // An extension's collection: its title, then the extension's name in brackets.
  label: string;
  actions: string[];
  // It has tags to start on. An older server leaves it out.
  tagged?: boolean;
  sealed: boolean;
  extension_id?: string;
  collection?: string;
  fields?: { field: string; label: string; type: "text" | "number" | "bool" | "date" }[];
}

// `was`: the clock times until now where they change, none of an all-day event.
// An older server leaves it out. `old` and `new`: the times until now and from
// then on, each but of an all-day event.
export interface Moves { old?: [string, string]; new?: [string, string]; id: string; series: string; on: string; from: string; to: string; title: string | null; at?: [string, string]; was?: string[]; all_day?: boolean; until?: string }

// A goal's Goal keeper, as routes/goal_keeper.rs answers it. `state`: why it
// can't run, whatever the switch says.
export interface GoalKeeper {
  on: boolean;
  state: "ready" | "removed" | "paused" | "all_paused" | "no_model" | "encrypted";
  checked_at: string | null;
  failed: boolean;
  agent_id: string | null;
  workflow_id: string | null;
  earlier: { text: string; due_on: string | null; outcome: "applied" | "rejected" | "answered" }[];
}

// One part of a change of a collection made without an extension. `field`: its
// id, `name`: what it is called, left out once it is gone for good; `type`:
// what it holds; `to`: its new name or type. `values` and `titles`: what goes
// out of sight, null where the server can't count it. `gone`: the field was
// removed meanwhile.
export interface OwnPart {
  op: "remove" | "type" | "rename" | "due" | "not_due" | "move" | "add" | "records";
  field?: string; name?: string; type?: string; to?: string; count?: number;
  values?: number | null; titles?: string[]; gone?: boolean;
}

export interface AiAction {
  id: string;
  tool: string;
  summary: string;
  // Exactly what is sent when the action is accepted.
  arguments: Record<string, unknown>;
  // What it says is sealed, and this device could not open it.
  locked?: boolean;
  // `tried`: made by a workflow's try, shown and never applied.
  status: "proposed" | "applied" | "rejected" | "failed" | "undone" | "replaced" | "tried";
  error: string | null;
  // When its service was called, while nobody knows whether the change was
  // made. An accept that sends it back calls the service again.
  unconfirmed_at?: string;
  // The record the change made or changed, once accepted.
  // `task`: the one that a sent reply finished.
  result?: { id?: string; link?: string | null; task?: string } | null;
  // What the task it makes is from.
  source?: TaskSource;
  // Set when the change sends a message to another person.
  reply?: AiReply;
  // The earlier changes of the same run whose records this one uses
  // (`new:<id>` in its arguments).
  depends_on?: string[];
  // Set on the new event of a moved date of a repeating event, which stands
  // for the change that skips the date too: the server leaves that one, `id`,
  // out and decides both (routes/ai/moved_dates.rs). `on`: the date on the
  // event's own clock. `at`, `all_day` and `until`: only where they change.
  moves?: Moves;
  // Once accepted, the id of the record the change made.
  created_id?: string | null;
  remote: boolean;
  server: string | null;
  undoable: boolean;
  // The times, length and priority of a task or event that the change, once
  // accepted, replaced. Left out by an older server.
  was?: Record<string, unknown>;
  // In the answer to an undo: the fields it left, as edited since.
  left?: string[];
  // The device token's name when an MCP client made the change.
  client: string | null;
  // The card that an MCP client's changes over its limit wait in together.
  burst_id?: string;
  created_at: string;
  applied_at?: string | null;
  // A run of a workflow on Auto proposed it for an encrypted note: a
  // device that holds the notes key applies it without asking.
  auto_apply?: boolean;
  // Set when the change of a run on Auto was held for a decision because
  // the run had read encrypted data and the change is not encrypted.
  wait_reason?: string | null;
  // The workflow whose run made the change; left out for any other run.
  // `workflow_id` is missing from an older server's answer.
  workflow_name?: string;
  workflow_id?: string;
  // "Booking request from <name>" for a booking page's request, whose run
  // is no conversation.
  booking?: string;
  // The run that made it; null for an MCP client's change.
  run_id?: string | null;
  // A device run's change made from a note or record its device sent: that
  // one's updated_at as it was read. Accepting it after it changed is refused.
  read_updated_at?: string;
  // The goal the Goal keeper suggests it for, and why (routes/goal_keeper.rs).
  goal?: { id: string; reason?: string | null };
  // Set on a change of a line that a nightly look suggests, with the newer
  // note that it comes from; null for a repeated line (routes/ai/line_changes.rs).
  memory?: { note: { id: string; title: string } | null };
  // The collection made without an extension that it made or changes.
  // `loses`: it waits because values go out of sight.
  collection?: { id: string; name: string; parts: OwnPart[]; deleted?: boolean; loses?: boolean };
  // The agent whose workflow's run made it.
  agent?: { id: string; name: string };
  // Its workflow is on Suggest: it shows only where it applies.
  suggest_only?: boolean;
  // What the Reviewer found about its set (routes/ai/reviewer.rs). `held`:
  // kept out of Needs you until shown; `receipt_id`: the hold, whose Undo
  // puts the set back; `merged_into`: the run whose card shows it.
  review?: { kind: "duplicate" | "stale" | "merged"; reason: string; held: boolean; merged_into: string | null; receipt_id: string | null };
}

// `field`: the argument that holds `text`, the only one that can be edited;
// `limit`: its most characters; `direct`: it goes to one person, not a
// channel. "unconfirmed": it was sent at `started_at` with no answer.
export interface AiReply {
  service: string;
  // Saved to the member's mailbox, which is where they send it.
  draft: boolean;
  field: string;
  text: string;
  // The AI's words, once the member saved others. Missing from an older server.
  original?: string;
  // The task that the message was made into.
  task_id?: string | null;
  limit: number;
  direct: boolean;
  state: "waiting" | "sending" | "unconfirmed";
  started_at: string | null;
}

// The conversation a reply answers, oldest message first; `total` counts
// the ones before `messages` too. `seen` stands for what it held when read.
// `mine` is false for every message when the service didn't say who the
// member is.
export interface ReplyThread {
  to: string;
  // Mail only.
  address?: string;
  subject?: string;
  channel: string | null;
  person: string | null;
  messages: { id: string | null; name: string; mine: boolean; at: string | null; text: string }[];
  total: number;
  // The names people show in the service can be asked for.
  names?: boolean;
  link: string;
  seen: string;
}

export type AiSuggestionKind = "task" | "event" | "note" | "person" | "link";

// How a request that reached a model went, by count; null when every
// paragraph was answered from the server's memory.
export interface AiSuggestionTrace { labelled_by: string; flagged: number; proposed: number; kept: number }

// `note_kind` is what the model reads the note as ("fiction draft"), null
// for the writer's own notes.
export interface AiSuggestionAnswer { suggestions: AiSuggestion[]; trace?: AiSuggestionTrace | null; note_kind?: string | null; checks?: AiCheck[]; unchecked?: string[]; values?: AiLineValue[] }

// A paragraph's estimated value, from a request with `values`.
export interface AiLineValue { paragraph_id: string; number: number; unit: string; estimate: true }

// A factual mistake the model points out, at `span` (UTF-16, within the
// paragraph) where `quote` is written; `fix` is empty when it has none.
export interface AiCheck { paragraph_id: string; span: [number, number]; quote: string; message: string; fix: string }

// What the person did with one suggestion on a note. `data` is null on a
// sealed one this device has no key for (`locked`).
export type SuggestionVerdict = "accepted" | "dismissed" | "auto" | "kept" | "undone" | "confirmed" | "typed";
export interface SuggestionDecision {
  id: string;
  // Missing on one made on this device this session, before a reload. Null on
  // one that was refused on no note.
  page_id?: string | null;
  kind: "link" | "task" | "event" | "note" | "person" | "file" | "check" | "value" | "change";
  decision: SuggestionVerdict;
  // `key` keeps a dismissed suggestion dismissed when its words move, and
  // `about` when they are edited. A line's value keeps its number and unit,
  // and `written` when the line already says it.
  // `fields`: the values refused, of a record of the kind `of`. `rule`: how far
  // it holds beyond the one it was about. `message`: the capture whose Undo
  // dismissed the line.
  data: { key: string; text: string; message?: string; about?: SuggestionSubject; number?: number; unit?: string; written?: boolean; fields?: Record<string, unknown>; of?: string; rule?: "title" | "record" | "value" } | null;
  created_at: string;
  locked?: boolean;
}

// What a dismissed suggestion proposed. A person, link or note: its names,
// and the one existing record it is. A task or event: its title, day
// (YYYY-MM-DD), time (HH:MM) and the sentence it was read from.
export interface SuggestionSubject {
  names?: string[];
  record?: string | null;
  title?: string;
  day?: string | null;
  time?: string | null;
  said?: string;
}

// A question asked about words in a note and its answer, kept beside the
// note until dismissed. `answer` is null while the model works on it.
export interface NoteCommentData {
  quote: string;
  question: string;
  answer: string | null;
  run_id: string | null;
  failed?: boolean;
}
export interface NoteComment {
  id: string;
  page_id: string;
  data: NoteCommentData | null;
  created_at: string;
  locked?: boolean;
}

// Spans are [start, end) in UTF-16 code units of the paragraph text.
export interface AiSuggestionRequest {
  page_id?: string | null;
  // At most 8, each at most 2,000 characters. `context` is the lines the
  // paragraph sits under (headings, a line ending in ":", parent bullets),
  // at most 300 characters; it is read but never quoted.
  paragraphs: { id: string; text: string; hash: string; context?: string }[];
  // The note's own day, YYYY-MM-DD; relative dates are read from it instead
  // of today.
  anchor_date?: string;
  // Matches the editor already shows; suggestions overlapping one are left out.
  // Without paragraph_id an item applies only when one paragraph is sent.
  known?: { paragraph_id?: string; span: [number, number]; kind: string; ref?: string }[];
  // Sends text from an encrypted workspace to the model; otherwise 409.
  allow_sealed?: boolean;
  // The note the paragraphs are from: title (at most 200 characters), tags
  // (at most 20, each at most 60) and what the app reads it as (at most
  // 60), so actions it only describes are not proposed.
  note?: { title?: string; tags?: string[]; kind?: string | null };
  // Records the text may be about, for `same_as`. Times are local
  // "YYYY-MM-DDTHH:MM", `due` a day.
  candidates?: (AiCandidate | AiEntryCandidate)[];
  // Also point out factual mistakes in the paragraphs.
  checks?: boolean;
  // Only check: no records are read, and no suggestions come back.
  checks_only?: boolean;
  // Only estimate each paragraph's value of what the note tracks: a preset
  // or a prompt (at most 200 characters), and a goal (at most 100).
  values?: { preset?: string | null; prompt?: string | null; goal?: string | null };
}

export interface AiCandidate { id: string; kind: "task" | "event"; title: string; start?: string; end?: string; due?: string }
// Someone in People, or an entry in another collection, named by the
// collection's display name.
export interface AiEntryCandidate { id: string; kind: "person" | "record"; title: string; collection: string }

// `birthday` is --MM-DD without a year.
export interface PersonDetails { birthday?: string; job?: string; contacts?: { type: string; value: string }[] }

export interface AiSuggestion {
  paragraph_id: string;
  span: [number, number];
  kind: AiSuggestionKind;
  // task: title, due_on, scheduled_at; event: title, starts_at, ends_at;
  // note: title; person: name, and what the text says of them in the People
  // extension's fields (PersonDetails); link: title, url. Dates are YYYY-MM-DD
  // or YYYY-MM-DDTHH:MM.
  fields: Record<string, string>;
  // Fields the text does not state, left out of fields for the user to fill.
  blanks: string[];
  confidence: number;
  label: string;
  // A candidate this is the same thing as, and how likely.
  same_as?: { id: string; p: number } | null;
  // Shared by suggestions about the same thing.
  group?: string | null;
  // How likely this is the writer's own plan, not one the note describes.
  owner?: number;
}

// Why a run failed (`provider_error::Cause`).
export type FailureCause =
  | "key" | "model" | "rate_limit" | "overloaded" | "server" | "balance" | "too_long" | "thinking" | "refused"
  | "pictures" | "unreachable" | "broke_off" | "ai_off" | "limit" | "access" | "sign_in" | "gone"
  | "service" | "step" | "unable";

// What a device says of the failure of a run it drove: codes and names only.
export interface DeviceFailure {
  cause?: FailureCause;
  // The HTTP status of the provider's answer, its name for the error and its
  // id of the request.
  status?: number;
  kind?: string;
  request_id?: string;
  // The last tool the run called.
  tool?: string;
  // The workflow step it stopped at, from 1.
  step?: number;
}

export interface RunFailure extends DeviceFailure {
  at: string;
  provider?: string;
  model?: string;
  // With `sign_in` or `service`: the key of the service under Integrations. A server that
  // was added by its address has none.
  service?: string;
  // How many steps the workflow has.
  steps?: number;
}

export interface AiRun {
  id: string;
  conversation_id: string;
  // No message of the member started it, such as a browser task or a look for
  // facts, so no conversation goes on from it.
  background?: true;
  // The run that its message replies to (AiContext.answers).
  answers?: string;
  // The thing of that run's sheet that it is about (AiContext.thing).
  thing?: string;
  // The id its message was sent with (AiContext.sent_id).
  sent_id?: string;
  // On the first run of `aiConversation`: how many come before it.
  earlier?: number;
  // The ids of the files that are its message's pictures, and while it waits
  // for this device to send some, those (pictures.ts).
  pictures?: string[];
  pictures_wanted?: string[];
  prompt: string;
  reply: string | null;
  status: "running" | "done" | "failed" | "cancelled";
  // What a running run is doing now, such as "Reading 3 notes".
  step?: string | null;
  error: string | null;
  // Only on a failed run, and not on one from before it was saved.
  failure?: RunFailure;
  // A question the model asked; the next message in the conversation answers
  // it. `dismissed`: the member took it out of Needs you, or answered it in
  // another conversation.
  question: { text: string; options: string[]; dismissed?: boolean } | null;
  // The answer in the order it shows: the reply, lists of records the model
  // looked up, where the proposed changes go, and follow-up buttons.
  blocks?: AiBlock[];
  // A name in its entry fits several people (which_person.ts).
  unclear_names?: true;
  actions: AiAction[];
  created_at: string;
  // A workflow run that read with the server's copy of a collection key.
  keyed?: boolean;
  // The outside client whose ask started a workflow run.
  asked_by?: string | null;
  // The client whose changes started a workflow run; a connected account's
  // sync has a name and no id.
  started_by?: { id?: string; name: string } | null;
  // The scopes a run started by an outside client was held to; null for a
  // run with the workflow's full reach.
  limited_to?: string[] | null;
  // Where a workflow run ran; null for runs made before it was recorded.
  ran_on?: RanOn | null;
  // The tokens a workflow run's model calls reported; null when none did.
  // `counted_tokens` is what the monthly limit counts, missing on older runs.
  // `unreported` is set when a model call came back without token counts.
  usage?: { input_tokens?: number; output_tokens?: number; counted_tokens?: number; unreported?: boolean } | null;
  // A workflow run that failed on a provider error waits for its one retry.
  retrying?: boolean;
  // It ended with a question that is in Needs you.
  asks?: boolean;
  // The first failed run of the request that this one tries again.
  retry_of?: string | null;
  // On both runs of a retry that went on after the steps the failed run had
  // finished: the number of its first step.
  went_on_from?: number | null;
  // A workflow run that ended at "What's new" because nothing was new.
  nothing_new?: boolean;
  // On a failed run: another try of the same request runs, ended well or made
  // changes, or a service was called for one of its changes and didn't
  // confirm it, so the server refuses one more.
  tried_again?: boolean;
  // Only in the runs of every workflow (`allWorkflowRuns`).
  workflow?: { id: string; name: string };
  // Only in the answer to starting a run with a local model: this device
  // calls the model and drives the run.
  device_loop?: DeviceLoopOffer;
  // Only on the run of a task in the member's own browser.
  browser?: BrowserTask;
}

// How far a browser task is (aquamarine-core's browser_task/progress.rs). `ready`: its
// sites are chosen and it waits for the member to open its tab.
export interface BrowserTask {
  state: "planning" | "ready" | "running" | "paused" | "ended";
  title: string;
  sites: BrowserSite[];
  steps: number;
  step_limit: number;
  // What the browser's tab asks the member. `label` and `total` can come
  // from the site, so they show as plain text only.
  waiting: { kind: string; site: string | null; label: string | null; total: string | null }[];
  paused_by: string | null;
  // The page on the server that opens the tab, or opens it again, until the
  // task ends. It opens nothing while `planning`.
  start_path?: string | null;
  // False also for an open tab where the member has yet to allow the sites.
  connected: boolean;
  // Where notes are end-to-end encrypted one of the member's apps runs it.
  // `reply` is the model's summary, which the run's own reply leaves out.
  runs_in_app?: boolean;
  reply?: { reply?: string };
  ended_reason?: "finished" | "stopped" | "step_limit" | "time_limit" | "paused_too_long" | "failed" | null;
}

export interface BrowserSite {
  url: string;
  site: string;
  note?: string | null;
  // The member may untick a site before the start.
  ticked: boolean;
  state: "next" | "now" | "waiting" | "done" | null;
  step: string | null;
}

export interface AiRecordItem {
  kind: "task" | "event" | "note" | "person" | "conversation";
  id: string;
  title: string | null;
  // Why the record is in the list, in a few words.
  reason?: string;
  // The words of the record that the answer relied on, its lines apart.
  quote?: string;
  // A task's scheduled time or due date, an event's or a conversation's start.
  when: string | null;
  all_day: boolean;
  status: string | null;
}

export type AiBlock =
  | { type: "text"; text: string }
  | { type: "records"; title: string; empty: string | null; items: AiRecordItem[] }
  | { type: "proposals" }
  | { type: "question"; text: string; options: string[] }
  // `open`: the button opens this screen instead of sending its prompt.
  | { type: "actions"; items: { label: string; prompt: string; open?: "workflows"; draft?: WorkflowDraft }[] }
  // The links a capture run puts on words of the user's entry.
  | { type: "journal"; links?: { words: string; record: string }[] }
  // The open tasks that already covered what a capture message asked for.
  // `text` says so in an app that doesn't know this block. `left_out`: what
  // the message gave that the task has another value of, as "day and time".
  | { type: "covered"; text?: string; tasks: { id: string; title: string; left_out?: string }[] }
  // The questions of other conversations that the user's message answered. The
  // text can hold a stranger's words: shown as text only.
  | { type: "answered"; questions: string[] }
  // A capture run's ask to take the user's message back out of the note.
  | { type: "not_journal" }
  // The workflow a capture message asks to run, which the app starts.
  // `confirm`: the member starts it, because the run read text from outside.
  | { type: "workflow"; id: string; name: string; confirm?: boolean }
  // A page a capture run read from a link in the message.
  | { type: "link"; url: string; title: string; site: string }
  // Where a search-first answer came from: the notes it showed, and the
  // web. None of either: not from the notes.
  | { type: "sources"; notes: { id: string; title: string | null; quote?: string }[]; web: boolean; urls: string[] }
  // A task the AI suggests for the member's own browser. Nothing runs until
  // the member starts it. `sites`: addresses it named, which may be none.
  | { type: "browser_task"; title: string; prompt: string; sites: string[] }
  // What the AI drew, one part at a time under tabs. The text in it is the
  // model's: shown as text only. `text` stands for it in an app that doesn't
  // know the block, and each part's own for a part that this app can't draw.
  | { type: "drawing"; text?: string; parts: DrawingPart[] }
  | AnswerSheet
  // The run whose sheet this one changed.
  | { type: "sheet_at"; run: string }
  // A service the member added, which was signed out during the run. `id`: its
  // AiServer. `acted`: the run may have changed something in another service.
  | { type: "sign_in"; id: string; name: string; service?: string | null; acted?: true }
  // A capture run's guess at where an entry belongs besides the daily note,
  // which the app files itself. `anchor`: the entry's stamp. `destination_id`:
  // a folder or note for "note" (null for the top level), a note for
  // "append", a project for "project", null for "recipe". `habits`: for
  // "note", what the notes of that folder give a new one (folder_habits.rs).
  | { type: "filing"; anchor: string | null; kind: "note" | "append" | "project" | "recipe"; destination_id: string | null; title: string; confidence: number; reason: string; habits?: { near?: string; title?: string; tags?: string[] } };

// A plan as parts that the member fills with a press (answer_sheet.ts). The
// words in it are the model's: shown as text only. `picks` are by the part: the
// id of a thing, "choice" or "x", the slider. `added`: the things whose tasks
// were added, by press; `rounds`: how often those of a thing were taken back.
// `last`: the change that Undo takes back, with what it replaced. `v` counts up.
export interface SheetOption { id: string; date: string; from?: string; to?: string }
// `count`: how many, a formula of the slider. `names`: who can be picked, and
// `who` is set instead when nobody has to pick. `task`: the id its task gets.
export interface SheetItem { id: string; text: string; count?: string; who?: string; question?: string; names?: { id: string; name: string }[]; task: string }
export interface SheetPick { value: string | number; at: number; press: string }
export type SheetPicks = Record<string, SheetPick | null | undefined>;
export interface SheetContent {
  title: string;
  choice?: { question: string; label: string; options: SheetOption[] } | null;
  list?: { title: string; items: SheetItem[] } | null;
  graph?: Pick<GraphPart, "title" | "x" | "y" | "curves" | "sliders"> | null;
  tasks?: { days_before: number } | null;
  picks?: SheetPicks | null;
}
export interface AnswerSheet extends SheetContent {
  type: "sheet";
  text?: string;
  v: number;
  project_id?: string;
  added?: string[][];
  rounds?: Record<string, number>;
  last?: { id: string; was: Partial<SheetContent> & { asked?: Record<string, string | null> } };
  // The last answer about each thing, with the run that gave it.
  asked?: Record<string, { run: string; text: string }>;
  dismissed?: boolean;
}
// A press, as `POST /ai/runs/:id/sheet` takes it.
export type SheetPress = { id: string } & ({ part: string; value: string | number } | { undo: string } | { add: Record<string, number> } | { remove: Record<string, number> } | { dismissed: boolean });

// `notes`: what it is made from; none, and it is not from the member's notes.
// `added`: what in it isn't from them. `differs`: what they say otherwise.
export interface DrawingPart {
  kind: string;
  title: string;
  say?: string;
  notes: { id: string }[];
  added?: string;
  differs?: string;
  text: string;
}
// `in`, `from` and `to` are places in `items`.
export interface DiagramPart extends DrawingPart {
  items: { name: string; in?: number }[];
  arrows: { from: number; to: number; label: string }[];
}
export interface GraphSlider { name: string; label: string; unit: string; min: number; max: number; step: number; value: number }
export interface GraphPart extends DrawingPart {
  x: { label: string; unit: string; min: number; max: number };
  y: { label: string; unit: string; min?: number; max?: number };
  curves: { name: string; formula?: string; points?: [number, number][] }[];
  sliders: GraphSlider[];
}
// `right`: a place in `answers`, or without them the forms of a typed answer.
export type QuizQuestion = { question: string; why: string } & ({ answers: string[]; right: number } | { answers?: undefined; right: string[] });
export interface QuizPart extends DrawingPart { questions: QuizQuestion[] }
// A timeline's have a label, the date. Worked steps have none.
export interface EntriesPart extends DrawingPart { entries: { label?: string; text: string }[] }
// Each row is its name and a cell for each column.
export interface ComparisonPart extends DrawingPart { columns: string[]; rows: string[][] }
// `code`: JavaScript, which only drawing/interpreter.ts runs.
export interface SimulationPart extends DrawingPart {
  x: { min: number; max: number };
  y: { min: number; max: number };
  sliders: GraphSlider[];
  switches: { name: string; label: string; on: boolean }[];
  readings: { label: string; unit: string }[];
  code: string;
}

// The run whose question a new one asks again. `retries`: a failed run; 409
// while its changes are in place. `after_sign_in`: a run that offered a
// sign-in the member has done; 409 when it made a change or ran again already.
export type RunAgain = { retries: string } | { after_sign_in: string };

// A past conversation as its first run, with how many runs it holds.
// `outcomes`: how many of its changes stand at each status, with sent
// notifications under `sent` and not `applied`. `failed`: its latest run did.
export type AiConversation = Omit<AiRun, "actions"> & { runs: number; failed?: true; outcomes?: Partial<Record<AiAction["status"] | "sent" | "kept", number>> };

// "manual" is a workflow with no start.
export type WorkflowTrigger = "manual" | "schedule" | "interval" | "change" | "call" | "relative" | "presence";

// One of a workflow's 2 to 8 steps. A step's text and arguments may hold
// `{{step N}}`, which the run fills with step N's output.
export type WorkflowStep =
  | { kind: "tool"; tool: string; arguments: Record<string, unknown> }
  | { kind: "ai"; instructions: string };

// What a new workflow's form is filled with (`workflows?draft=`): one start and
// the instructions from the member's own words, or all that an answer drafted.
export interface WorkflowDraft {
  start?: Partial<WorkflowStart>;
  instructions?: string;
  name?: string;
  starts?: WorkflowStart[];
  // The connected services it needs, with their names from then.
  services?: { id: string; name: string }[];
  fetches?: boolean;
}

// One of the things that start a workflow; any one of them starts it. The
// fields its kind does not use are null.
export interface WorkflowStart {
  // Set by the server; a write does not send it.
  id?: string;
  kind: "schedule" | "interval" | "change" | "call" | "relative" | "presence";
  // relative: what the start counts from, and how many minutes after it
  // (negative: before). The server checks each minute.
  anchor?: "event_start" | "event_end" | "task_due" | "task_overdue" | null;
  offset_minutes?: number | null;
  // presence: the change of the owner's presence it starts on. The server
  // checks each minute.
  on_presence?: "back" | "away" | "asleep" | "focus_start" | "focus_end" | null;
  // schedule: "daily", "weekdays", or day codes such as "MO,WE".
  days: string | null;
  // schedule: HH:MM in the workspace's time zone.
  run_at: string | null;
  // interval: 1 to 168.
  every_hours: number | null;
  // change: "Task", "CalendarEvent", "Page" or "ExtensionRecord".
  on_record: string | null;
  // change: "created", "updated", "deleted", "completed" for a task, or
  // "tagged:" and the name of the tag that a record gets.
  on_action: string | null;
  // change on "ExtensionRecord": the extension and its collection.
  extension_id?: string | null;
  collection?: string | null;
  // Read only: no installed extension declares the collection any more, or
  // the tag was deleted, so the start starts nothing.
  missing?: boolean;
}

// A condition: its kind and that kind's fields, such as `{ kind: "tag", tag: "work" }`.
export type WorkflowCondition = { kind: string } & Record<string, unknown>;

// What must hold for a start to start the workflow. Clock conditions are
// always joined by "and"; `items` by `match`, and a group's by the other word.
export interface WorkflowConditions {
  clock: WorkflowCondition[];
  match: "all" | "any";
  items: (WorkflowCondition | { items: WorkflowCondition[] })[];
}

// What a workflow form sends.
export interface WorkflowAttrs {
  name: string;
  // The agent user it runs as; a standing agent's workflows set it.
  agent_id?: string | null;
  // Exactly one of `instructions` and `tool` is set. A workflow with a
  // `tool` runs that one tool with `tool_arguments` and no AI.
  instructions: string | null;
  tool: string | null;
  tool_arguments: Record<string, unknown> | null;
  // Sent in place of the three above for a workflow of 2 or more steps.
  // The server answers every workflow's steps, a one-step one's too, and
  // keeps a one-step workflow as `instructions` or `tool`.
  steps?: WorkflowStep[] | null;
  // Left out, a new one is on Ask and an edit keeps the level.
  level?: Level;
  // May fetch web pages.
  fetches: boolean;
  remote_server_ids: string[];
  // None: it runs only from "Run now".
  starts: WorkflowStart[];
  conditions: WorkflowConditions | null;
  // "device": one of the member's devices runs it, reading the notes it
  // decrypts. An older server leaves it out.
  runs_on?: "server" | "device";
  // Its manifest says "auto": runs_on follows whether what it reaches is
  // end-to-end encrypted. An older server leaves it out.
  runs_on_auto?: boolean;
  // On Auto, tasks and events are still saved without asking
  // after the run read encrypted notes. An older server leaves it out.
  save_after_read?: boolean;
}

// One property of a tool's `input_schema`, as far as the workflow form reads it.
export interface ToolProperty {
  type?: string | string[];
  title?: string;
  description?: string;
  enum?: unknown[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  "x-input"?: string;
  // The kind of record whose id it holds: "note", "people/people".
  "x-ref"?: string;
  // Which notes of those: "canvas", "parent", "archived" or "any".
  "x-pages"?: string;
  // An array's elements.
  items?: ToolProperty;
}

// A tool a workflow may run by itself. `server` and `server_id` name the
// remote MCP server it belongs to, and are null for the workspace's own tools.
export interface WorkflowTool {
  name: string;
  label: string;
  description: string;
  input_schema: { properties?: Record<string, ToolProperty>; required?: string[] };
  server: string | null;
  server_id: string | null;
}

// An automated job the member set up.
export interface Workflow extends WorkflowAttrs {
  id: string;
  level: Level;
  // When it went to Auto; null on any other level.
  auto_since?: string | null;
  // False while paused; the server pauses a workflow after 3 failed runs in a row.
  enabled: boolean;
  failures: number;
  // The earliest next start of its time starts, with its offset. Null for a
  // paused workflow and for one no time starts.
  next_run_at?: string | null;
  // Set when the clock conditions never let one of its time starts through.
  warning?: { message: string; starts: string[] } | null;
  // The conditions whose tag, project or folder was deleted: `[i]` for item
  // `i` of `conditions.items`, `[i, j]` for member `j` of the group at `i`.
  conditions_gone?: number[][];
  // Set while the server has paused the workflow because its last runs each
  // followed a change this MCP client made. Resuming clears it.
  may_loop?: { client: string } | null;
  // The outside client that proposed it, until the member saves it with
  // every setting. A proposal is paused and can't run. `proposed_saves` and
  // `proposed_fetches`: what the client asked for, which the review leaves off.
  proposed_by?: string | null;
  proposed_saves?: boolean;
  proposed_fetches?: boolean;
  // `waiting`: the run's changes still to review. `changed`: the notes its
  // applied changes made or edited. `undoable`: one of them can still be undone.
  last_run: { id: string; status: AiRun["status"]; at: string; error: string | null; waiting: number; changed?: RunChangedNote[]; undoable?: boolean } | null;
  // The copies of collection keys the server holds for this workflow; an
  // older server leaves it out.
  key?: WorkflowKey | null;
  // Writes on Auto to encrypted notes that wait for one of the
  // member's devices; a server that does not count them leaves it out.
  waiting_for_device?: number;
  // A device workflow whose time has come, waiting for an open app.
  due?: boolean;
  // Set for a workflow an extension's manifest declares: the extension, the
  // workflow's id in its manifest, and what the extension uses it for.
  extension?: { id: string; key: string; name: string | null; purpose: string | null } | null;
  // The changes of all its runs that still wait for the member.
  waiting?: number;
  // The last 7 days of its changes. `kept`: percent of the decided ones,
  // null with none decided.
  week?: { done: number; dismissed: number; kept: number | null };
  // What a device sends beside the changed notes when it runs this
  // extension workflow; null for any other workflow.
  device_context?: DeviceContextReach | null;
  // The owner's own clients whose changes could start it, and the ids of
  // those given full access; a run another client's changes start reaches
  // only what that client's token can. `scopes` is the server's summary.
  writers?: WorkflowWriter[];
  full_access_clients?: string[];
  // The connected accounts' providers ("todoist") given full access.
  full_access_integrations?: string[];
}

export interface WorkflowWriter { id: string; name: string; scopes: string; full_access: boolean }

// Whether a device run may be sent the notes tagged with the extension's id,
// and People's people, as far as the extension's scopes reach; the notes
// changed since its last run, which only `read:notes` allows; and the
// `[extension_id, collection]` pairs the workflow's tools reach.
// `records`: the end-to-end encrypted extension collections, People's aside,
// whose records a run this device drives is sent.
export interface DeviceContextReach { extension: string; notes: boolean; people: boolean; changed_notes: boolean; collections?: [string, string][]; records?: [string, string][] }

// A tool as the server offers it, in Anthropic's format.
export interface DeviceTool { name: string; description: string; input_schema: Record<string, unknown> }

// POST /workflows/:id/run with `loop: "device"`: what the device needs to
// drive the run itself.
// `opening`: for a run asked in the AI bar, the first user message the
// server's own loop would send.
// `left_off`: the sealed items of earlier runs, so that none is kept twice.
// `steps`: a workflow's steps, or its one tool, which the device walks;
// `preamble` leads each AI step's text, as on the server.
export interface DeviceLoopOffer { run_id: string; conversation_id: string; instructions: string; system_prompt: string; provider_id: string | null; tools: DeviceTool[]; opening?: string; steps?: WorkflowStep[]; preamble?: string; left_off?: LeftOffItem[] }

// The answer to a start sent again with the same run id: the run the first
// one made, and the workflow it was of.
export interface RepeatedRun { run_id: string; workflow_id: string; repeated: true }

// `step` and `outputs`: a tool step's index and the outputs it was filled
// with, which the server checks the call against.
export interface DeviceToolCall { id: string; name: string; arguments: unknown; step?: number; outputs?: string[] }
// `quarantine`: outside text the device reads into notes before the run sees it.
// `asked`: for a page, the member's words, by which the reader copies its list.
export interface DeviceToolResult { id: string; content: unknown; is_error: boolean; quarantine?: { source: unknown; text: unknown; asked?: string }; pictures?: { ids: string[]; own: number; question: string } }

// GET /ai/providers/:id/key. Held in memory for one run only.
export interface ProviderKey { kind: "anthropic" | "openai"; base_url: string; model: string; api_key: string | null }

// Where a workflow run happened; null for runs from before this was recorded.
export type RanOn = { kind: "device"; session_id: string; device_name: string | null; platform?: "runner" } | { kind: "server" };

// What `aquamarine.workflows.status` answers an extension.
export interface ExtensionWorkflowStatus {
  // False before `workflows.ensure` set it up.
  set_up: boolean;
  // The member's Use AI is off, so it can't run.
  ai_off: boolean;
  enabled: boolean;
  // "device": the member's devices run it first; with a key copy the server runs it when none does.
  runs_on: "server" | "device";
  due: boolean;
  last_run: { id: string; at: string; status: AiRun["status"]; error: string | null; changed: RunChangedNote[]; undoable: boolean } | null;
  // Its changes still waiting to be accepted or skipped.
  waiting: number;
}

export interface RunChangedNote { note_id: string; created: boolean }

// What `aquamarine.workflows.undoLast` answers: `failed` names the changes
// that stayed, with the note's title when this device knows it.
export interface UndoLastResult {
  undone: number;
  failed: { note_id: string | null; title: string; reason: string }[];
}

// A web page the server checks for changes for the signed-in member, from
// GET /web/watches. `failing` turns true after 3 failed fetches in a row.
export interface WebWatch {
  id: string;
  url: string;
  site: string;
  page_id: string | null;
  every_hours: number;
  checked_at: string | null;
  changed_at: string | null;
  failures: number;
  failing: boolean;
}

// GET /stuck_tasks: a task the Stuck detector flagged, moved `moves` times
// or 14 days past due and untouched (`reason`).
export interface StuckTask {
  task_id: string;
  title: string;
  parent_id: string | null;
  reason: "moved" | "idle";
  moves: number;
  due_on: string | null;
  flagged_at: string;
  agent: { id: string; name: string } | null;
}

// GET /follow_ups: a follow-up Waiting-on drafted for a paused task linked
// to a person. `person` is null when the person's record is sealed.
export interface FollowUp {
  id: string;
  task_id: string;
  title: string;
  person_ref: string;
  person: string | null;
  text: string;
  created_at: string;
  agent: { id: string; name: string } | null;
}

// GET /workflows/due: a device workflow an open app may claim and run.
export interface DueWorkflow {
  id: string;
  name: string;
  since: string | null;
  // Set on a rule pass that the server left for a device, as notes are
  // end-to-end encrypted (device_passes.ts). The rest is what the server
  // knows of the notes: when each was written, and which are at the top level
  // or were just changed by another member.
  pass?: {
    run_id: string;
    tool: string;
    earlier: { tool: string; waiting: boolean; at: string; arguments: Record<string, unknown>; locked?: boolean }[];
    written?: Record<string, string>;
    unsorted?: string[];
    busy?: string[];
  };
}

// A note a device decrypted for a device workflow's run.
export interface DeviceNote { id: string; title: string; body: string; updated_at: string | null }

// What else a device reads for an extension workflow's run. `cut`: the
// body was longer than was kept.
export interface DeviceContext {
  notes?: { id: string; title: string; body: string; cut: boolean; updated_at: string }[];
  people?: { id: string; name: string; close: Record<string, unknown> | null; updated_at: string }[];
  records?: { extension: string; collection: string; id: string; data: Record<string, unknown>; updated_at: string }[];
}

// A DeviceContext without its text, for a run this device drives.
export interface DeviceContextIds {
  notes?: { id: string; cut: boolean; updated_at: string }[] | undefined;
  people?: { id: string; updated_at: string }[] | undefined;
  records?: { extension: string; collection: string; id: string; updated_at: string }[] | undefined;
}

// `expires_at` is on the workspace's clock with its offset. `expired`: the
// copies no longer open; the row stays so that it can be renewed.
export interface WorkflowKey {
  collections: { extension_id: string; collection: string; key_version: number; label: string }[];
  expires_at: string;
  expired: boolean;
  web_search: boolean;
  // Lift the per-run rule: after reading encrypted data a run may still
  // search the web, or on Auto still save without asking.
  search_after_read: boolean;
  save_after_read: boolean;
  provider_host: string;
  search_host?: string | null;
}

// GET /workflows/keys: every workflow in the workspace whose runs can read
// encrypted data. `removable`: this member may delete the copies.
export interface WorkflowKeyEntry extends WorkflowKey {
  workflow_id: string;
  workflow_name: string;
  owner_name: string;
  removable: boolean;
}

// GET /workflows/key_holder. The hosts are null when no AI model or no web
// search is set up.
export interface WorkflowKeyHolder { public_key: string; provider_host: string | null; search_host: string | null }

// The journal entry a task came from: the daily note and its HH:MM stamp.
export interface JournalSource {
  pageId: string;
  anchor: string | null;
  // False from Capture when the AI doesn't read the entry.
  entry_read?: false | undefined;
}

// What Capture did with the entry stamped `anchor`: whether the AI read it, and
// how many of its checkbox lines became tasks, deleted ones too.
export interface JournalCapture { anchor: string; ai_read: boolean; tasks: number }

// What the user had open or selected when they opened the AI bar.
export interface AiContext {
  selection?: string;
  page_id?: string;
  screen?: string;
  extension_id?: string;
  // A question about a quote: read-only tools, the page around the quote.
  light?: boolean;
  task_ids?: string[];
  event_ids?: string[];
  page_ids?: string[];
  project_ids?: string[];
  // Dates as YYYY-MM-DD.
  days?: string[];
  // Extension records as "<extension>/<collection>/<id>".
  records?: string[];
  // What the app shows for each of `records`, keyed by its entry there.
  // The server reads it only for records it can't decrypt.
  labels?: Record<string, string>;
  // The zone the calendar on screen shows; the run uses it over the workspace's.
  timezone?: string;
  // The capture chat: changes save as the AI makes them.
  capture?: boolean;
  // The run of the conversation that the message replies to.
  answers?: string;
  // The id of the one thing of that run's sheet that the message is about.
  thing?: string;
  // The id this device made for a reply. One sent again with it is answered
  // with the run that the first one made.
  sent_id?: string;
  // When a capture message was written, as an ISO 8601 time.
  written_at?: string;
  // The daily note and HH:MM stamp of the journal entry this message was
  // written as. Sent with every message; tasks the run makes link to it.
  journal_page_id?: string;
  journal_anchor?: string;
  // The capture chat's filing setting; "off" leaves filing out of the run.
  file_autonomy?: "off" | "suggest" | "ask" | "auto";
  // In a workspace whose notes are encrypted: the folders that fit a capture
  // entry best and the notes nearest to it, by title (folder_habits.ts).
  destinations?: { id: string; title: string; notes?: number; pattern?: string; newest?: string[] }[];
  // The memory note's text, sent when it is end-to-end encrypted, since the
  // server can't read it. Of a long note, the part that goes with every
  // request; `memory_picked` has the sections that fit this one.
  memory?: string;
  memory_picked?: { sections: string[]; left_out: string[]; more: number; unnamed: boolean };
  // The saved view that is open, and what the server is sent for it
  // (views/generic/ask.ts).
  view?: string | undefined;
  views?: object | undefined;
  // Answer from the notes first, then the web or the model's own knowledge.
  search_first?: boolean;
  // Where notes are end-to-end encrypted: the notes this device found for
  // the question, sent only under the capture opt-in.
  found_notes?: { id: string; title: string; text: string }[];
  // The ids of the files that are the message's pictures, in its order.
  pictures?: string[];
}

export interface TagUse {
  id: string;
  name: string;
  color: string;
  uses: number;
}

export interface ConnectionSetting {
  key: string;
  label: string;
  type: "text" | "boolean";
  default: string | boolean;
}

export interface Connection {
  status: string;
  connected: boolean;
  team_name: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  settings: Record<string, string | boolean>;
  // This member connected it and hasn't chosen what it does yet.
  offers_jobs?: boolean;
}

export interface Provider {
  provider: string;
  name: string;
  summary: string;
  configured: boolean;
  settings: ConnectionSetting[];
  connection: Connection | null;
}

// The calendars of the connected Google account. A calendar's id is a value
// of the connection's `calendar_id` setting. None are listed while
// `sign_in_again` is true.
export interface GoogleCalendars {
  calendars: { id: string; name: string; primary: boolean; writable: boolean }[];
  sign_in_again: boolean;
}

// The events made here that are not in Google Calendar: `ready` ones can be
// sent, repeating and encrypted ones can't.
export interface EarlierEvents {
  ready: number;
  repeating: number;
  encrypted: number;
}

