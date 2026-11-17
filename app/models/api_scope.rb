# The scopes a token can hold and which of them each API controller
# needs. A token with `scopes: nil` is a full token (every device token made
# before scopes existed, and the ones the clients still make without asking
# for scopes); a token with a list is denied everything the list leaves
# out. The extension API and the MCP server use the same names.
module ApiScope
  FAMILIES = {
    "notes" => "pages, their bodies, tags and links",
    "tasks" => "tasks, subtasks, captures and the parser",
    "projects" => "projects",
    "routines" => "routines, their steps and runs",
    "tags" => "the workspace's tags",
    "calendar" => "calendar events",
    "focus" => "focus sessions",
    "notifications" => "notifications",
    "workspace" => "the workspace's name, members' names, preferences, today, the week report and the change feed",
    "settings" => "preferences, new narrower tokens, webhooks, members, invitations and connections",
    "extensions" => "the records every extension stores, such as recipes and people"
  }.freeze

  # Publishing makes a page public, so `write:notes` alone does not allow it.
  EXTRA = { "publish:notes" => "Publish and unpublish pages" }.freeze

  ALL = (FAMILIES.keys.flat_map { |family| [ "read:#{family}", "write:#{family}" ] } + EXTRA.keys).freeze
  READ = ALL.grep(/\Aread:/).freeze

  # Which family a synced record type belongs to, for the change feed.
  RECORD_FAMILIES = {
    "Account" => "workspace", "Page" => "notes", "Project" => "projects", "Task" => "tasks", "CalendarEvent" => "calendar", "FocusSession" => "focus",
    "Routine" => "routines", "RoutineStep" => "routines", "RoutineRun" => "routines", "Tag" => "tags", "Notification" => "notifications",
    "ExtensionRecord" => "extensions"
  }.freeze

  ANY_READ = Object.new.freeze

  # Scopes each controller (path under api/v1) needs: `read` for GET and
  # HEAD, `write` for everything else. Every listed scope is needed;
  # ANY_READ means any read scope, and the controller trims its answer to
  # the families the token can read. A controller missing here refuses
  # every scoped token.
  RULES = {
    "sessions" => { read: [], write: [] },
    "accounts" => { read: %w[read:workspace], write: %w[write:workspace] },
    "me" => { read: %w[read:workspace], write: %w[write:settings] },
    "onboardings" => { read: %w[read:workspace], write: %w[write:settings] },
    "changes" => { read: ANY_READ },
    "searches" => { read: ANY_READ },
    "tasks" => { read: %w[read:tasks], write: %w[write:tasks] },
    "captures" => { write: %w[write:tasks] },
    "parses" => { write: %w[read:tasks] },
    "projects" => { read: %w[read:projects], write: %w[write:projects] },
    "pages" => { read: %w[read:notes], write: %w[write:notes] },
    "publications" => { read: %w[read:notes], write: %w[publish:notes] },
    "publishing_domains" => { read: %w[read:notes], write: %w[publish:notes] },
    "asks" => { write: %w[read:notes] },
    "routines" => { read: %w[read:routines], write: %w[write:routines] },
    "routine_runs" => { read: %w[read:routines], write: %w[write:routines] },
    "todays" => { read: %w[read:workspace read:tasks read:calendar read:routines] },
    "calendar" => { read: %w[read:tasks read:calendar] },
    "calendar_events" => { read: %w[read:calendar], write: %w[write:calendar] },
    "focus_sessions" => { read: %w[read:focus], write: %w[write:focus] },
    "notifications" => { read: %w[read:notifications], write: %w[write:notifications] },
    "reports" => { read: %w[read:workspace read:tasks read:focus read:routines] },
    # Passkeys and other devices are for a signed-in device only; a scoped
    # token may still mint a narrower one, but not list or sign out others.
    "settings/devices" => { write: %w[write:settings] },
    "settings/webhooks" => { read: %w[read:settings], write: %w[write:settings] },
    "settings/members" => { read: %w[read:settings], write: %w[write:settings] },
    "settings/invitations" => { write: %w[write:settings] },
    "settings/exports" => { read: READ },
    "settings/imports" => { write: %w[write:notes] },
    "settings/asks" => { read: %w[read:settings], write: %w[write:settings] },
    "settings/tags" => { read: %w[read:tags], write: %w[write:tags] },
    "settings/connections" => { read: %w[read:settings], write: %w[write:settings] },
    "extensions" => { read: %w[read:settings], write: %w[write:settings] },
    # An extension's own token reaches its own records without a scope; the
    # controller checks that before this rule.
    "extension_records" => { read: %w[read:extensions], write: %w[write:extensions] }
  }.freeze

  module_function

  def valid?(scopes)
    scopes.is_a?(Array) && scopes.all? { ALL.include?(_1) }
  end

  # The scopes a request to `controller_path` needs, ANY_READ, or nil when
  # the controller has no rule for that verb.
  def required(controller_path, read:)
    rule = RULES[controller_path.delete_prefix("api/v1/")] or return nil
    rule[read ? :read : :write]
  end

  def family_for(record_type)
    RECORD_FAMILIES[record_type]
  end
end
