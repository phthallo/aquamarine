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

// The width in dp that isn't the label's in widget_action, widget_prompts_bar
// and widget_prompts.
private const val ACTION = 20 + 22 + 14 + 12
private const val BAR = 20 + 4 + 56
private const val LIST = 24 + 16 + 22 + 12 + 8
// The least width in dp for two buttons beside each other.
private const val HALVES = 96f

const val SPEAK = "app.aquamarine.mobile.SPEAK"

fun writeIntent(context: Context) = Intent(context, CaptureActivity::class.java)

fun speakIntent(context: Context): Intent = writeIntent(context).setAction(SPEAK)

// The widgets that only open a box. They are drawn when placed or resized.
abstract class ButtonWidget : AppWidgetProvider() {
  abstract fun views(context: Context, size: SizeF): RemoteViews

  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    for (id in ids) manager.draw(context, id) { views(context, it) }
  }

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) =
    onUpdate(context, manager, intArrayOf(id))

  protected fun one(context: Context, size: SizeF, icon: Int, label: Int, intent: Intent, note: String? = null): RemoteViews {
    val lines = lines(context, size, label, ACTION)
    val views = RemoteViews(context.packageName, if (lines != null) R.layout.widget_action else R.layout.widget_action_icon)
    views.setImageViewResource(R.id.widget_icon, icon)
    if (lines != null) {
      views.setTextViewText(R.id.widget_text, context.getString(label))
      views.fit(context, size, lines, note)
    }
    views.setContentDescription(R.id.widget_root, listOfNotNull(context.getString(label), note).joinToString(", "))
    views.opens(context, R.id.widget_root, intent)
    return views
  }

  // The label's lines, one or two, beside `taken` dp. Null if it doesn't fit,
  // and the button is then its icon alone.
  protected fun lines(context: Context, size: SizeF, label: Int, taken: Int) =
    linesOf(context, context.getString(label), 16f, size.width - taken)?.takeIf { it <= 2 && it * lineHeight(context, 16f) <= size.height }

  // Shows the note below the label if there is room for it.
  protected fun RemoteViews.fit(context: Context, size: SizeF, lines: Int, note: String?) {
    setInt(R.id.widget_text, "setMaxLines", lines)
    show(R.id.widget_note, note.takeIf { size.height >= lines * lineHeight(context, 16f) + lineHeight(context, 14f) })
  }
}

// Says how many captures wait, so Captures redraws it too. Has a microphone
// at its end if the phone can turn speech into text.
class WriteWidget : ButtonWidget() {
  override fun views(context: Context, size: SizeF): RemoteViews {
    val waiting = Captures.store(context).waiting()
    val note = if (waiting > 0) context.getString(R.string.widget_waiting, waiting) else null
    if (size.width < HALVES || recognisers(context).isEmpty()) {
      return one(context, size, R.drawable.widget_pencil, R.string.widget_add_note, writeIntent(context), note)
    }
    val lines = lines(context, size, R.string.widget_add_note, BAR)
    val views = RemoteViews(context.packageName, if (lines != null) R.layout.widget_prompts_bar else R.layout.widget_prompts_icons)
    if (lines != null) views.fit(context, size, lines, note)
    views.setContentDescription(R.id.widget_write, listOfNotNull(context.getString(R.string.widget_add_note), note).joinToString(", "))
    views.opens(context, R.id.widget_write, writeIntent(context))
    views.setImageViewResource(R.id.widget_ask, R.drawable.widget_mic)
    views.setContentDescription(R.id.widget_ask, context.getString(R.string.widget_speak))
    views.opens(context, R.id.widget_ask, speakIntent(context))
    return views
  }

  companion object {
    fun redraw(context: Context) {
      val manager = AppWidgetManager.getInstance(context) ?: return
      WriteWidget().onUpdate(context, manager, manager.getAppWidgetIds(ComponentName(context, WriteWidget::class.java)))
    }
  }
}

class VoiceWidget : ButtonWidget() {
  override fun views(context: Context, size: SizeF) =
    one(context, size, R.drawable.widget_mic, R.string.widget_speak, speakIntent(context))
}

class AskWidget : ButtonWidget() {
  override fun views(context: Context, size: SizeF) =
    one(context, size, R.drawable.widget_speech, R.string.widget_ask, MainActivity.askIntent(context))
}

// Today's note and the AI, with prepared questions where they fit.
class PromptsWidget : ButtonWidget() {
  override fun views(context: Context, size: SizeF): RemoteViews {
    val fits = ((size.height - 88) / 48).toInt()
    fun inList(label: Int, sp: Float) = linesOf(context, context.getString(label), sp, size.width - LIST) == 1
    val listed = fits > 0 && inList(R.string.widget_add_note, 16f)
    val lines = lines(context, size, R.string.widget_add_note, BAR)
    val views = RemoteViews(context.packageName, when {
      listed -> R.layout.widget_prompts
      lines != null -> R.layout.widget_prompts_bar
      else -> R.layout.widget_prompts_icons
    })
    views.opens(context, R.id.widget_write, writeIntent(context))
    if (!listed) {
      if (lines != null) views.fit(context, size, lines, null)
      views.opens(context, R.id.widget_ask, MainActivity.askIntent(context))
      return views
    }
    val questions = listOf(R.string.widget_prompt_plan, R.string.widget_prompt_due).filter { inList(it, 15f) }.take(minOf(fits, 3) - 1)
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
