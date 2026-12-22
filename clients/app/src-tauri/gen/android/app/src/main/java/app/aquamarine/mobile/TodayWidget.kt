package app.aquamarine.mobile

import android.content.Context
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.StyleSpan
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews

// The Today widget: today from the days the app last read (WidgetDays.kt).
// It never reaches the server itself, so it shows what the app last saw and
// changes when the app next reads the days, or at midnight. Its layout is
// the same at every size.
class TodayWidget : DayWidget() {
  override fun views(context: Context, days: WidgetDays, id: Int, size: SizeF): RemoteViews {
    val views = RemoteViews(context.packageName, R.layout.widget_today)
    views.opens(context, R.id.widget_root, appIntent(context))
    views.opens(context, R.id.widget_write, writeIntent(context))

    val day = days.day(days.date())
    views.setTextViewText(R.id.widget_day, day?.optString("day")?.takeIf { it.isNotEmpty() } ?: context.getString(R.string.widget_today_name))
    val rows = day?.optJSONArray("rows")
    for ((i, line) in ROWS.withIndex()) {
      val row = rows?.optJSONObject(i)
      if (row == null) {
        views.setViewVisibility(line, View.GONE)
        continue
      }
      val at = row.optString("at")
      val text = SpannableStringBuilder(at).append("  ").append(row.optString("text"))
      text.setSpan(StyleSpan(Typeface.BOLD), 0, at.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      views.setTextViewText(line, text)
      views.setViewVisibility(line, View.VISIBLE)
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
