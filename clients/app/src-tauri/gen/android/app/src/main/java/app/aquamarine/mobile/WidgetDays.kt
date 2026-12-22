package app.aquamarine.mobile

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.os.Bundle
import android.util.SizeF
import android.widget.RemoteViews
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import org.json.JSONObject

// One of a day's events or tasks (src/android_widget.ts `WidgetRow`).
class WidgetRow(row: JSONObject) {
  val at: String = row.optString("at")
  val end: String = row.optString("end")
  val text: String = row.optString("text")
  val place: String = row.optString("place")
  val open: String = row.optString("open")
  val event = row.optString("kind") == "event"
  // 0 for an all-day event and a task with no time.
  val starts = row.optLong("starts")
  // When it is over, or 0.
  val last = maxOf(starts, row.optLong("ends"))

  // Items with a time come first, then events that last the day or longer,
  // then tasks with no time.
  val rank = if (starts > 0 && last - starts < DAY_MS) 0 else if (event) 1 else 2

  // The same for one event on each day it covers. An encrypted event's
  // route is its day, so encrypted all-day events are never taken for one.
  val key = if (starts > 0) "$starts $text" else if (open.startsWith("event/")) open.substringBeforeLast('/') else open

  // The level in drawable/widget_dot.xml.
  val dot = if (!event) TASK_DOT else COLOURS.indexOf(row.optString("colour")).takeIf { it >= 0 } ?: COLOURS.indexOf("blue")

  private companion object {
    const val DAY_MS = 86_400_000L
    val COLOURS = listOf("gray", "blue", "teal", "green", "amber", "rose", "violet")
    const val TASK_DOT = 7
  }
}

// What the app last sent (src/android_widget.ts `WidgetDays`), or nothing.
class WidgetDays private constructor(private val prefs: SharedPreferences) {
  private val sent = prefs.getString(DAYS, null)?.let { runCatching { JSONObject(it) }.getOrNull() }

  // The workspace's zone, which the days were split in.
  private val zone: TimeZone = sent?.optString("zone").orEmpty().let { id ->
    TimeZone.getTimeZone(id).takeIf { it.id == id } ?: TimeZone.getDefault()
  }

  fun date(): String = SimpleDateFormat(ISO, Locale.US).also { it.timeZone = zone }.format(Date())

  // Null when the app has not read that day.
  fun day(date: String): JSONObject? = sent?.optJSONObject("days")?.optJSONObject(date)

  fun rows(date: String): List<WidgetRow> {
    val rows = day(date)?.optJSONArray("rows") ?: return emptyList()
    return (0 until rows.length()).mapNotNull { i -> rows.optJSONObject(i)?.let { WidgetRow(it) } }
  }

  // "Tue 22 Dec", or "Tuesday 22 Dec", with the date as the member writes it.
  fun title(date: String, long: Boolean): String {
    val written = day(date)?.optString("day").orEmpty().substringAfter(' ', "")
    return "${format(date, if (long) "EEEE" else "EEE")} ${written.ifEmpty { format(date, "d MMM") }}"
  }

  // The dates of the current week.
  fun week(): List<String> {
    val today = date()
    val day = Calendar.getInstance(UTC, Locale.US).apply { time = parse(today) }.get(Calendar.DAY_OF_WEEK)
    val first = if (sent?.optString("week") == "sunday") Calendar.SUNDAY else Calendar.MONDAY
    val start = plus(today, -((day - first + 7) % 7))
    return (0..6).map { plus(start, it) }
  }

  // The day chosen today in a Week widget. The next day it is today again.
  fun chosen(id: Int): String? = prefs.getString("$CHOSEN$id", null)?.split('/')?.takeIf { it.size == 2 && it[0] == date() }?.get(1)

  // When a widget may next change by itself: an item of today is over, or
  // the day is.
  private fun nextChange(): Long {
    val now = System.currentTimeMillis()
    val midnight = nextMidnight()
    return minOf(midnight, rows(date()).map { it.last }.filter { it > now }.minOrNull() ?: midnight)
  }

