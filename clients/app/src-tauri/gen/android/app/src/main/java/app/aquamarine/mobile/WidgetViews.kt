package app.aquamarine.mobile

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.graphics.Paint
import android.os.Build
import android.util.SizeF
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import androidx.core.os.BundleCompat
import kotlin.math.ceil

// What the widgets share: their sizes, their taps and their lists.

// Below this width in dp a widget has no room for a time beside each title,
// or for the seven days of a week.
const val NARROW = 240f

private const val ROW = 48f
private const val SIZES_MAX = 16

// Draws one placed widget at each size the launcher shows it in. `views` is
// given the size in dp.
fun AppWidgetManager.draw(context: Context, id: Int, views: (SizeF) -> RemoteViews) {
  val options = getAppWidgetOptions(id)
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
    val sizes = BundleCompat.getParcelableArrayList(options, AppWidgetManager.OPTION_APPWIDGET_SIZES, SizeF::class.java)
    if (!sizes.isNullOrEmpty()) return updateAppWidget(id, RemoteViews(sizes.distinct().take(SIZES_MAX).associateWith(views)))
  }
  fun size(width: String, height: String): SizeF {
    val (w, h) = options.getInt(width) to options.getInt(height)
    if (w > 0 && h > 0) return SizeF(w.toFloat(), h.toFloat())
    // The launcher has not said: the size it is first placed at.
    val density = context.resources.displayMetrics.density
    return getAppWidgetInfo(id)?.let { SizeF(it.minWidth / density, it.minHeight / density) } ?: SizeF(NARROW, 110f)
  }
  val landscape = views(size(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT))
  val portrait = views(size(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT))
  updateAppWidget(id, RemoteViews(landscape, portrait))
}

const val PENDING = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT

fun RemoteViews.opens(context: Context, view: Int, intent: Intent) =
  setOnClickPendingIntent(view, PendingIntent.getActivity(context, 0, intent, PENDING))

fun appIntent(context: Context): Intent =
  Intent(context, MainActivity::class.java).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)

fun RemoteViews.show(view: Int, text: String?) {
  setTextViewText(view, text.orEmpty())
  setViewVisibility(view, if (text.isNullOrEmpty()) View.GONE else View.VISIBLE)
}

private fun px(context: Context, sp: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sp, context.resources.displayMetrics)

// The height in dp of one line of text at the phone's font size.
fun lineHeight(context: Context, sp: Float) = px(context, sp) * 1.35f / context.resources.displayMetrics.density

// How many lines the text needs in `width` dp, or null if a word is wider than that.
fun linesOf(context: Context, text: String, sp: Float, width: Float): Int? {
  val paint = Paint().apply { textSize = px(context, sp) }
  val room = width * context.resources.displayMetrics.density
  var lines = 0
  var line = ""
  for (word in text.split(' ')) {
    if (paint.measureText(word) > room) return null
    val longer = "$line $word"
    if (lines > 0 && paint.measureText(longer) <= room) line = longer
    else {
      lines++
      line = word
    }
  }
  return lines
}

// A title with a line under it, and room for a list (widget_message.xml).
class Message(private val context: Context, private val size: SizeF, title: String, note: String?) {
  val views = RemoteViews(context.packageName, R.layout.widget_message).apply {
    setTextViewText(R.id.widget_day, title)
    show(R.id.widget_note, note)
    opens(context, R.id.widget_root, appIntent(context))
  }
  // A narrow widget may need two lines for the note.
  private val used = 32 + lineHeight(context, 16f) + if (note == null) 0f else lineHeight(context, 14f) * if (size.width < NARROW) 2 else 1

  fun list(lines: List<Line>, count: Int): RemoteViews {
    views.list(context, lines, count, size.width, size.height - used)
    return views
  }
}

fun notLoaded(context: Context, size: SizeF) =
  Message(context, size, context.getString(R.string.app_name), context.getString(R.string.widget_not_loaded)).list(emptyList(), 0)

// A row and the time or day shown with it.
class Line(val row: WidgetRow, val at: String = row.at)

// Fills widget_list with the lines that fit in `space` dp, and widget_more
// with how many of the first `count` items are left out.
fun RemoteViews.list(context: Context, lines: List<Line>, count: Int, width: Float, space: Float) {
  val narrow = width < NARROW
  val height = if (narrow) maxOf(ROW, lineHeight(context, 13f) + lineHeight(context, 14f)) else ROW
  val footer = lineHeight(context, 14f)
  var fits = maxOf(0, (space / height).toInt())
  // The count takes the place of a row, but never of the only one.
  if (count > fits) fits = maxOf(minOf(fits, 1), ((space - footer) / height).toInt())
  val shown = lines.take(fits)
  removeAllViews(R.id.widget_list)
  val paint = Paint().apply { textSize = px(context, 13f) }
  val column = ceil(shown.maxOfOrNull { paint.measureText(it.at) } ?: 0f).toInt() + 2
  for (line in shown) {
    val views = RemoteViews(context.packageName, if (narrow) R.layout.widget_row_narrow else R.layout.widget_row)
    views.setTextViewText(R.id.widget_at, line.at)
    views.setTextViewText(R.id.widget_text, line.row.text)
    if (!narrow) {
      views.setInt(R.id.widget_at, "setMinWidth", column)
      views.setInt(R.id.widget_dot, "setImageLevel", line.row.dot)
      if (!line.row.event) views.setContentDescription(R.id.widget_dot, context.getString(R.string.widget_task))
    }
    views.opens(context, R.id.widget_row, MainActivity.openIntent(context, line.row.open))
    addView(R.id.widget_list, views)
  }
  val more = count - shown.size
  show(R.id.widget_more, if (more > 0 && space - shown.size * height >= footer) context.getString(R.string.widget_more, more) else null)
}
