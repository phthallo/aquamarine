package app.aquamarine.mobile

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.StyleSpan
import android.view.View
import android.widget.RemoteViews

// The Today widget: today from the days the app last read (WidgetDays.kt).
// It never reaches the server itself, so it shows what the app last saw and
// changes when the app next reads the days, or at midnight.
class TodayWidget : DayWidget() {
  override fun views(context: Context, days: WidgetDays): RemoteViews {
    val views = RemoteViews(context.packageName, R.layout.widget_today)
    val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    val open = Intent(context, MainActivity::class.java).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
    views.setOnClickPendingIntent(R.id.widget_root, PendingIntent.getActivity(context, 0, open, flags))
    val write = Intent(context, MainActivity::class.java).setAction(MainActivity.ACTION_COMPOSE)
    views.setOnClickPendingIntent(R.id.widget_write, PendingIntent.getActivity(context, 1, write, flags))

    val day = days.day(days.date())
    views.setTextViewText(R.id.widget_day, day?.optString("day")?.takeIf { it.isNotEmpty() } ?: context.getString(R.string.widget_today_name))
    val rows = day?.optJSONArray("rows")
    for ((i, id) in ROWS.withIndex()) {
      val row = rows?.optJSONObject(i)
      if (row == null) {
        views.setViewVisibility(id, View.GONE)
        continue
      }
      val at = row.optString("at")
      val line = SpannableStringBuilder(at).append("  ").append(row.optString("text"))
      line.setSpan(StyleSpan(Typeface.BOLD), 0, at.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      views.setTextViewText(id, line)
      views.setViewVisibility(id, View.VISIBLE)
    }
    val more = (day?.optInt("count") ?: 0) - ROWS.size
    val note = when {
      day == null -> context.getString(R.string.widget_not_loaded)
      rows == null || rows.length() == 0 -> context.getString(R.string.widget_nothing)
      more > 0 -> context.getString(R.string.widget_more, more)
      else -> null
    }
    views.setTextViewText(R.id.widget_note, note ?: "")
    views.setViewVisibility(R.id.widget_note, if (note == null) View.GONE else View.VISIBLE)
    return views
  }

  private companion object {
    val ROWS = intArrayOf(R.id.widget_row0, R.id.widget_row1, R.id.widget_row2, R.id.widget_row3, R.id.widget_row4)
  }
}
