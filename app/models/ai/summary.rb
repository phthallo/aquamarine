# The one line a proposed change shows the user, built from the tool's
# arguments and the records they name rather than from the model's words,
# so the card says what will actually happen.
module Ai::Summary
  module_function

  def for(tool, args, account)
    return "#{tool.server.name}: #{tool.remote_name.tr('_', ' ')}#{remote_hint(args)}" if tool.remote?
    return extension(tool, args).first(300) if tool.extension

    args = tool.sent_args(args).symbolize_keys
    case tool.name
    when "notes_create" then "Create page #{quoted(args[:title])}#{in_parent(account, args[:parent_id])}"
    when "notes_update" then "Edit page #{page(account, args[:id])}: #{fields(args)}"
    when "notes_move" then "Move #{page(account, args[:id])} #{args[:parent_id].present? ? "into #{page(account, args[:parent_id])}" : 'to the top level'}"
    when "notes_archive" then "Archive #{page(account, args[:id])}"
    when "tasks_create" then "Create task #{quoted(args[:title])}#{when_text(args)}"
    when "tasks_update" then "Change task #{task(account, args[:id])}: #{fields(args)}"
    when "tasks_complete" then "Complete task #{task(account, args[:id])}"
    when "tasks_reopen" then "Reopen task #{task(account, args[:id])}"
    when "events_create" then "Create event #{quoted(args[:title])} at #{time(args[:starts_at])}"
    when "events_update" then "Change event #{event(account, args[:id])}: #{fields(args)}"
    when "events_delete" then "Delete event #{event(account, args[:id])}"
    when "routines_start" then "Start routine #{quoted(account.routines.find_by(id: args[:id])&.name)}"
    when "notes_publish" then "Publish #{page(account, args[:id])} on the web"
    when "notes_unpublish" then "Take #{page(account, args[:id])} off the web"
    else tool.name.tr("_", " ").capitalize
    end.first(300)
  end

  def quoted(text)
    "“#{text.to_s.squish.truncate(80).presence || 'untitled'}”"
  end

  def page(account, id) = quoted(account.pages.find_by(id: id)&.display_title || "unknown page")
  def task(account, id) = quoted(account.tasks.find_by(id: id)&.title || "unknown task")
  def event(account, id) = quoted(account.calendar_events.find_by(id: id)&.title || "unknown event")

  def in_parent(account, id)
    id.present? ? " in #{page(account, id)}" : ""
  end

  def fields(args)
    args.except(:id).map { |key, value| key == :title ? "title to #{quoted(value)}" : key.to_s.tr("_", " ") }.join(", ").presence || "no changes"
  end

  def when_text(args)
    return " on #{args[:due_on]}" if args[:due_on].present?
    args[:scheduled_at].present? ? " at #{time(args[:scheduled_at])}" : ""
  end

  def time(value)
    Time.zone.parse(value.to_s)&.strftime("%a %-d %b %H:%M") || value.to_s
  rescue ArgumentError
    value.to_s
  end

  # Names the record by its own name or title: People: update “Ben Dixon”.
  def extension(tool, args)
    args = tool.sent_args(args)
    if args["id"].present?
      record = tool.extension.records(tool.extension_tool["collection"]).find_by(id: args["id"])
      label = record&.readable? && (record.payload["name"] || record.payload["title"])
    end
    label ||= args["name"] || args["title"] || args.values.find { _1.is_a?(String) && _1.present? }
    "#{tool.extension.name}: #{tool.extension_tool['name'].tr('_', ' ')}#{" #{quoted(label)}" if label.present?}"
  end

  def remote_hint(args)
    first = (args || {}).to_h.values.find { _1.is_a?(String) && _1.present? }
    first ? " #{quoted(first)}" : ""
  end
end
