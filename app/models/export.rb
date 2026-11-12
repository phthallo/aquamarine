class Export
  def initialize(account)
    @account = account
  end

  def to_h
    {
      exported_at: Time.current.iso8601,
      workspace: { name: @account.name, preferences: @account.preferences },
      pages: @account.pages.map { |p| p.slice(:id, :kind, :parent_id, :title, :icon, :body, :template, :favorite, :archived_at, :created_at, :updated_at).merge(tags: p.tags.map(&:name)).merge(sealed(p)) },
      projects: @account.projects.map { |p| p.slice(:id, :name, :color, :keyword, :page_id, :archived_at) },
      tasks: @account.tasks.map { |t| t.slice(:id, :project_id, :parent_id, :page_id, :title, :notes, :status, :priority, :duration_minutes, :due_on, :scheduled_at, :recurrence, :completed_at, :created_at).merge(tags: t.tags.map(&:name)) },
      calendar_events: @account.calendar_events.map { |e| e.slice(:id, :task_id, :title, :starts_at, :ends_at, :all_day, :source, :recurrence, :extension_id, :record_id).merge(sealed(e)) },
      focus_sessions: @account.focus_sessions.map { |f| f.slice(:id, :task_id, :started_at, :ended_at, :planned_minutes, :outcome) },
      routines: @account.routines.includes(:steps, runs: :step_runs).map do |r|
        r.slice(:id, :name, :icon, :color, :finish_by, :days).merge(
          steps: r.steps.map { |s| s.slice(:id, :name, :icon, :estimated_seconds, :optional, :position, :page_id) },
          runs: r.runs.map { |run| run.slice(:id, :started_at, :finished_at, :target_finish_at, :status).merge(steps: run.step_runs.map { |s| s.slice(:routine_step_id, :predicted_seconds, :started_at, :ended_at, :outcome) }) }
        )
      end
    }
  end

  private

  # A sealed row this request cannot open is exported as its ciphertext, so
  # the file never looks like an empty note.
  def sealed(record)
    record.readable? ? {} : { ciphertext: record.ciphertext, key_version: record.key_version }
  end
end
