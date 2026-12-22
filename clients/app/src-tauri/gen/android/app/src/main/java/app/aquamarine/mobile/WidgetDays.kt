package app.aquamarine.mobile

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import org.json.JSONObject

// What the app last sent (src/android_widget.ts `WidgetDays`), or nothing.
class WidgetDays(private val sent: JSONObject?) {
  // The workspace's zone, which the days were split in.
  private val zone: TimeZone = sent?.optString("zone").orEmpty().let { id ->
    TimeZone.getTimeZone(id).takeIf { it.id == id } ?: TimeZone.getDefault()
  }

  fun date(): String = SimpleDateFormat("yyyy-MM-dd", Locale.US).also { it.timeZone = zone }.format(Date())

  // Null when the app has not read that day.
  fun day(date: String): JSONObject? = sent?.optJSONObject("days")?.optJSONObject(date)

  fun nextMidnight(): Long = Calendar.getInstance(zone).apply {
    add(Calendar.DAY_OF_MONTH, 1)
    set(Calendar.HOUR_OF_DAY, 0)
    set(Calendar.MINUTE, 0)
    set(Calendar.SECOND, 0)
    set(Calendar.MILLISECOND, 0)
  }.timeInMillis

  companion object {
    private const val PREFS = "today_widget"
    private const val DAYS = "days"
    private const val WINDOW = 10 * 60_000L

    // Every widget drawn from the days.
    private val WIDGETS = listOf<DayWidget>(TodayWidget())

    // `json` null forgets everything stored: signed out, or another workspace.
    // The page's calls and the receivers run on different threads.
    @Synchronized
    fun save(context: Context, json: String?) {
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().apply {
        // "day" is what the Today widget stored before there were several.
        if (json == null) clear() else putString(DAYS, json).remove("day")
      }.commit()
      redraw(context)
    }

    @Synchronized
    fun redraw(context: Context) {
      val manager = AppWidgetManager.getInstance(context) ?: return
      val days = WidgetDays(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(DAYS, null)
        ?.let { runCatching { JSONObject(it) }.getOrNull() })
      var placed = false
      for (widget in WIDGETS) {
        val ids = manager.getAppWidgetIds(ComponentName(context, widget.javaClass))
        if (ids.isEmpty()) continue
        placed = true
        manager.updateAppWidget(ids, widget.views(context, days))
      }
      val alarms = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val midnight = PendingIntent.getBroadcast(context, 0, Intent(context, WidgetClock::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      // Inexact, so it needs no permission, and never early. Without a
      // wakeup, a sleeping phone redraws when it next wakes.
      if (placed) alarms.setWindow(AlarmManager.RTC, days.nextMidnight(), WINDOW, midnight) else alarms.cancel(midnight)
    }
  }
}

// A widget drawn from the days, listed in WidgetDays.WIDGETS.
abstract class DayWidget : AppWidgetProvider() {
  abstract fun views(context: Context, days: WidgetDays): RemoteViews

  // Also sent after a restart, which drops the alarm.
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = WidgetDays.redraw(context)

  override fun onDisabled(context: Context) = WidgetDays.redraw(context)
}

// Midnight, and the clock or time zone being set.
class WidgetClock : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = WidgetDays.redraw(context)
}