  private fun nextMidnight(): Long = Calendar.getInstance(zone).apply {
    add(Calendar.DAY_OF_MONTH, 1)
    set(Calendar.HOUR_OF_DAY, 0)
    set(Calendar.MINUTE, 0)
    set(Calendar.SECOND, 0)
    set(Calendar.MILLISECOND, 0)
  }.timeInMillis

  companion object {
    private const val PREFS = "today_widget"
    private const val DAYS = "days"
    private const val CHOSEN = "chosen_"
    private const val WINDOW = 10 * 60_000L
    private const val ISO = "yyyy-MM-dd"
    private val UTC: TimeZone = TimeZone.getTimeZone("UTC")

    // Every widget drawn from the days.
    private val WIDGETS = listOf(TodayWidget(), EventsWidget(), CalendarWidget())

    // Dates are counted in UTC, where every day has 24 hours.
    private fun utc(pattern: String) = SimpleDateFormat(pattern, Locale.ENGLISH).also { it.timeZone = UTC }
    private fun parse(date: String): Date = utc(ISO).parse(date)!!
    fun format(date: String, pattern: String): String = utc(pattern).format(parse(date))
    fun plus(date: String, days: Int): String = utc(ISO).format(Date(parse(date).time + days * 86_400_000L))

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    // `json` null forgets everything stored: signed out, or another workspace.
    // The page's calls and the receivers run on different threads.
    @Synchronized
    fun save(context: Context, json: String?) {
      prefs(context).edit().apply {
        // "day" is what the Today widget stored before there were several.
        if (json == null) clear() else putString(DAYS, json).remove("day")
      }.commit()
      redraw(context)
    }

    @Synchronized
    fun choose(context: Context, id: Int, date: String) {
      val prefs = prefs(context)
      prefs.edit().putString("$CHOSEN$id", "${WidgetDays(prefs).date()}/$date").commit()
      redraw(context)
    }

    @Synchronized
    fun redraw(context: Context) {
      val manager = AppWidgetManager.getInstance(context) ?: return
      val prefs = prefs(context)
      val days = WidgetDays(prefs)
      val placed = mutableSetOf<Int>()
      for (widget in WIDGETS) {
        for (id in manager.getAppWidgetIds(ComponentName(context, widget.javaClass))) {
          placed += id
          manager.draw(context, id) { widget.views(context, days, id, it) }
        }
      }
      val removed = prefs.all.keys.filter { it.startsWith(CHOSEN) && it.removePrefix(CHOSEN).toIntOrNull() !in placed }
      if (removed.isNotEmpty()) prefs.edit().apply { removed.forEach { remove(it) } }.apply()
      val alarms = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val change = PendingIntent.getBroadcast(context, 0, Intent(context, WidgetClock::class.java), PENDING)
      // Inexact, so it needs no permission, and never early. Without a
      // wakeup, a sleeping phone redraws when it next wakes.
      if (placed.isNotEmpty()) alarms.setWindow(AlarmManager.RTC, days.nextChange(), WINDOW, change) else alarms.cancel(change)
    }
  }
}

// A widget drawn from the days, listed in WidgetDays.WIDGETS.
abstract class DayWidget : AppWidgetProvider() {
  // `size` is in dp.
  abstract fun views(context: Context, days: WidgetDays, id: Int, size: SizeF): RemoteViews

  // Also sent after a restart, which drops the alarm.
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = WidgetDays.redraw(context)

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) = WidgetDays.redraw(context)

  // Forgets the removed widget's chosen day, and cancels the alarm after the last one.
  override fun onDeleted(context: Context, ids: IntArray) = WidgetDays.redraw(context)
}

// The next change in the days, and the clock or time zone being set.
class WidgetClock : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = WidgetDays.redraw(context)
}
