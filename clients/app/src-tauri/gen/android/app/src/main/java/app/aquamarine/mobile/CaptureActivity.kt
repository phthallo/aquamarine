package app.aquamarine.mobile

import android.Manifest.permission.RECORD_AUDIO
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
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
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.PopupMenu
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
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
// so it opens without the web view or the Rust library. A job sends the text to
// the server (CaptureSend.kt), or the app puts it in the note when it is open.
class CaptureActivity : AppCompatActivity() {
  private val store by lazy { Captures.store(applicationContext) }
  private lateinit var box: CaptureBox
  private lateinit var speech: Speech
  // One object, by which the box knows this window.
  private val view: () -> Unit = ::draw
  private val timer = Handler(Looper.getMainLooper())
  // The capture whose row this window is sized for.
  private var shown: String? = null
  // What that row says. The connection as it was then decides it.
  private var savedLine = ""

  private val root by lazy { findViewById<View>(R.id.capture) }
  private val panel by lazy { findViewById<View>(R.id.capture_box) }
  private val field by lazy { findViewById<EditText>(R.id.capture_text) }
  private val files by lazy { findViewById<FilesView>(R.id.capture_files) }

  // The page knows whether the e-ink look is on. Until it has said so, the maker does.
  private val eink by lazy { store.target()?.eink ?: einkMaker() }

  private fun take(next: CaptureBox) {
    box = next
    val level = findViewById<LevelView>(R.id.capture_level)
    speech = Speech(box, recognisers(this, level::show), Host(), SystemClock::elapsedRealtime, if (eink) EINK_REDRAW else 0, ::draw)
  }
  private val access = registerForActivityResult(ActivityResultContracts.RequestPermission()) { speech.answered(it) }

