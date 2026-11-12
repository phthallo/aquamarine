# Applies, and undoes, a change the AI proposed. A workspace change records
# what it replaced before it runs, so undo puts that back; a third-party
# server's change cannot be undone from here.
class Ai::Executor
  class Refused < StandardError; end

  PAGE_ATTRS = %w[title body parent_id position].freeze
  TASK_ATTRS = %w[title notes priority due_on scheduled_at duration_minutes project_id page_id parent_id status completed_at paused_at board_column record_refs].freeze
  LINK_ATTRS = %w[connection_id external_id external_version pushed_at pulled_at].freeze
  EVENT_ATTRS = %w[title starts_at ends_at all_day location meeting_url record_refs source task_id].freeze

  # The workspace tool's own answer after apply!; nil when it never ran.
  attr_reader :response

  def initialize(action)
    @action = action
    @account = action.account
  end

  # `sealed`: the event text of an events_create, encrypted by the app (see
  # McpWorkspace#run). Without it, an event on an encrypted calendar is
  # refused and stays proposed.
  def apply!(sealed: nil)
    @action.with_lock do
      raise Refused, "This change was already #{@action.status}." unless @action.status == "proposed"
      @action.remote? ? apply_remote : apply_workspace(sealed)
    end
    @action
  end

  def undo!
    @action.with_lock do
      raise Refused, "This change cannot be undone." unless @action.undoable?
      if @action.undo["stamp"]
        current = stamp(@action.undo)
        raise ActiveRecord::RecordNotFound unless current
        raise Refused, "This was edited after the change, so undo would lose that edit." if current != @action.undo["stamp"]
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

  def apply_workspace(sealed)
    name = @action.tool
    tool = Ai::Toolbox.new(@action.user, @account).workspace_tool(name) or raise Refused, "Unknown tool #{name}."
    args = tool.sent_args(@action.arguments).symbolize_keys
    sealed = nil unless name == "events_create"
    if name == "events_create" && sealed.nil? && sealed_calendar_without_key?
      raise Refused, "Your calendar is end-to-end encrypted. Accept this event in the Aquamarine app, which encrypts it."
    end
    undo = nil
    Current.set(account: @account, user: @action.user) do
      # A savepoint, since with_lock already opened a transaction and a bare
      # Rollback in a nested block is ignored.
      ActiveRecord::Base.transaction(requires_new: true) do
        before = tool.extension ? extension_snapshot(tool, args) : snapshot(name, args)
        started = Time.current.floor(6)
        @response = McpWorkspace.new(@account, Session.new).run(name, args, sealed: sealed)
        raise ActiveRecord::Rollback if @response.error?
        undo = before || created(tool.extension ? tool.extension_tool["action"] : name, @response.structured_content)
        undo = undo.merge("spawned" => spawned_ids(undo, started)) if name == "tasks_complete"
        undo = undo.merge("stamp" => stamp(undo)) if undo
      end
    end
    text = @response.content.map { _1[:text] }.join("\n")
    if @response.error?
      @action.update!(status: "failed", error: text.first(500))
    else
      @action.update!(status: "applied", applied_at: Time.current, result: @response.structured_content, undo: undo)
      @action.forget_sealed_text! if sealed
    end
  rescue ActiveRecord::RecordNotFound
    @action.update!(status: "failed", error: "not found")
  end

  def sealed_calendar_without_key?
    version = @account.core_install&.key_version("calendar_events") or return false
    !Current.key_ring&.holds?(Sealed::CORE, "calendar_events", version)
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
      { "kind" => "recreate_event", "attrs" => event.attributes.slice(*EVENT_ATTRS).merge("tag_names" => event.tag_names),
        "links" => event.sync_links.map { _1.attributes.slice(*LINK_ATTRS) } }
    end
  end

  # An extension record's data before an update or delete. A deleted record
  # comes back under its old id, so records that point at it still resolve.
  def extension_snapshot(tool, args)
    action = tool.extension_tool["action"]
    return unless %w[update delete].include?(action)
    record = tool.extension.records(tool.extension_tool["collection"]).find(args[:id])
    # An end-to-end encrypted record stays out of the undo log; the change
    # itself is refused without the key.
    return if record.ciphertext.present?
    snapshot = { "id" => record.id, "payload" => record.payload }
    return snapshot.merge("kind" => "extension_record") if action == "update"
    snapshot.merge("kind" => "recreate_extension_record", "extension_id" => record.extension_id, "collection" => record.collection)
  end

  # The next occurrence a repeating task made when it was completed.
  def spawned_ids(undo, started)
    task = @account.tasks.find(undo["id"])
    return [] if task.recurrence.blank?
    @account.tasks.where(recurrence: task.recurrence, title: task.title, created_at: started..).where.not(id: task.id).pluck(:id)
  end

  def created(name, result)
    id = result&.dig("id") || result&.dig(:id)
    case name
    when "notes_create" then { "kind" => "archive_page", "id" => id }
    when "tasks_create" then { "kind" => "destroy_task", "id" => id }
    when "events_create" then { "kind" => "destroy_event", "id" => id }
    when "create" then { "kind" => "destroy_extension_record", "id" => id }
    end
  end

  # A digest of every record undo would write, taken right after the change,
  # so undo can tell whether anyone edited them since. Tags are included on
  # their own because a tag edit leaves updated_at alone. Nil when the record
  # is gone; a deleted event has no record and no stamp.
  def stamp(undo)
    scope = case undo["kind"]
    when "page", "unarchive", "archive_page" then @account.pages
    when "task", "destroy_task" then @account.tasks
    when "event", "destroy_event" then @account.calendar_events
    when "extension_record", "destroy_extension_record" then @account.extension_records
    end
    record = scope&.find_by(id: undo["id"]) or return
    records = [ record ]
    records += @account.pages.where(id: undo["children"]).order(:id).to_a if undo["kind"] == "unarchive"
    records += @account.tasks.where(id: undo["spawned"]).order(:id).to_a if undo["spawned"].present?
    Digest::SHA256.hexdigest(records.map { |r| [ r.id, r.updated_at.iso8601(6), r.try(:parent_id), r.try(:tag_names) ] }.to_json)
  end

  def revert(undo)
    case undo["kind"]
    when "page" then @account.pages.find(undo["id"]).update!(undo["attrs"])
    when "unarchive"
      page = @account.pages.find(undo["id"])
      page.restore!
      @account.pages.where(id: undo["children"]).find_each { _1.update!(parent_id: page.id) }
    when "archive_page" then @account.pages.find(undo["id"]).archive!
    when "task"
      @account.tasks.find(undo["id"]).update!(undo["attrs"])
      @account.tasks.where(id: undo["spawned"]).destroy_all if undo["spawned"].present?
    when "destroy_task" then @account.tasks.find(undo["id"]).destroy!
    when "event" then @account.calendar_events.find(undo["id"]).update!(undo["attrs"])
    when "destroy_event" then @account.calendar_events.find(undo["id"]).destroy!
    when "recreate_event" then recreate_event(undo)
    when "extension_record" then @account.extension_records.find(undo["id"]).update!(payload: undo["payload"])
    when "destroy_extension_record" then @account.extension_records.find(undo["id"]).destroy!
    when "recreate_extension_record"
      raise Refused, "This record was already put back." if @account.extension_records.exists?(id: undo["id"])
      @account.extension_records.create!(undo.slice("id", "extension_id", "collection").merge("payload" => undo["payload"]))
    else raise Refused, "This change cannot be undone."
    end
  end

  # Puts a deleted event back and re-points its sync links at it, so the next
  # pull updates it instead of importing a second copy. A link a pull already
  # re-attached to a new copy means the event is back, and undo stops there.
  def recreate_event(undo)
    event = @account.calendar_events.create!(undo["attrs"])
    Array(undo["links"]).each do |attrs|
      link = @account.sync_links.find_or_initialize_by(connection_id: attrs["connection_id"], external_id: attrs["external_id"])
      raise Refused, "Sync already brought this event back." if link.persisted? && link.record.present?
      link.update!(attrs.merge("record" => event))
    end
  end
end
