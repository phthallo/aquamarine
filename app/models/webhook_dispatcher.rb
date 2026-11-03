module WebhookDispatcher
  def self.dispatch(record, action)
    event = event_name(record, action) or return
    record.account.webhooks.enabled.each do |webhook|
      next unless webhook.subscribed?(event)
      DeliverWebhookJob.perform_later(webhook, event, record.class.name, record.id)
    end
  end

  def self.event_name(record, action)
    case record
    when Task
      return "task.completed" if action == "updated" && record.saved_change_to_status? && record.done?
      action == "deleted" ? nil : "task.#{action}"
    when Page then action == "updated" ? "page.updated" : nil
    when RoutineRun then record.status == "finished" && action == "updated" ? "routine_run.finished" : nil
    when FocusSession then record.ended_at.present? && action == "updated" ? "focus_session.finished" : nil
    end
  end
end