  // The camera or a picker covers this window, which must not close then.
  private var picking = false
  private val photo by lazy { cameraFile(applicationContext) }
  private val camera = registerForActivityResult(TakePhoto()) { done ->
    picking = false
    if (done) box.share(taken(photo)) else photo.delete()
  }
  private val photos = registerForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(CaptureBox.FILES_MAX), ::add)
  private val picker = registerForActivityResult(ActivityResultContracts.GetMultipleContents(), ::add)
  private var menu: PopupMenu? = null

  private fun add(files: List<Uri>) {
    picking = false
    if (files.isNotEmpty()) box.share(picked(applicationContext, files))
  }

  // Not while a save runs or waits, whose end would close the box under the picker.
  private val attaches get() = box.takesText && !speech.finishing && !picking

  private fun attach(button: View) {
    if (!attaches || !box.hasRoom()) return
    menu?.dismiss()
    // A screen reader would read the menu into the microphone.
    speech.dismiss()
    menu = PopupMenu(this, button).apply {
      inflate(R.menu.capture_attach)
      setForceShowIcon(true)
      setOnMenuItemClickListener {
        choose(it.itemId)
        true
      }
      show()
    }
  }

  private fun choose(item: Int) {
    if (!attaches) return
    picking = true
    try {
      when (item) {
        R.id.capture_take_photo -> camera.launch(FileProvider.getUriForFile(this, "$packageName.fileprovider", photo))
        R.id.capture_choose_photo -> photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        else -> picker.launch("*/*")
      }
    } catch (_: ActivityNotFoundException) {
      picking = false
      box.noApp()
    }
  }

  private inner class Host : SpeechHost {
    private val answers by lazy { getSharedPreferences("speech", MODE_PRIVATE) }
    override val language: String get() = Locale.getDefault().toLanguageTag()
    override val quiet get() = if (getSystemService(AccessibilityManager::class.java)?.isTouchExplorationEnabled == true) TALK_TIME else 0

    override fun allowed() = ContextCompat.checkSelfPermission(this@CaptureActivity, RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    override fun askAccess() = access.launch(RECORD_AUDIO)
    override fun agreed(answer: String) = answers.getBoolean(answer, false)
    override fun agree(answer: String) = answers.edit { putBoolean(answer, true) }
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
    take(Captures.boxes(applicationContext).current())
    // Left when Android ended the app under the camera, and nothing asks for it any more.
    if (savedInstanceState == null) photo.delete()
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
      when (box.offer) {
        CaptureBox.Offer.CLEAR -> box.clear()
        CaptureBox.Offer.UNDO_CLEAR -> box.undoClear()
        else -> box.undoRemove()
      }
      speech.dismiss()
    }
    files.after = field
    files.onRemove = { box.remove(it) }
    files.read = { file -> file.stored?.let { stored -> box.target?.key?.let { store.bytes(it, stored) } } }
    findViewById<View>(R.id.capture_save).setOnClickListener {
      if (!picking) speech.finish {
        box.save()
        speech.dismiss()
        if (box.saving) timer.postDelayed(slowly, SLOW)
      }
    }
    findViewById<View>(R.id.capture_mic).setOnClickListener { speech.toggle() }
    findViewById<View>(R.id.capture_attach).setOnClickListener(::attach)
    findViewById<View>(R.id.capture_use).setOnClickListener { speech.agree() }
    findViewById<View>(R.id.capture_not_now).setOnClickListener { write() }
    findViewById<View>(R.id.capture_fix).setOnClickListener {
      when (speech.state) {
        Speech.State.REFUSED -> settings(packageName)
        Speech.State.BLOCKED -> settings(speech.serviceId)
        else -> speech.download()
      }
    }
    findViewById<View>(R.id.capture_undo).setOnClickListener {
      if (box.saved != null) box.undo()
      else if (box.canClear) box.clear()
      else box.undoClear()
    }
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
    start(intent, savedInstanceState == null, true)
  }

  // `fresh`: this start isn't a repeat of an intent that was already handled.
  // `open`: the box starts again, or shows what it still copies or saves.
  private fun start(intent: Intent, fresh: Boolean, open: Boolean) {
    val new = fresh && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0
    // Other apps start this window as ShareCapture, and must not start a recording.
    val own = intent.component?.className == CaptureActivity::class.java.name
    speakNext = new && own && intent.action == SPEAK
    typing = !speakNext || !speech.available
    window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or
      if (typing) WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE else WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN)
    if (open) box.open(view)
    if (open && box.saving) timer.postDelayed(slowly, SLOW)
    if (new) sharedFrom(applicationContext, intent)?.let(box::share)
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
  private val close = Runnable { if (!picking) finishAndRemoveTask() }
  private val shrink = Runnable { shrink() }

  // A widget was tapped while the box was open. Only the "Saved" row gives way to a new box.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    // The app can have opened another workspace since the person left the camera or a picker.
    val current = Captures.boxes(applicationContext).current()
    val moved = current !== box
    if (moved) {
      timer.removeCallbacksAndMessages(null)
      speech.release()
      box.close(view)
      take(current)
    }
    start(intent, true, moved || box.saved != null)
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
    menu?.dismiss()
    if (picking) return
    box.close(view)
    if (!isChangingConfigurations) finishAndRemoveTask()
  }

  override fun onDestroy() {
    timer.removeCallbacksAndMessages(null)
    speech.release()
    // Android can end a window that the camera or a picker covers.
    box.close(view)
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
    if (isFinishing || isDestroyed) return
    if (box.saved != shown) {
      shown = box.saved
      if (shown != null) saved() else expand()
    }
    val target = box.target
    val writing = target?.key != null && box.saved == null
    if (target?.encrypted == true) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)

    findViewById<View>(R.id.capture_write).isVisible = writing
    findViewById<View>(R.id.capture_row).isVisible = !writing
    fill()
    files.show(box.files)
    val fieldHeight = dp(if (box.files.isEmpty()) FIELD else FIELD_WITH_FILES)
    if (field.minimumHeight != fieldHeight) field.minimumHeight = fieldHeight
    root.keepScreenOn = speech.active
    if (!box.saving) {
      slow = false
      timer.removeCallbacks(slowly)
    }
    val opened = box.takesText && !field.isEnabled
    field.isEnabled = box.takesText
    if (opened) askForKeyboard()
    if (writing) {
      findViewById<View>(R.id.capture_save).isInvisible = !box.canSave
      place()
      return
    }
    val go = findViewById<Button>(R.id.capture_go)
    go.isVisible = box.saved == null
    val unknown = target == null || target.signedIn
    go.setText(if (unknown) R.string.capture_open else R.string.capture_sign_in)
    val undo = findViewById<Button>(R.id.capture_undo)
    val clears = box.saved == null && box.canClear
    undo.isVisible = clears || box.canUndo || box.offer == CaptureBox.Offer.UNDO_CLEAR
    undo.setText(if (clears) R.string.capture_clear else R.string.capture_undo)
    val said = if (box.saved != null) savedLine else getString(when {
      box.failed -> R.string.capture_failed
      !box.isEmpty -> if (unknown) R.string.capture_kept_once else R.string.capture_kept_signed_out
      unknown -> R.string.capture_open_once
      else -> R.string.capture_signed_out
    })
    val left = if (box.saved != null) null else notAdded()
    say(R.id.capture_said, listOfNotNull(said, left).joinToString("\n"))
    stack(resources.configuration.let { it.fontScale > STACKED_ABOVE || (box.saved == null && undo.isVisible && it.screenWidthDp < NARROW) })
  }

  private fun notAdded(): String? = when {
    box.cut -> getString(R.string.capture_cut, CaptureBox.TEXT_MAX)
    box.tooMany -> getString(R.string.capture_too_many, CaptureBox.FILES_MAX)
    box.notAdded > 0 -> resources.getQuantityString(R.plurals.capture_not_added, box.notAdded, box.notAdded)
    else -> null
  }

  // Puts the row's buttons below its text, which keeps clear of the close button.
  private fun stack(stacked: Boolean) {
    findViewById<LinearLayout>(R.id.capture_row).orientation = if (stacked) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
    findViewById<View>(R.id.capture_row_end).isVisible = !stacked
    findViewById<View>(R.id.capture_said).updateLayoutParams<LinearLayout.LayoutParams> {
      width = if (stacked) ViewGroup.LayoutParams.MATCH_PARENT else 0
      weight = if (stacked) 0f else 1f
      marginEnd = dp(if (stacked) CLOSE else 8)
    }
  }

  // Where the capture goes from here, unless it waits for the app.
  private fun sendingTo(): String {
    val target = box.target
    if (!box.sends || target?.key?.let(store::sends) != true) return getString(R.string.capture_saved)
    val online = Server.connected(this)
    if (target.reader.isNotEmpty() && box.read) return getString(if (online) R.string.capture_saved_reader else R.string.capture_saved_reader_offline, target.reader)
    return getString(if (online) R.string.capture_saved else R.string.capture_saved_offline)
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

  private fun status(): Int? = when {
    box.failed -> R.string.capture_failed
    slow -> R.string.capture_saving
    box.cut -> R.string.capture_cut
    box.tooMany -> R.string.capture_too_many
    box.notAdded > 0 && !speech.active -> R.plurals.capture_not_added
    box.noApp -> R.string.capture_no_app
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
    for (button in listOf(mic, findViewById<View>(R.id.capture_attach))) {
      button.isEnabled = box.takesText && !speech.finishing
      button.alpha = if (button.isEnabled) 1f else DISABLED
    }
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
    if (offered) act.setText(when (box.offer) {
      CaptureBox.Offer.CLEAR -> R.string.capture_clear
      CaptureBox.Offer.UNDO_CLEAR -> R.string.capture_undo_clear
      else -> R.string.capture_undo
    })
    val text = status()
    val told = text != null
    state.isVisible = told
    if (text != null) say(R.id.capture_status,
      if (text == R.plurals.capture_not_added) resources.getQuantityString(text, box.notAdded, box.notAdded)
      else getString(text, if (text == R.string.capture_cut) CaptureBox.TEXT_MAX else CaptureBox.FILES_MAX))
    // TalkBack kept quiet while the words came, so it reads them now.
    val read = if (text == R.string.capture_paused && speech.state == Speech.State.PAUSED) getString(R.string.capture_paused_with, box.text) else null
    if (status.contentDescription != read) status.contentDescription = read
    // A share made with no workspace open went to this one without a choice.
    val tells = box.target?.several == true || box.adopted != null
    name.isVisible = tells
    name.text = if (tells) box.target?.name.orEmpty() else ""

    val room = panel.layoutParams.width - dp(ROW_TAKEN)
    val named = if (tells) wide(name, name.text) else 0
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
    above.isVisible = (told && !fits) || (tells && name.parent == above)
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
    savedLine = sendingTo()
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

  // Lets the camera app write the photo. Android gives that right by itself
  // only to apps for older versions.
  private class TakePhoto : ActivityResultContracts.TakePicture() {
    override fun createIntent(context: Context, input: Uri) = super.createIntent(context, input).apply {
      clipData = ClipData.newRawUri("", input)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
    }
  }

  private companion object {
    // src/android.ts `EINK_READERS`.
    val EINK_MAKERS = listOf("ratta", "supernote")
    const val KEEP_AFTER = 500L
    const val EINK_REDRAW = 1000L
    const val TALK_TIME = 1500L
    // The level and its margin, in dp.
    const val LEVEL = 33 + 8
    // The least of a long workspace name that is worth showing, in dp.
    const val NAME_MIN = 80
    const val SLOW = 500L
    const val ROW_TIME = 5000
    const val PANEL_MAX = 600
    const val FIELD = 92
    const val FIELD_WITH_FILES = 64
    const val MARGIN = 8
    const val CLOSE = 52
    // Above this text size a narrow phone has no room for a message and its
    // button, or for two buttons, beside each other.
    const val STACKED_ABOVE = 1.5f
    const val NARROW = 360
    // The bottom row without its left part: paddings, the gap between the
    // status and the name, Attach's place, the microphone's and Save's.
    const val ROW_TAKEN = 12 + 4 + 14 + 48 + 48 + 8 + 48
    const val DISABLED = 0.38f
    const val ROW_FLAGS = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
  }
}
