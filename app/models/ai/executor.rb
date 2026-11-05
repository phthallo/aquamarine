# Applies, and undoes, a change the AI proposed. A workspace change records
# what it replaced before it runs, so undo puts that back; a third-party
# server's change cannot be undone from here.
class Ai::Executor
  class Refused < StandardError; end

  PAGE_ATTRS = %w[title body parent_id position].freeze
  TASK_ATTRS = %w[title notes priority due_on scheduled_at duration_minutes project_id page_id parent_id status completed_at board_column].freeze
  EVENT_ATTRS = %w[title starts_at ends_at all_day location meeting_url source task_id].freeze

  def initialize(action)
    @action = action
    @account = action.account
  end

  def apply!
    @action.with_lock do
      raise Refused, "This change was already #{@action.status}." unless @action.status == "proposed"
      @action.remote? ? apply_remote : apply_workspace
    end
    @action
  end

  def undo!
    @action.with_lock do
      raise Refused, "This change cannot be undone." unless @action.undoable?
      if @action.undo.key?("stamp") && stamp(@action.undo) != @action.undo["stamp"]
        raise Refused, "This was edited after the change, so undo would lose that edit."
      end
      Current.set(account: @account) { ActiveRecord::Base.transaction(requires_new: true) { revert(@action.undo) } }
      @action.update!(status: "undone")
    end
    @action
  rescue ActiveRecord::RecordNotFound
    raise Refused, "What this change touched no longer exists."
  rescue ActiveRecord::RecordInvalid => e
    raise Refused, "Undo failed: #{e.record.errors.full_messages.to_sentence}"
  end

  private

  def apply_workspace
    name = @action.tool
    raise Refused, "Unknown tool #{name}." unless McpWorkspace::AGENT_TOOLS.key?(name)
    args = Ai::Toolbox.workspace_args(name, @action.arguments)
    undo = response = nil
    Current.set(account: @account, user: @action.user) do
      # A savepoint, since with_lock already opened a transaction and a bare
      # Rollback in a nested block is ignored.
      ActiveRecord::Base.transaction(requires_new: true) do
        before = snapshot(name, args)
        response = McpWorkspace.new(@account, Session.new).run(name, args)
        raise ActiveRecord::Rollback if response.error?
        undo = before || created(name, response.structured_content)
        undo = undo.merge("stamp" => stamp(undo)) if undo
      end
    end
    text = response.content.map { _1[:text] }.join("\n")
    if response.error?
      @action.update!(status: "failed", error: text.first(500))
    else
      @action.update!(status: "applied", applied_at: Time.current, result: response.structured_content, undo: undo)
    end
  rescue ActiveRecord::RecordNotFound
    @action.update!(status: "failed", error: "not found")
  end

  def apply_remote
    server_id, remote_name = @action.tool.split("__", 2)
    server = @action.remote_mcp_server
    raise Refused, "The server for this change was removed." unless server && server.id == server_id && server.user_id == @action.user_id
    raise Refused, "#{server.name} is turned off." unless server.enabled
    text, error = Ai::RemoteSession.new(server).call(remote_name, @action.arguments)
    @action.update!(status: error ? "failed" : "applied", applied_at: Time.current, result: { "text" => text.first(20_000) }, error: error ? text.first(500) : nil)
  rescue Ai::RemoteSession::Error => e
    @action.update!(status: "failed", error: e.message.first(500))
  end

  # What a change will replace, read before it runs; nil for a create, whose
  # undo depends on the id it makes.
  def snapshot(name, args)
    case name
    when "notes_update", "notes_move"
      page = @account.pages.find(args[:id])
      { "kind" => "page", "id" => page.id, "attrs" => page.attributes.slice(*PAGE_ATTRS).merge("tag_names" => page.tag_names) }
    when "notes_archive"
      page = @account.pages.find(args[:id])
      { "kind" => "unarchive", "id" => page.id, "children" => page.container? ? page.children.pluck(:id) : [] }
    when "tasks_update", "tasks_complete", "tasks_reopen"
      task = @account.tasks.find(args[:id])
      { "kind" => "task", "id" => task.id, "attrs" => task.attributes.slice(*TASK_ATTRS).merge("tag_names" => task.tag_names) }
    when "events_update"
      event = @account.calendar_events.find(args[:id])
      { "kind" => "event", "id" => event.id, "attrs" => event.attributes.slice(*EVENT_ATTRS).merge("tag_names" => event.tag_names) }
    when "events_delete"
      event = @account.calendar_events.find(args[:id])
      { "kind" => "recreate_event", "attrs" => event.attributes.slice(*EVENT_ATTRS).merge("tag_names" => event.tag_names) }
    end
  end

  def created(name, result)
    id = result&.dig("id") || result&.dig(:id)
    case name
    when "notes_create" then { "kind" => "archive_page", "id" => id }
    when "tasks_create" then { "kind" => "destroy_task", "id" => id }
    when "events_create" then { "kind" => "destroy_event", "id" => id }
    end
  end

  # When the record the change touched was last written, to tell at undo
  # whether anyone edited it since. A deleted event has no record to check.
  def stamp(undo)
    scope = case undo["kind"]
    when "page", "unarchive", "archive_page" then @account.pages
    when "task", "destroy_task" then @account.tasks
    when "event", "destroy_event" then @account.calendar_events
    end
    scope&.find_by(id: undo["id"])&.updated_at&.iso8601(6)
  end

  def revert(undo)
    case undo["kind"]
    when "page" then @account.pages.find(undo["id"]).update!(undo["attrs"])
    when "unarchive"
      page = @account.pages.find(undo["id"])
      page.restore!
      @account.pages.where(id: undo["children"]).find_each { _1.update!(parent_id: page.id) }
    when "archive_page" then @account.pages.find(undo["id"]).archive!
    when "task" then @account.tasks.find(undo["id"]).update!(undo["attrs"])
    when "destroy_task" then @account.tasks.find(undo["id"]).destroy!
    when "event" then @account.calendar_events.find(undo["id"]).update!(undo["attrs"])
    when "destroy_event" then @account.calendar_events.find(undo["id"]).destroy!
    when "recreate_event" then @account.calendar_events.create!(undo["attrs"])
    else raise Refused, "This change cannot be undone."
    end
  end
end
