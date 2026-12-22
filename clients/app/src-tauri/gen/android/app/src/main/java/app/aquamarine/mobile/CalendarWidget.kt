package app.aquamarine.mobile

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews

// The Week widget: the current week, and what is on the day chosen in it.
// A narrow one has no room for the week and shows today.
class CalendarWidget : DayWidget() {
  override fun views(context: Context, days: WidgetDays, id: Int, size: SizeF): RemoteViews {
    val today = days.date()
    if (days.day(today) == null) return notLoaded(context, size)
    val narrow = size.width < NARROW
    val week = days.week()
    val chosen = days.chosen(id)?.takeIf { !narrow && it in week } ?: today
    val day = days.day(chosen)
    val lines = days.rows(chosen).map { Line(it) }
    val count = maxOf(lines.size, day?.optInt("count") ?: 0)
    val note = when {
      day == null -> context.getString(R.string.widget_not_loaded)
      lines.isEmpty() -> context.getString(R.string.widget_nothing)
      else -> null
    }
    val open = MainActivity.openIntent(context, "calendar/$chosen")
    if (narrow) return Message(context, size, days.title(today, false), note).list(lines, count).apply {
      opens(context, R.id.widget_root, open)
    }

    val views = RemoteViews(context.packageName, R.layout.widget_calendar)
    views.opens(context, R.id.widget_root, open)
    // The title is left out when there is no room for it and two rows.
    val title = lineHeight(context, 16f) + 12
    var space = size.height - 92
    val titled = space >= title + 96
    if (titled) space -= title
    views.setTextViewText(R.id.widget_day, days.title(chosen, true))
    views.setViewVisibility(R.id.widget_day, if (titled) View.VISIBLE else View.GONE)
    val listed = space >= 48
    views.show(R.id.widget_note, if (listed) note else null)
    if (listed) views.list(context, lines, count, size.width, space) else views.list(context, emptyList(), 0, size.width, 0f)

    views.removeAllViews(R.id.widget_week)
    for (date in week) {
      val cell = date(context, days, date, date == today, listed && date == chosen)
      if (listed) cell.setOnClickPendingIntent(R.id.widget_date, choose(context, id, date))
      else cell.opens(context, R.id.widget_date, MainActivity.openIntent(context, "calendar/$date"))
      views.addView(R.id.widget_week, cell)
    }
    return views
  }

  private fun date(context: Context, days: WidgetDays, date: String, today: Boolean, chosen: Boolean): RemoteViews {
    val cell = RemoteViews(context.packageName, R.layout.widget_date)
    val number = date.takeLast(2).trimStart('0')
    cell.setTextViewText(R.id.widget_weekday, WidgetDays.format(date, "EEE"))
    cell.setTextViewText(R.id.widget_number, number)
    cell.setTextViewText(R.id.widget_number_today, number)
    cell.setViewVisibility(R.id.widget_number, if (today) View.GONE else View.VISIBLE)
    cell.setViewVisibility(R.id.widget_number_today, if (today) View.VISIBLE else View.GONE)
    val events = days.rows(date).filter { it.event }
    for ((i, dot) in DOTS.withIndex()) {
      val event = events.getOrNull(i)
      if (event != null) cell.setInt(dot, "setImageLevel", event.dot)
      cell.setViewVisibility(dot, if (event == null) View.GONE else View.VISIBLE)
    }
    if (chosen) cell.setInt(R.id.widget_date, "setBackgroundResource", R.drawable.widget_chosen)
    val title = days.title(date, true)
    val count = days.day(date)?.optInt("events")
    val label = if (count == null) title else context.resources.getQuantityString(R.plurals.widget_events, count, title, count)
    cell.setContentDescription(R.id.widget_date, if (chosen) context.getString(R.string.widget_shown, label) else label)
    return cell
  }

  // The widget and the date are the intent's data, so that no two days, and
  // no two widgets, share a pending intent.
  private fun choose(context: Context, id: Int, date: String): PendingIntent = PendingIntent.getBroadcast(context, 0,
    Intent(context, CalendarWidget::class.java).setAction(ACTION_CHOOSE).setData(Uri.fromParts("aquamarine", "$id/$date", null)), PENDING)

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != ACTION_CHOOSE) return super.onReceive(context, intent)
    val (id, date) = intent.data?.schemeSpecificPart?.split('/')?.takeIf { it.size == 2 } ?: return
    WidgetDays.choose(context, id.toIntOrNull() ?: AppWidgetManager.INVALID_APPWIDGET_ID, date)
  }

  private companion object {
    const val ACTION_CHOOSE = "app.aquamarine.mobile.CHOOSE_DAY"
    val DOTS = intArrayOf(R.id.widget_dot0, R.id.widget_dot1, R.id.widget_dot2)
  }
}
