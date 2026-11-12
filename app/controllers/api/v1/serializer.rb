module Api::V1::Serializer
  module_function

  def serialize(record)
    case record
    when Task
      record.slice(:id, :title, :notes, :status, :priority, :duration_minutes, :due_on, :scheduled_at, :recurrence, :board_column,
        :location, :category, :record_refs, :project_id, :parent_id, :page_id, :completed_at, :paused_at, :position, :created_at, :updated_at)
        .merge(tags: record.tags.map(&:name), scheduled_end: record.scheduled_end)
    when Project then record.slice(:id, :name, :color, :keyword, :page_id, :position, :archived_at, :updated_at)
    when Page
      record.slice(:id, :kind, :title, :icon, :body, :parent_id, :position, :template, :favorite, :archived_at, :updated_at)
        .merge(tags: record.tags.map(&:name), links: record.link_titles, aliases: record.aliases, category: record.category, date: record.note_date,
          publication: record.publication && publication_summary(record.publication))
        .merge(sealed_fields(record))
    when Publication
      publication_summary(record).merge(record.slice(:id, :slug, :author_name, :display, :edited_at, :taken_down_at, :takedown_reason, :expires_at, :domain_id))
        .merge(password: record.password_digest.present?)
    when PublishingDomain
      record.slice(:id, :host, :status, :failure, :checked_at, :verified_at, :created_at)
        .merge(records: [ { type: "CNAME", name: record.host, value: Aquamarine.host },
                          { type: "TXT", name: record.record_name, value: record.token } ],
               publications: record.publications.map { { title: _1.title, path: _1.path, live: _1.live? } })
    when CalendarEvent
      record.slice(:id, :title, :starts_at, :ends_at, :all_day, :location, :meeting_url, :source, :task_id, :extension_id, :record_id, :recurrence, :updated_at)
        .merge(tags: record.tags.map(&:name), record_refs: record.ref_list).merge(sealed_fields(record))
    when FocusSession then record.slice(:id, :task_id, :started_at, :ended_at, :planned_minutes, :outcome, :auto_extend)
      .merge(task_title: record.task&.title, task_scheduled_at: record.task&.scheduled_at)
    when Routine
      record.slice(:id, :name, :icon, :color, :days, :halfway_cue, :sound, :position, :archived_at, :updated_at).merge(
        finish_by: record.finish_by&.strftime("%H:%M"),
        predicted_seconds: record.predicted_seconds,
        steps: record.steps.map { |s| s.slice(:id, :name, :icon, :estimated_seconds, :optional, :position, :page_id).merge(predicted_seconds: s.predicted_seconds) }
      )
    when RoutineStep then record.slice(:id, :routine_id, :name, :icon, :estimated_seconds, :optional, :position, :page_id)
    when RoutineRun
      now = Time.current
      record.slice(:id, :routine_id, :started_at, :finished_at, :target_finish_at, :status).merge(
        predicted_finish_at: record.running? ? record.predicted_finish_at(now) : nil,
        behind_seconds: record.running? ? record.behind_seconds(now) : nil,
        current_step_run_id: record.current_step_run&.id,
        steps: record.step_runs.map do |s|
          { id: s.id, step_id: s.routine_step_id, name: s.name, icon: s.icon, optional: s.optional, position: s.position,
            predicted_seconds: s.predicted_seconds, started_at: s.started_at, ended_at: s.ended_at, outcome: s.outcome,
            elapsed_seconds: s.elapsed_seconds(now) }
        end
      )
    when Tag then record.slice(:id, :name, :color)
    when Notification then record.slice(:id, :kind, :title, :body, :path, :read_at, :created_at)
    when Session
      record.slice(:id, :kind, :name, :user_agent, :ip_address, :last_used_at, :last_used_ip, :created_at, :expires_at, :scopes, :extension_id, :public_key, :token_certificate, :token_signer_id)
        .merge(current: record == Current.session, carries_keys: record.key_token?,
          collection_keys: record.collection_keys.select { _1.account_id == Current.account&.id }.map { _1.slice(:extension_id, :collection, :key_version) })
    when Passkey then record.slice(:id, :name, :created_at)
    when Webhook then record.slice(:id, :url, :events, :enabled, :last_delivered_at, :last_status, :created_at)
    when Membership
      record.slice(:id, :role, :user_id, :created_at)
        .merge(name: record.user.name, email_address: record.user.identity.email_address, you: record.user_id == Current.user&.id)
    when Invitation then record.slice(:id, :email_address, :created_at)
    when ExtensionRecord
      base = record.slice(:id, :extension_id, :collection, :created_at, :updated_at)
      record.readable? ? base.merge(data: record.payload) : base.merge(ciphertext: record.ciphertext, key_version: record.key_version)
    when ExtensionInstall
      record.slice(:extension_id, :name, :version, :updated_at, :encrypted_collections).merge(collections: record.collections.keys, tools: record.tool_names)
    else record.respond_to?(:attributes) ? record.attributes : record
    end
  end

  # A sealed row the request cannot open answers its ciphertext, with its
  # sealed fields null rather than blank so a client never takes them for
  # empty text. A field sealed after the row was (a page's title) is still
  # in its plain column until the collection moves to a new key.
  def sealed_fields(record)
    return {} if record.readable?
    record.sealed_fields.to_h { [ _1.to_sym, record.read_attribute(_1).presence ] }.merge(ciphertext: record.ciphertext, key_version: record.key_version)
  end

  # `stale` means the page changed since the snapshot was taken.
  def publication_summary(publication)
    { path: publication.path, domain: publication.domain&.host, live: publication.live?, stale: publication.stale?, published_at: publication.published_at }
  end
end
