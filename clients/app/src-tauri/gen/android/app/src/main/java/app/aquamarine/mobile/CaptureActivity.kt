package app.aquamarine.mobile

import android.content.Intent
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputFilter
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isInvisible
import androidx.core.view.isVisible
import androidx.core.widget.doAfterTextChanged

// The write box over the home screen. It only stores text (CaptureStore.kt),
// so it opens without the web view or the Rust library, and the app puts the
// text in the note the next time it is open.
class CaptureActivity : AppCompatActivity() {
  private val store by lazy { Captures.store(applicationContext) }
  private val box by lazy { CaptureBox(store, System::currentTimeMillis, Captures, ::draw) }
  private val timer = Handler(Looper.getMainLooper())
  // The capture whose row this window is sized for.
  private var shown: String? = null

  private val root by lazy { findViewById<View>(R.id.capture) }
  private val panel by lazy { findViewById<View>(R.id.capture_box) }
  private val field by lazy { findViewById<EditText>(R.id.capture_text) }

  override fun onCreate(savedInstanceState: Bundle?) {
    // The page knows whether the e-ink look is on. Until it has said so, the maker does.
    if (store.target()?.eink ?: einkMaker()) setTheme(R.style.Theme_capture_Eink)
    super.onCreate(savedInstanceState)
    WindowCompat.setDecorFitsSystemWindows(window, false)
    setContentView(R.layout.capture)

    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
      val edges = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
      view.setPadding(edges.left, edges.top, edges.right, edges.bottom)
      panel.layoutParams = panel.layoutParams.apply { width = panelWidth(edges.left + edges.right) }
      place()
      insets
    }
    root.setOnTouchListener { view, event ->
      if (event.action == MotionEvent.ACTION_UP) view.performClick()
      true
    }
    root.setOnClickListener { finishAndRemoveTask() }
    findViewById<View>(R.id.capture_close).setOnClickListener { finishAndRemoveTask() }
    findViewById<View>(R.id.capture_act).setOnClickListener { if (box.offer == CaptureBox.Offer.CLEAR) box.clear() else box.undoClear() }
    findViewById<View>(R.id.capture_save).setOnClickListener {
      box.save()
      if (box.saving) timer.postDelayed(slowly, SLOW)
    }
    findViewById<View>(R.id.capture_undo).setOnClickListener { box.undo() }
    findViewById<View>(R.id.capture_go).setOnClickListener {
      startActivity(appIntent(this))
      finishAndRemoveTask()
    }
    field.filters = arrayOf(InputFilter.LengthFilter(TEXT_MAX))
    field.doAfterTextChanged {
      box.type(it.toString())
      timer.removeCallbacks(keep)
      timer.postDelayed(keep, KEEP_AFTER)
    }
    Captures.onTaken = box::taken
    box.open()
  }

  private val keep = Runnable { box.keep() }
  // The save has taken long enough to say so.
  private var slow = false
  private val slowly = Runnable {
    slow = box.saving
    draw()
  }
  private val close = Runnable { finishAndRemoveTask() }
  private val shrink = Runnable { shrink() }

  // A widget was tapped while the box was open. Only the "Saved" row gives way to a new box.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    if (box.saved != null) box.open()
  }

  override fun onPause() {
    timer.removeCallbacks(keep)
    box.keep()
    super.onPause()
  }

  // Home, another app or the screen going off closes the box.
  override fun onStop() {
    super.onStop()
    if (!isChangingConfigurations) finishAndRemoveTask()
  }

  override fun onDestroy() {
    timer.removeCallbacksAndMessages(null)
    if (Captures.onTaken == box::taken) Captures.onTaken = null
    super.onDestroy()
  }

  // A window that asks for the keyboard before it has focus is ignored.
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) askForKeyboard()
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    if (!box.takesTaps) return true
    if (event.action == MotionEvent.ACTION_OUTSIDE) {
      finishAndRemoveTask()
      return true
    }
    return super.dispatchTouchEvent(event)
  }

  private fun askForKeyboard() {
    if (!field.isShown) return
    field.requestFocus()
    WindowCompat.getInsetsController(window, field).show(WindowInsetsCompat.Type.ime())
  }

  private fun draw() {
    if (box.saved != shown) {
      WriteWidget.redraw(applicationContext)
      if (isFinishing || isDestroyed) return
      shown = box.saved
      if (shown != null) saved() else expand()
    }
    if (isFinishing || isDestroyed) return
    val target = box.target
    val writing = target?.key != null && box.saved == null
    if (target?.encrypted == true) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)

    findViewById<View>(R.id.capture_write).isVisible = writing
    findViewById<View>(R.id.capture_row).isVisible = !writing
    if (field.text.toString() != box.text) {
      field.setText(box.text)
      field.setSelection(field.length())
    }
    if (!box.saving) {
      slow = false
      timer.removeCallbacks(slowly)
    }
    val opened = box.takesText && !field.isEnabled
    field.isEnabled = box.takesText
    if (opened) askForKeyboard()
    if (writing) {
      findViewById<View>(R.id.capture_save).isInvisible = box.text.isBlank()
      place()
      return
    }
    val go = findViewById<Button>(R.id.capture_go)
    go.isVisible = box.saved == null
    val unknown = target == null || target.signedIn
    go.setText(if (unknown) R.string.capture_open else R.string.capture_sign_in)
    findViewById<View>(R.id.capture_undo).isVisible = box.canUndo
    say(R.id.capture_said, when {
      box.saved != null -> R.string.capture_saved
      unknown -> R.string.capture_open_once
      else -> R.string.capture_signed_out
    })
  }

  // Setting the same text again would make TalkBack read it again.
  private fun say(view: Int, text: Int) = findViewById<TextView>(view).let { if (it.text != getString(text)) it.setText(text) }

  // The row at the bottom holds Clear or its undo, or else the status and the
  // workspace's name if both fit. What the row has no room for goes above it.
  private fun place() {
    val above = findViewById<ViewGroup>(R.id.capture_above)
    val left = findViewById<ViewGroup>(R.id.capture_left)
    val act = findViewById<Button>(R.id.capture_act)
    val status = findViewById<TextView>(R.id.capture_status)
    val name = findViewById<TextView>(R.id.capture_name)

    val offered = box.offer != CaptureBox.Offer.NONE
    act.isVisible = offered
    if (offered) act.setText(if (box.offer == CaptureBox.Offer.CLEAR) R.string.capture_clear else R.string.capture_undo_clear)
    val told = box.failed || slow
    status.isVisible = told
    if (told) say(R.id.capture_status, if (box.failed) R.string.capture_failed else R.string.capture_saving)
    val several = box.target?.several == true
    name.isVisible = several
    name.text = if (several) box.target?.name.orEmpty() else ""

    val room = panel.layoutParams.width - dp(ROW_TAKEN)
    val fits = !told || !several || status.paint.measureText(status.text.toString()) + name.paint.measureText(name.text.toString()) <= room
    move(status, if (offered || !fits) above else left, 0)
    move(name, if (offered) above else left, -1)
    above.isVisible = (told && status.parent == above) || (several && name.parent == above)
  }

  private fun move(view: View, to: ViewGroup, at: Int) {
    if (view.parent == to) return
    (view.parent as ViewGroup).removeView(view)
    to.addView(view, at)
  }

  // The full window stays for a moment and takes every touch (CaptureBox.takesTaps).
  private fun saved() {
    timer.removeCallbacks(keep)
    WindowCompat.getInsetsController(window, field).hide(WindowInsetsCompat.Type.ime())
    window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
    ground(R.attr.captureSavedGround, true)
    timer.postDelayed(shrink, CaptureBox.SETTLE)
  }

  // Then the window is only as large as the row, and the home screen can be used.
  private fun shrink() {
    val manager = getSystemService(AccessibilityManager::class.java)
    window.addFlags(ROW_FLAGS)
    // TalkBack can't reach a window that takes no focus.
    if (manager?.isTouchExplorationEnabled == true) {
      findViewById<View>(R.id.capture_said).performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
    } else {
      window.addFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)
    }
    window.setGravity(Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL)
    window.setLayout(panel.width + dp(2 * MARGIN), ViewGroup.LayoutParams.WRAP_CONTENT)
    val time = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && manager != null) {
      manager.getRecommendedTimeoutMillis(ROW_TIME, AccessibilityManager.FLAG_CONTENT_TEXT or AccessibilityManager.FLAG_CONTENT_CONTROLS)
    } else ROW_TIME
    timer.postDelayed(close, time.toLong())
  }

  private fun expand() {
    timer.removeCallbacks(shrink)
    timer.removeCallbacks(close)
    window.clearFlags(ROW_FLAGS or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)
    window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    if (box.target?.eink != true) window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
    ground(R.attr.captureGround, false)
    root.post { askForKeyboard() }
  }

  private fun ground(attribute: Int, raised: Boolean) {
    val padding = Rect(panel.paddingLeft, panel.paddingTop, panel.paddingRight, panel.paddingBottom)
    val values = theme.obtainStyledAttributes(intArrayOf(attribute))
    panel.background = values.getDrawable(0)
    values.recycle()
    panel.setPadding(padding.left, padding.top, padding.right, padding.bottom)
    val lift = theme.obtainStyledAttributes(intArrayOf(R.attr.captureSavedElevation))
    panel.elevation = if (raised) lift.getDimension(0, 0f) else 0f
    lift.recycle()
  }

  private fun panelWidth(edges: Int) =
    minOf(resources.displayMetrics.widthPixels - edges - dp(2 * MARGIN), dp(PANEL_MAX))

  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

  private fun einkMaker() = listOf(Build.MANUFACTURER, Build.BRAND).any { maker -> EINK_MAKERS.any { maker.contains(it, ignoreCase = true) } }

  private companion object {
    // src/android.ts `EINK_READERS`.
    val EINK_MAKERS = listOf("ratta", "supernote")
    const val TEXT_MAX = 20_000
    const val KEEP_AFTER = 500L
    const val SLOW = 500L
    const val ROW_TIME = 5000
    const val PANEL_MAX = 600
    const val MARGIN = 8
    // The bottom row without its left part: paddings, the gap between the
    // status and the name, the microphone's place and Save's.
    const val ROW_TAKEN = 12 + 14 + 14 + 48 + 8 + 48
    const val ROW_FLAGS = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
  }
}
