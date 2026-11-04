module ApplicationHelper
  def page_title(text)
    content_for(:title) { "#{text} · Aquamarine" }
    text
  end

  def flashes
    safe_join(flash.filter_map { |kind, message| tag.div(message, class: "flash #{kind}", role: kind == "alert" ? "alert" : "status") if message.present? })
  end

  def timezone_options
    ActiveSupport::TimeZone.all.group_by { |tz| tz.tzinfo.name }.map do |identifier, zones|
      city = identifier.split("/").last.tr("_", " ")
      zone = zones.find { |tz| tz.name == city } || zones.first
      [ zone.to_s, identifier ]
    end
  end
end
