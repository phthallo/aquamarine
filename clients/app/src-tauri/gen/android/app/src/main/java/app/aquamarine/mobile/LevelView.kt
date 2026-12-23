package app.aquamarine.mobile

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.provider.Settings
import android.util.AttributeSet
import android.view.View

// Six bars that follow the loudness while the capture box listens. They stay
// still if the person turned animations off.
class LevelView(context: Context, attributes: AttributeSet) : View(context, attributes) {
  private val unit = resources.displayMetrics.density
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(R.color.capture_live) }
  private val moves = Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) != 0f
  private var scale = 1f

  // In decibels: about -2 for silence and 10 for speech.
  fun show(loudness: Float) {
    if (!moves) return
    scale = 0.4f + 0.6f * ((loudness + 2) / 12).coerceIn(0f, 1f)
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    for ((i, full) in BARS.withIndex()) {
      val left = i * 6 * unit
      val half = maxOf(3f, full * scale) * unit / 2
      canvas.drawRoundRect(left, height / 2f - half, left + 3 * unit, height / 2f + half, 1.5f * unit, 1.5f * unit, paint)
    }
  }

  private companion object {
    val BARS = intArrayOf(7, 13, 18, 10, 15, 6)
  }
}
