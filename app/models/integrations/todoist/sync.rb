class Integrations::Todoist::Sync
  PRIORITY = { 1 => 0, 2 => 1, 3 => 2, 4 => 3 }.freeze

  def initialize(connection)
    @connection = connection
    @account = connection.account
  end

  def pull
    response = client.sync(sync_token: @connection.sync_cursor.presence || "*")
    Array(response["projects"]).each { |p| apply_project(p) }
    Array(response["items"]).each { |i| apply_item(i) }
    @connection.mark_synced!(cursor: response["sync_token"])
  end

  def push(record, action)
    case record
    when Task then push_task(record, action)
    when Project then push_project(record, action)
    end
  end

  def handle_event(_payload)
    pull
  end

  private

  def client
    @client ||= @connection.client
  end

  def apply_project(remote)
    link = @connection.sync_links.find_by(external_id: "project:#{remote['id']}")
    if remote["is_deleted"]
      link&.record&.destroy!
      return
    end
    project = link&.record || @account.projects.new
    project.skip_sync = true
    project.assign_attributes(name: remote["name"].to_s.truncate(80), archived_at: remote["is_archived"] ? (project.archived_at || Time.current) : nil)
    project.position = @account.projects.count if project.new_record?
    project.save!
    @connection.sync_links.create!(record: project, external_id: "project:#{remote['id']}", pulled_at: Time.current) unless link
  end

  def apply_item(remote)
    link = @connection.sync_links.find_by(external_id: "item:#{remote['id']}")
    if remote["is_deleted"]
      link&.record&.then { |t| t.skip_sync = true; t.destroy! }
      return
    end
    task = link&.record || @account.tasks.new
    task.skip_sync = true
    project = @connection.record_for("project:#{remote['project_id']}")
    due = remote.dig("due", "date")
    task.assign_attributes(
      title: remote["content"].to_s.truncate(300), notes: remote["description"].to_s,
      project: project.is_a?(Project) ? project : task.project,
      priority: PRIORITY.fetch(remote["priority"].to_i, 0),
      due_on: due.present? ? Date.parse(due[0, 10]) : nil,
      scheduled_at: due.present? && due.length > 10 ? Time.zone.parse(due) : task.scheduled_at
    )
    if remote["checked"] && !task.done?
      task.status = "done"
      task.completed_at = Time.current
      task.board_column = 3
    elsif !remote["checked"] && task.done?
      task.status = task.scheduled_at ? "planned" : "inbox"
      task.completed_at = nil
      task.board_column = 0
    end
    task.save!
    @connection.sync_links.create!(record: task, external_id: "item:#{remote['id']}", pulled_at: Time.current) unless link
  end

  def push_task(task, action)
    link = @connection.link_for(task)
    if action == "deleted"
      return unless link
      run([ command("item_delete", id: link.external_id.delete_prefix("item:")) ])
      link.destroy!
    elsif link
      id = link.external_id.delete_prefix("item:")
      list = [ command("item_update", id: id, **item_args(task)) ]
      list << command(task.done? ? "item_complete" : "item_uncomplete", id: id) if task.saved_change_to_status?
      run(list)
      link.update!(pushed_at: Time.current)
    else
      return unless Integrations.setting(@connection, "push_tasks")
      temp_id = SecureRandom.uuid
      args = item_args(task)
      project_link = task.project && @connection.link_for(task.project)
      args[:project_id] = project_link.external_id.delete_prefix("project:") if project_link
      response = run([ command("item_add", temp_id: temp_id, **args) ])
      remote_id = response.dig("temp_id_mapping", temp_id) or return
      @connection.sync_links.create!(record: task, external_id: "item:#{remote_id}", pushed_at: Time.current)
    end
  end

  def push_project(project, action)
    link = @connection.link_for(project)
    if action == "deleted"
      return unless link
      run([ command("project_delete", id: link.external_id.delete_prefix("project:")) ])
      link.destroy!
    elsif link
      run([ command("project_update", id: link.external_id.delete_prefix("project:"), name: project.name) ])
    else
      temp_id = SecureRandom.uuid
      response = run([ command("project_add", temp_id: temp_id, name: project.name) ])
      remote_id = response.dig("temp_id_mapping", temp_id) or return
      @connection.sync_links.create!(record: project, external_id: "project:#{remote_id}", pushed_at: Time.current)
    end
  end

  def item_args(task)
    due = task.scheduled_at ? { date: task.scheduled_at.utc.iso8601 } : (task.due_on ? { date: task.due_on.to_s } : nil)
    { content: task.title, description: task.notes, priority: PRIORITY.key(task.priority) || 1, due: due }
  end

  def command(type, temp_id: nil, **args)
    { type: type, uuid: SecureRandom.uuid, temp_id: temp_id, args: args.compact }.compact
  end

  def run(commands)
    response = client.commands(commands)
    failed = (response["sync_status"] || {}).reject { |_, status| status == "ok" }
    raise Integrations::Error, "Todoist rejected a change: #{failed.values.first}" if failed.any?
    @connection.update!(sync_cursor: response["sync_token"]) if response["sync_token"]
    response
  end
end
