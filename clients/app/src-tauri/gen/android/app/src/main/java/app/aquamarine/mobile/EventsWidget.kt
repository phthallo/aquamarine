package app.aquamarine.mobile

import android.content.Context
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews

// The Next event widget: what is on now or next today, then what follows
// it over the week.
class EventsWidget : DayWidget() {
  override fun views(context: Context, days: WidgetDays, id: Int, size: SizeF): RemoteViews {
    val today = days.date()
    val day = days.day(today) ?: return notLoaded(context, size)
    val now = System.currentTimeMillis()
    val all = days.rows(today)
    val left = all.filter { it.last == 0L || it.last > now }.sortedBy { it.rank }
    // Rows over the limit in android_widget.ts are only counted.
    val unread = maxOf(0, day.optInt("count") - all.size)
    val count = left.size + unread
    val later = if (unread > 0) emptyList() else (1..6).flatMap { later(context, days, WidgetDays.plus(today, it), it == 1) }
    val narrow = size.width < NARROW
    val next = left.firstOrNull()
    if (next == null) {
      val note = when {
        unread > 0 -> context.getString(R.string.widget_more, unread)
        all.isEmpty() -> context.getString(R.string.widget_nothing)
        else -> context.getString(R.string.widget_nothing_else)
      }
      return Message(context, size, days.title(today, !narrow), note).list(later, 0).apply {
        opens(context, R.id.widget_root, MainActivity.openIntent(context, "calendar/$today"))
      }
    }

    val views = RemoteViews(context.packageName, if (narrow) R.layout.widget_events_narrow else R.layout.widget_events)
    views.setTextViewText(R.id.widget_at, if (next.end.isEmpty() || narrow) next.at else context.getString(R.string.widget_from_to, next.at, next.end))
    views.setTextViewText(R.id.widget_text, next.text)
    views.opens(context, R.id.widget_next, MainActivity.openIntent(context, next.open))
    views.opens(context, R.id.widget_root, MainActivity.openIntent(context, "calendar/$today"))
    var space = size.height - 40 - lineHeight(context, 13f)
    if (narrow) {
      val title = lineHeight(context, 21f)
      val lines = if (space >= title * 2) 2 else 1
      views.setInt(R.id.widget_text, "setMaxLines", lines)
      space -= title * lines
    } else {
      space -= lineHeight(context, 26f)
      val place = lineHeight(context, 14f)
      val placed = next.place.isNotEmpty() && space >= place
      views.setTextViewText(R.id.widget_place, next.place)
      views.setViewVisibility(R.id.widget_place, if (placed) View.VISIBLE else View.GONE)
      if (placed) space -= place
    }
    val following = left.drop(1).map { Line(it) } + later
    views.list(context, following.mapIndexed { i, line ->
      if (narrow && i == 0 && line.row.starts > 0) Line(line.row, context.getString(R.string.widget_then, line.at)) else line
    }, count - 1, size.width, space)
    return views
  }

  // A later day's events and timed tasks, without what carries on from the
  // day before.
  private fun later(context: Context, days: WidgetDays, date: String, tomorrow: Boolean): List<Line> {
    val before = days.rows(WidgetDays.plus(date, -1)).map { it.key }.toSet()
    val weekday = WidgetDays.format(date, "EEE")
    return days.rows(date).filter { (it.event || it.starts > 0) && it.key !in before }.map {
      Line(it, if (it.starts > 0) "$weekday ${it.at}" else if (tomorrow) context.getString(R.string.widget_tomorrow) else weekday)
    }
  }
}
