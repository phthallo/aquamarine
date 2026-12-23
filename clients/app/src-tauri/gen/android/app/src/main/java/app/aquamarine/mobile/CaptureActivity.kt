package app.aquamarine.mobile

import android.Manifest.permission.RECORD_AUDIO
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.text.InputFilter
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import android.widget.EditText
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isInvisible
import androidx.core.view.isVisible
import androidx.core.view.updateLayoutParams
import androidx.core.widget.doAfterTextChanged
import com.google.android.material.color.MaterialColors
import java.util.Locale
import kotlin.math.ceil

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

  // The page knows whether the e-ink look is on. Until it has said so, the maker does.
  private val eink by lazy { store.target()?.eink ?: einkMaker() }

  private val speech by lazy {
    val level = findViewById<LevelView>(R.id.capture_level)
    Speech(box, recognisers(this, level::show), Host(), SystemClock::elapsedRealtime, if (eink) EINK_REDRAW else 0, ::draw)
  }
  private val access = registerForActivityResult(ActivityResultContracts.RequestPermission()) { speech.answered(it) }

  private inner class Host : SpeechHost {
    private val services by lazy { getSharedPreferences("speech", MODE_PRIVATE) }
    override val language: String get() = Locale.getDefault().toLanguageTag()
    override val quiet get() = if (getSystemService(AccessibilityManager::class.java)?.isTouchExplorationEnabled == true) TALK_TIME else 0

    override fun allowed() = ContextCompat.checkSelfPermission(this@CaptureActivity, RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    override fun askAccess() = access.launch(RECORD_AUDIO)
    override fun agreed(service: String) = services.getBoolean(service, false)
    override fun agree(service: String) = services.edit { putBoolean(service, true) }
    override fun after(time: Long, task: () -> Unit) {
      timer.postDelayed(task, time)
    }
  }

  // The keyboard is wanted. It isn't when a widget opened the box to listen.
  private var typing = true
  // Listening starts at the next onResume, once for each tap on a widget.
  private var speakNext = false
  private val listen = Runnable { speech.begin() }

  override fun onCreate(savedInstanceState: Bundle?) {
    if (eink) setTheme(R.style.Theme_capture_Eink)
    super.onCreate(savedInstanceState)
    WindowCompat.setDecorFitsSystemWindows(window, false)
    setContentView(R.layout.capture)
    if (resources.configuration.fontScale > STACKED_ABOVE) {
      for (row in listOf(R.id.capture_help, R.id.capture_answers)) findViewById<LinearLayout>(row).orientation = LinearLayout.VERTICAL
      findViewById<View>(R.id.capture_problem).updateLayoutParams { width = ViewGroup.LayoutParams.MATCH_PARENT }
    }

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
    findViewById<View>(R.id.capture_act).setOnClickListener {
      if (box.offer == CaptureBox.Offer.CLEAR) box.clear() else box.undoClear()
      speech.dismiss()
    }
    findViewById<View>(R.id.capture_save).setOnClickListener {
      speech.finish {
        box.save()
        speech.dismiss()
        if (box.saving) timer.postDelayed(slowly, SLOW)
      }
    }
    findViewById<View>(R.id.capture_mic).setOnClickListener { speech.toggle() }
    findViewById<View>(R.id.capture_use).setOnClickListener { speech.agree() }
    findViewById<View>(R.id.capture_not_now).setOnClickListener { write() }
    findViewById<View>(R.id.capture_fix).setOnClickListener {
      when (speech.state) {
        Speech.State.REFUSED -> settings(packageName)
        Speech.State.BLOCKED -> settings(speech.serviceId)
        else -> speech.download()
      }
    }
    findViewById<View>(R.id.capture_undo).setOnClickListener { box.undo() }
    findViewById<View>(R.id.capture_go).setOnClickListener {
      startActivity(appIntent(this))
      finishAndRemoveTask()
    }
    field.filters = arrayOf(InputFilter.LengthFilter(CaptureBox.TEXT_MAX))
    field.doAfterTextChanged {
      if (it.toString() != box.text) {
        speech.type(it.toString())
      }
      timer.removeCallbacks(keep)
      timer.postDelayed(keep, KEEP_AFTER)
    }
    // A click also comes from TalkBack, and a tap also when it only moves the focus.
    field.setOnClickListener { write() }
    val taps = GestureDetector(this, object : GestureDetector.SimpleOnGestureListener() {
      override fun onSingleTapUp(event: MotionEvent): Boolean {
        write()
        return false
      }
    })
    field.setOnTouchListener { _, event ->
      taps.onTouchEvent(event)
      false
    }
    // Read aloud, the words would go back into the microphone.
    field.accessibilityDelegate = object : View.AccessibilityDelegate() {
      override fun sendAccessibilityEventUnchecked(host: View, event: AccessibilityEvent) {
        if (!speech.active) super.sendAccessibilityEventUnchecked(host, event)
      }
    }
    start(intent, savedInstanceState == null)
    Captures.onTaken = box::taken
    box.open()
  }

  // `fresh`: this start isn't a repeat of an intent that was already handled.
  private fun start(intent: Intent, fresh: Boolean) {
    speakNext = fresh && intent.action == SPEAK && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0
    typing = !speakNext || !speech.available
    window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or
      if (typing) WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE else WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN)
  }

  // The person wants to type: listening pauses, and the keyboard opens.
  private fun write() {
    typing = true
    timer.removeCallbacks(listen)
    speech.dismiss()
    askForKeyboard()
  }

  // In a task of its own, or it would close with this one (onStop).
  private fun settings(app: String) =
    startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", app, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))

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
    start(intent, true)
    if (box.saved != null) box.open()
  }

  override fun onResume() {
    super.onResume()
    if (!speakNext) return
    speakNext = false
    timer.post(listen)
  }

  override fun onPause() {
    timer.removeCallbacks(keep)
    timer.removeCallbacks(listen)
    speech.leave()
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
    speech.release()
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
    if (!typing || !field.isShown) return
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
    fill()
    root.keepScreenOn = speech.active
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

  // Changes only what differs, so the cursor stays in its place while words arrive.
  private fun fill() {
    val old = field.text.toString()
    if (old != box.text) {
      val change = TextChange(old, box.text)
      field.text.replace(change.from, change.to, change.with)
      if (!typing) field.setSelection(field.length())
    }
    field.text.removeSpan(unsure)
    val heard = box.heard ?: return
    if (heard.from < heard.to && heard.to <= field.length()) field.text.setSpan(unsure, heard.from, heard.to, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
  }

  // Marks the words the recogniser may still change.
  private val unsure by lazy { ForegroundColorSpan(MaterialColors.getColor(field, R.attr.captureHint)) }

  // Setting the same text again would make TalkBack read it again.
  private fun say(view: Int, text: Int) = say(view, getString(text))
  private fun say(view: Int, text: String) = findViewById<TextView>(view).let { if (it.text.toString() != text) it.text = text }

  private fun status() = when {
    box.failed -> R.string.capture_failed
    slow -> R.string.capture_saving
    else -> when (speech.state) {
      Speech.State.STARTING -> R.string.capture_starting
      Speech.State.LISTENING -> R.string.capture_listening
      Speech.State.STOPPING -> if (speech.again) R.string.capture_starting else R.string.capture_paused
      Speech.State.PAUSED -> R.string.capture_paused
      Speech.State.NO_SERVICE -> R.string.capture_no_service
      Speech.State.SILENT -> R.string.capture_silent
      Speech.State.BUSY -> R.string.capture_busy
      Speech.State.STOPPED -> R.string.capture_stopped
      Speech.State.OFFLINE -> R.string.capture_offline
      else -> null
    }
  }

  // The microphone, the question before the first recording, and the messages
  // that come with a button.
  private fun voice() {
    val state = speech.state
    // What a screen reader says now would go into the microphone.
    val region = if (speech.active) View.ACCESSIBILITY_LIVE_REGION_NONE else View.ACCESSIBILITY_LIVE_REGION_POLITE
    for (view in listOf(R.id.capture_status, R.id.capture_problem)) findViewById<View>(view).accessibilityLiveRegion = region
    val asks = state == Speech.State.CONSENT
    findViewById<View>(R.id.capture_consent).isVisible = asks
    findViewById<View>(R.id.capture_bottom).isVisible = !asks
    if (asks) say(R.id.capture_question, getString(R.string.capture_consent, speech.service))

    val missing = speech.missing
    // The message, and what its button says if it has one.
    val problem = when {
      state == Speech.State.REFUSED -> getString(R.string.capture_refused) to R.string.capture_settings
      // The phone's own recogniser doesn't say which app it is.
      state == Speech.State.BLOCKED && speech.serviceId.isEmpty() -> getString(R.string.capture_blocked) to null
      state == Speech.State.BLOCKED -> getString(R.string.capture_blocked_service, speech.service) to R.string.capture_settings
      missing != null -> getString(R.string.capture_not_downloaded, Locale.forLanguageTag(missing.replace('_', '-')).displayName) to R.string.capture_download
      state == Speech.State.DOWNLOADING || speech.requested -> getString(R.string.capture_downloading) to null
      else -> null
    }
    findViewById<View>(R.id.capture_help).isVisible = problem != null
    findViewById<View>(R.id.capture_fix).isVisible = problem?.second != null
    problem?.let { (message, button) ->
      say(R.id.capture_problem, message)
      if (button != null) findViewById<Button>(R.id.capture_fix).setText(button)
    }

    val pauses = state == Speech.State.STARTING || state == Speech.State.LISTENING || speech.again
    val mic = findViewById<ImageButton>(R.id.capture_mic)
    mic.isInvisible = !speech.available
    mic.setImageResource(if (pauses) R.drawable.capture_pause else R.drawable.widget_mic)
    mic.contentDescription = getString(if (pauses) R.string.capture_pause else R.string.capture_speak)
    findViewById<View>(R.id.capture_level).isVisible = state == Speech.State.LISTENING && !eink
    findViewById<View>(R.id.capture_still).isVisible = state == Speech.State.LISTENING && eink
  }

  // The row at the bottom holds the status, Clear or its undo, and the
  // workspace's name. What it has no room for goes above it.
  private fun place() {
    val above = findViewById<ViewGroup>(R.id.capture_above)
    val left = findViewById<ViewGroup>(R.id.capture_left)
    val act = findViewById<Button>(R.id.capture_act)
    val state = findViewById<View>(R.id.capture_state)
    val status = findViewById<TextView>(R.id.capture_status)
    val name = findViewById<TextView>(R.id.capture_name)
    voice()

    val offered = box.offer != CaptureBox.Offer.NONE
    act.isVisible = offered
    if (offered) act.setText(if (box.offer == CaptureBox.Offer.CLEAR) R.string.capture_clear else R.string.capture_undo_clear)
    val text = status()
    val told = text != null
    state.isVisible = told
    if (text != null) say(R.id.capture_status, text)
    // TalkBack kept quiet while the words came, so it reads them now.
    val read = if (text == R.string.capture_paused && speech.state == Speech.State.PAUSED) getString(R.string.capture_paused_with, box.text) else null
    if (status.contentDescription != read) status.contentDescription = read
    val several = box.target?.several == true
    name.isVisible = several
    name.text = if (several) box.target?.name.orEmpty() else ""

    val room = panel.layoutParams.width - dp(ROW_TAKEN)
    val named = if (several) wide(name, name.text) else 0
    val short = minOf(named, dp(NAME_MIN))
    // The status keeps its place from the first word to Pause, so the text above it doesn't move.
    val beside = when (text) {
      null -> 0
      R.string.capture_starting, R.string.capture_listening, R.string.capture_paused ->
        maxOf(dp(LEVEL) + wide(status, getString(R.string.capture_listening)) + named, wide(status, getString(R.string.capture_paused)) + cleared(act, R.string.capture_clear) + short)
      else -> wide(status, status.text) + if (offered) cleared(act, act.text) + short else named
    }
    val fits = beside <= room
    val taken = (if (told && fits) wide(status, status.text) else 0) + if (offered) cleared(act, act.text) else 0
    move(state, if (fits) left else above, 0)
    move(name, if (taken + short <= room) left else above, -1)
    above.isVisible = (told && !fits) || (several && name.parent == above)
  }

  private fun wide(view: TextView, text: CharSequence) = ceil(view.paint.measureText(text.toString())).toInt()
  // Clear or its undo, with its margin and paddings.
  private fun cleared(act: TextView, label: Int) = cleared(act, getString(label))
  private fun cleared(act: TextView, label: CharSequence) = wide(act, label) + dp(10)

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
    const val KEEP_AFTER = 500L
    const val EINK_REDRAW = 1000L
    const val TALK_TIME = 1500L
    // The level and its margin, in dp.
    const val LEVEL = 33 + 8
    // The least of a long workspace name that is worth showing, in dp.
    const val NAME_MIN = 56
    const val SLOW = 500L
    const val ROW_TIME = 5000
    const val PANEL_MAX = 600
    const val MARGIN = 8
    // Above this text size a narrow phone has no room for a message and its
    // button, or for two buttons, beside each other.
    const val STACKED_ABOVE = 1.5f
    // The bottom row without its left part: paddings, the gap between the
    // status and the name, the microphone's place and Save's.
    const val ROW_TAKEN = 12 + 14 + 14 + 48 + 8 + 48
    const val ROW_FLAGS = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
  }
}
