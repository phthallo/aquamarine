package app.aquamarine.mobile

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import androidx.core.content.ContextCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat

// The Quick Settings tiles that open the capture box.
abstract class CaptureTile : TileService() {
  abstract fun box(): Intent
  open fun available() = true

  // Android draws an active tile as switched on.
  override fun onStartListening() {
    val tile = qsTile ?: return
    tile.state = if (available()) Tile.STATE_INACTIVE else Tile.STATE_UNAVAILABLE
    tile.updateTile()
  }

  // The box doesn't open over the lock screen.
  override fun onClick() = if (isLocked) unlockAndRun(::open) else open()

  @SuppressLint("StartActivityAndCollapseDeprecated")
  private fun open() {
    val intent = box().addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      startActivityAndCollapse(PendingIntent.getActivity(this, 0, intent, PENDING))
    } else {
      @Suppress("DEPRECATION")
      startActivityAndCollapse(intent)
    }
  }
}

class WriteTile : CaptureTile() {
  override fun box() = writeIntent(this)
}

class SpeakTile : CaptureTile() {
  override fun box() = speakIntent(this)
  override fun available() = recognisers(this).isNotEmpty()
}

// The shortcuts on the app's icon. They aren't in a shortcuts.xml, because
// Android starts those with FLAG_ACTIVITY_CLEAR_TASK: Ask would close the
// running app and load it again.
object Shortcuts {
  private const val ICON = 108
  private const val PICTURE = 44

  fun publish(context: Context) {
    val shortcuts = mutableListOf(shortcut(context, "write", R.string.widget_add_note,R.drawable.widget_pencil, writeIntent(context).setAction(Intent.ACTION_VIEW)))
    if (recognisers(context).isNotEmpty()) shortcuts += shortcut(context, "speak", R.string.widget_speak, R.drawable.widget_mic, speakIntent(context))
    shortcuts += shortcut(context, "ask", R.string.widget_ask, R.drawable.widget_speech, MainActivity.askIntent(context))
    ShortcutManagerCompat.setDynamicShortcuts(context, shortcuts)
  }

  private fun shortcut(context: Context, id: String, label: Int, picture: Int, intent: Intent) =
    ShortcutInfoCompat.Builder(context, id).setShortLabel(context.getString(label)).setIcon(icon(context, picture)).setIntent(intent).build()

  // The launcher cuts its own shape out of the ground.
  private fun icon(context: Context, picture: Int): IconCompat {
    val density = context.resources.displayMetrics.density
    val side = (ICON * density).toInt()
    val from = ((ICON - PICTURE) / 2 * density).toInt()
    val bitmap = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.drawColor(ContextCompat.getColor(context, R.color.widget_tint))
    ContextCompat.getDrawable(context, picture)?.apply { setBounds(from, from, side - from, side - from) }?.draw(canvas)
    return IconCompat.createWithAdaptiveBitmap(bitmap)
  }
}
