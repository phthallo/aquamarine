package app.aquamarine.mobile

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Paint
import android.net.Uri
import android.os.Bundle
import android.text.format.DateFormat
import android.util.SizeF
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import java.util.Date
import kotlin.math.ceil
import org.json.JSONObject

// The Needs you widget: what waits for the member, with a tick or Accept and
// Dismiss where NeedsRows allows it, and what runs now. A narrow one shows
// the count alone.
class NeedsWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    redraw(context)
    NeedsStore.resume(context)
  }

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) = redraw(context)

  // The last one was removed.
  override fun onDisabled(context: Context) = NeedsStore.erase(context)

  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      ACTION_REFRESH -> NeedsStore.refresh(context)
      ACTION_DECIDE -> {
        val (id, version, decision) = intent.data?.schemeSpecificPart?.split('/')?.takeIf { it.size == 3 } ?: return
        if (decision == ACCEPT || decision == DISMISS) NeedsStore.decide(context, id, version, decision == ACCEPT)
      }
      else -> super.onReceive(context, intent)
    }
  }

  companion object {
    private const val ACTION_REFRESH = "app.aquamarine.mobile.REFRESH_NEEDS"
    private const val ACTION_DECIDE = "app.aquamarine.mobile.DECIDE_NEED"
    private const val ACCEPT = "accept"
    private const val DISMISS = "dismiss"

    private const val ROW = 48f
    private const val HEADER = 52f

    private val LABELS = mapOf(
      "question" to R.string.widget_question, "paused" to R.string.widget_paused, "limit" to R.string.widget_limit,
      "follow_up" to R.string.widget_follow_up, "stuck" to R.string.widget_stuck, "blocked" to R.string.widget_blocked,
      "overdue" to R.string.widget_overdue, "today" to R.string.widget_today_name
    )
    private val CHANGES = mapOf(
      "tasks_create" to R.plurals.widget_tasks_create, "tasks_complete" to R.plurals.widget_tasks_complete,
      "tasks_reopen" to R.plurals.widget_tasks_reopen, "tasks_pause" to R.plurals.widget_tasks_pause,
      "tasks_resume" to R.plurals.widget_tasks_resume, "tasks_unschedule" to R.plurals.widget_tasks_unschedule,
      "projects_create" to R.plurals.widget_projects_create
    )

    fun redraw(context: Context) {
      synchronized(NeedsStore) {
        val manager = AppWidgetManager.getInstance(context) ?: return
        val state = NeedsStore.state(context)
        for (id in manager.getAppWidgetIds(ComponentName(context, NeedsWidget::class.java))) {
          manager.draw(context, id) { if (state == null) signedOut(context, it) else if (it.width < NARROW) count(context, state, it) else Drawing(context, state, it).views }
        }
      }
    }

    private fun signedOut(context: Context, size: SizeF) =
      Message(context, size, context.getString(R.string.widget_needs_name), context.getString(R.string.widget_needs_not_loaded)).list(emptyList(), 0)

    private fun clock(context: Context, at: Long): String = DateFormat.getTimeFormat(context).format(Date(at))

    // "2 running, updated 10:42". `more` rows are left out, and `running` are not listed.
    private fun status(context: Context, state: JSONObject, more: Int, running: Int): String {
      val updated = state.optLong("updated")
      val time = if (updated > 0) clock(context, updated) else null
      return listOfNotNull(
        if (more > 0) context.getString(R.string.widget_more, more) else null,
        if (running > 0) context.getString(R.string.widget_running_count, running) else null,
        when {
          state.optBoolean("refreshing") || (time == null && !state.optBoolean("unreachable")) -> context.getString(R.string.widget_loading)
          state.optBoolean("unreachable") -> context.getString(R.string.widget_unreachable) + if (time == null) "" else ", " + context.getString(R.string.widget_updated, time)
          else -> context.getString(R.string.widget_updated, time)
        }
      ).joinToString(", ").replaceFirstChar { it.uppercase() }
    }

    private fun refreshes(context: Context, views: RemoteViews) = views.setOnClickPendingIntent(R.id.widget_refresh,
      PendingIntent.getBroadcast(context, 0, Intent(context, NeedsWidget::class.java).setAction(ACTION_REFRESH), PENDING))

    private fun count(context: Context, state: JSONObject, size: SizeF): RemoteViews {
      val views = RemoteViews(context.packageName, R.layout.widget_needs_count)
      views.opens(context, R.id.widget_root, appIntent(context))
      refreshes(context, views)
      views.setTextViewText(R.id.widget_number, if (state.optLong("updated") > 0) state.optInt("count").toString() else "–")
      val room = size.height - 32 - lineHeight(context, 44f) - lineHeight(context, 16f)
      val status = status(context, state, 0, state.optJSONArray("running")?.length() ?: 0)
      views.show(R.id.widget_note, if (room >= lineHeight(context, 13f)) status else null)
      views.setInt(R.id.widget_note, "setMaxLines", if (room >= 2 * lineHeight(context, 13f)) 2 else 1)
      return views
    }
  }

  private class Drawing(private val context: Context, private val state: JSONObject, private val size: SizeF) {
    val views = RemoteViews(context.packageName, R.layout.widget_needs)
    private val rows = NeedsStore.rows(state)
    private val running = state.optJSONArray("running").let { all -> (0 until (all?.length() ?: 0)).map { all!!.getJSONObject(it) } }
    private val small = lineHeight(context, 13f)
    private var space = size.height
    private var filled = false

    init {
      views.opens(context, R.id.widget_root, appIntent(context))
      refreshes(context, views)
      views.removeAllViews(R.id.widget_list)
      // A short widget has the status under its title.
      val footer = small + 12
      val short = size.height < HEADER + 2 * ROW + footer
      space -= if (short) maxOf(HEADER, lineHeight(context, 16f) + small + 4) else HEADER + footer

      // One running item keeps its place below two rows.
      val heading = small + 10
      val line = maxOf(34f, lineHeight(context, 15f))
      val kept = if (running.isNotEmpty() && space >= 2 * ROW + heading + line) heading + line else 0f
      space -= kept
      var shown = 0
      for (row in rows) {
        if (!add(row, rows.size > shown + 1)) break
        shown++
      }
      if (rows.isEmpty() && state.optLong("updated") > 0 && space >= ROW) {
        views.addView(R.id.widget_list, RemoteViews(context.packageName, R.layout.widget_needs_none))
        space -= ROW
      }
      space += kept
      val listed = if (running.isEmpty()) 0 else ((space - heading) / line).toInt().coerceIn(0, running.size)
      if (listed > 0) views.addView(R.id.widget_list, RemoteViews(context.packageName, R.layout.widget_needs_heading))
      for (item in running.take(listed)) {
        val view = RemoteViews(context.packageName, R.layout.widget_needs_running)
        view.setTextViewText(R.id.widget_text, item.optString("title"))
        view.show(R.id.widget_at, item.optLong("at").takeIf { it > 0 }?.let { context.getString(R.string.widget_since, clock(context, it)) })
        views.addView(R.id.widget_list, view)
      }

      val status = status(context, state, state.optInt("count") - shown, running.size - listed)
      views.show(R.id.widget_note, if (short) status else null)
      views.show(R.id.widget_more, if (short) null else status)
    }

    // Adds the row if there is room for it. `others`: more rows follow, so a
    // set of changes with full buttons leaves room for one of them.
    private fun add(row: NeedsRow, others: Boolean): Boolean {
      if (row.kind == NeedsRow.SET) {
        val title = changesTitle(row)
        // The names of several changes are in the note.
        val note = if (row.count > 0) row.note else ""
        val wide = size.width - 40
        val lines = lines(title, 15f, wide)
        val noteLines = lines(note, 13f, wide)
        val full = lineHeight(context, 15f) * lines + small * noteLines + ROW + 16
        val short = maxOf(ROW, lineHeight(context, 15f) + small)
        // No buttons where a part of what they decide would be cut off.
        val buttons = when {
          lines <= 2 && noteLines <= 2 && space >= full + if (others) ROW else 0f -> true
          lines(title, 15f, wide - 2 * ROW) == 1 && lines(note, 13f, wide - 2 * ROW) == 1 && space >= short -> false
          else -> null
        }
        if (buttons != null) {
          space -= if (buttons) full else short
          views.addView(R.id.widget_list, set(row, title, buttons))
          return true
        }
      }
      val height = maxOf(ROW, lineHeight(context, 15f))
      if (space < height) return false
      space -= height
      views.addView(R.id.widget_list, line(row))
      return true
    }

    // How many lines the text takes. Past one, a tenth of each may be left empty by the break.
    private fun lines(text: String, sp: Float, width: Float): Int {
      val metrics = context.resources.displayMetrics
      val wide = Paint().apply { textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sp, metrics) }.measureText(text) / (width * metrics.density)
      return if (wide <= 1) 1 else maxOf(2, ceil(wide / 0.9f).toInt())
    }

    // The note stays in view beside live buttons when it has the names.
    private fun changesTitle(row: NeedsRow) =
      if (row.count > 0 && NeedsStore.failed(state, row.id)) "${context.getString(R.string.widget_failed)}: ${title(row)}" else title(row)

    private fun title(row: NeedsRow) = when {
      row.title.isNotEmpty() -> row.title
      row.count > 0 -> context.resources.getQuantityString(CHANGES[row.tool] ?: R.plurals.widget_changes, row.count, row.count)
      else -> LABELS[row.label]?.let { context.getString(it) }.orEmpty()
    }

    // What the server made of a tap, or null.
    private fun outcome(row: NeedsRow) = when {
      NeedsStore.sending(state, row.id) -> context.getString(R.string.widget_sending)
      NeedsStore.failed(state, row.id) -> context.getString(R.string.widget_failed)
      else -> null
    }

    private fun line(row: NeedsRow): RemoteViews {
      val task = row.kind == NeedsRow.TASK
      val view = RemoteViews(context.packageName, if (task) R.layout.widget_needs_task else R.layout.widget_needs_open)
      val label = when {
        row.note.isNotEmpty() -> row.note
        row.title.isEmpty() -> null
        row.at > 0 -> clock(context, row.at)
        else -> LABELS[row.label]?.let { context.getString(it) }
      }
      view.setTextViewText(R.id.widget_text, title(row))
      view.show(R.id.widget_at, outcome(row) ?: label)
      view.opens(context, R.id.widget_row, if (row.open.isEmpty()) appIntent(context) else MainActivity.openIntent(context, row.open))
      if (!task) return view
      val sending = NeedsStore.sending(state, row.id)
      view.setInt(R.id.widget_tick, "setImageAlpha", if (sending) 90 else 255)
      view.setContentDescription(R.id.widget_tick, context.getString(R.string.widget_mark_done, title(row)))
      decides(view, R.id.widget_tick, row, ACCEPT)
      return view
    }

    private fun set(row: NeedsRow, title: String, buttons: Boolean): RemoteViews {
      val view = RemoteViews(context.packageName, if (buttons) R.layout.widget_needs_set else R.layout.widget_needs_set_short)
      view.setTextViewText(R.id.widget_text, title)
      val failed = NeedsStore.failed(state, row.id)
      view.setTextViewText(R.id.widget_at, if (failed && row.count > 0) row.note else outcome(row) ?: row.note)
      view.opens(context, R.id.widget_row, appIntent(context))
      if (NeedsStore.sending(state, row.id)) {
        view.setViewVisibility(R.id.widget_buttons, View.INVISIBLE)
        return view
      }
      decides(view, R.id.widget_accept, row, ACCEPT)
      decides(view, R.id.widget_dismiss, row, DISMISS)
      // One filled button, on the first set that has room for it.
      if (buttons && !filled) {
        filled = true
        view.setInt(R.id.widget_accept, "setBackgroundResource", R.drawable.widget_filled)
        view.setTextColor(R.id.widget_accept, context.getColor(R.color.white))
      }
      return view
    }

    // The row and the answer are the intent's data, so that no two buttons
    // share a pending intent.
    private fun decides(view: RemoteViews, button: Int, row: NeedsRow, decision: String) = view.setOnClickPendingIntent(button,
      PendingIntent.getBroadcast(context, 0, Intent(context, NeedsWidget::class.java).setAction(ACTION_DECIDE)
        .setData(Uri.fromParts("aquamarine", "${row.id}/${row.version}/$decision", null)), PENDING))
  }
}
