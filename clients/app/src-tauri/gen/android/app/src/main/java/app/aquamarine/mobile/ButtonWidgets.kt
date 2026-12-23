package app.aquamarine.mobile

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews

// Below this width in dp a button is its icon alone.
private const val LABELLED = 200f

fun writeIntent(context: Context) = Intent(context, CaptureActivity::class.java)

// The widgets that only open a box. They are drawn when placed or resized.
abstract class ButtonWidget : AppWidgetProvider() {
  abstract fun views(context: Context, size: SizeF): RemoteViews

  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    for (id in ids) manager.draw(context, id) { views(context, it) }
  }

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) =
    onUpdate(context, manager, intArrayOf(id))

  protected fun one(context: Context, size: SizeF, icon: Int, label: Int, intent: Intent, note: String? = null): RemoteViews {
    val labelled = size.width >= LABELLED
    val views = RemoteViews(context.packageName, if (labelled) R.layout.widget_action else R.layout.widget_action_icon)
    views.setImageViewResource(R.id.widget_icon, icon)
    if (labelled) {
      views.setTextViewText(R.id.widget_text, context.getString(label))
      // One cell can be too low for two lines of large text.
      val fits = size.height >= lineHeight(context, 16f) + lineHeight(context, 14f)
      views.show(R.id.widget_note, note.takeIf { fits })
      views.setInt(R.id.widget_text, "setMaxLines", if (size.height < 2 * lineHeight(context, 16f) || (note != null && fits)) 1 else 2)
    }
    views.setContentDescription(R.id.widget_root, listOfNotNull(context.getString(label), note).joinToString(", "))
    views.opens(context, R.id.widget_root, intent)
    return views
  }
}

// Says how many captures wait, so Captures redraws it too.
class WriteWidget : ButtonWidget() {
  override fun views(context: Context, size: SizeF): RemoteViews {
    val waiting = Captures.store(context).waiting()
    val note = if (waiting > 0) context.getString(R.string.widget_waiting, waiting) else null
    return one(context, size, R.drawable.widget_pencil, R.string.widget_add_note, writeIntent(context), note)
  }

  companion object {
    fun redraw(context: Context) {
      val manager = AppWidgetManager.getInstance(context) ?: return
      WriteWidget().onUpdate(context, manager, manager.getAppWidgetIds(ComponentName(context, WriteWidget::class.java)))
    }
  }
}

class AskWidget : ButtonWidget() {
  override fun views(context: Context, size: SizeF) =
    one(context, size, R.drawable.widget_speech, R.string.widget_ask, MainActivity.askIntent(context))
}

// Today's note and the AI, with prepared questions where they fit.
class PromptsWidget : ButtonWidget() {
  override fun views(context: Context, size: SizeF): RemoteViews {
    val fits = ((size.height - 88) / 48).toInt()
    val views = RemoteViews(context.packageName, when {
      size.width < LABELLED -> R.layout.widget_prompts_icons
      fits < 1 -> R.layout.widget_prompts_bar
      else -> R.layout.widget_prompts
    })
    views.opens(context, R.id.widget_write, writeIntent(context))
    if (size.width < LABELLED || fits < 1) {
      views.opens(context, R.id.widget_ask, MainActivity.askIntent(context))
      return views
    }
    val questions = listOf(R.string.widget_prompt_plan, R.string.widget_prompt_due).take(minOf(fits, 3) - 1)
    for ((i, view) in PROMPTS.withIndex()) {
      views.setViewVisibility(view, if (i <= questions.size) View.VISIBLE else View.GONE)
      if (i > questions.size) continue
      val question = questions.getOrNull(i)?.let { context.getString(it) }
      views.setTextViewText(view, question ?: context.getString(if (questions.isEmpty()) R.string.widget_ask else R.string.widget_prompt_other))
      views.opens(context, view, MainActivity.askIntent(context, question.orEmpty()))
    }
    return views
  }

  private companion object {
    val PROMPTS = intArrayOf(R.id.widget_prompt0, R.id.widget_prompt1, R.id.widget_prompt2)
  }
}
