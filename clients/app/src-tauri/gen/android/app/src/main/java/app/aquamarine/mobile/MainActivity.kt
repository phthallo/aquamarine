package app.aquamarine.mobile

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.MotionEvent
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.lang.ref.WeakReference
import org.json.JSONObject

class MainActivity : TauriActivity() {
  companion object {
    // Opens the AI's box, with a question in it when there is one, unsent.
    private const val ACTION_ASK = "app.aquamarine.mobile.ASK"
    // Opens a row's "open" route, "calendar/<date>" or a notification's path: src/android_entry.ts.
    private const val ACTION_OPEN = "app.aquamarine.mobile.OPEN"
    // src/android.ts `SHARED_EVENT`: tells a running page to ask for the text.
    private const val SHARED_EVENT = "aquamarine-shared"
    // src/android_insets.ts: the system bars moved.
    private const val INSETS_EVENT = "aquamarine-insets"
    private const val SHARED_MAX = 20_000
    private const val ASK_MAX = 500
    private const val ROUTE_MAX = 100

    fun askIntent(context: Context, question: String = "") = entryIntent(context, ACTION_ASK, question)

    fun openIntent(context: Context, route: String) = entryIntent(context, ACTION_OPEN, route)

    // The text is the intent's data, not an extra: pending intents that
    // differ only in extras are one, so every row would open the same thing.
    private fun entryIntent(context: Context, action: String, text: String) =
      Intent(context, MainActivity::class.java).setAction(action).setData(Uri.fromParts("aquamarine", text, null))
  }

  // Text shared from another app, held until the page asks for it (a cold
  // start shares before the page has loaded). Never put into script source.
  @Volatile private var shared: String? = null
  // What a widget asked to open, held the same way, as JSON.
  @Volatile private var entry: String? = null
  // What the system's bars and a display cutout cover of the page's edges, in CSS pixels, as JSON.
  @Volatile private var pageInsets = "{}"

  // Any app can start this activity with any intent: the text is capped
  // here, and src/android_entry.ts checks the route.
  private fun take(intent: Intent?) {
    when (intent?.action) {
      ACTION_ASK -> entry = JSONObject().put("ask", dataOf(intent).take(ASK_MAX)).toString()
      ACTION_OPEN -> entry = JSONObject().put("open", dataOf(intent).take(ROUTE_MAX)).toString()
      Intent.ACTION_SEND -> {
        if (intent.type?.startsWith("text/") != true) return
        val text = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()
        // A browser sends a page's title as the subject and its address as the text.
        val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim().orEmpty()
        val joined = if (subject.isNotEmpty() && !text.contains(subject)) "$subject\n$text".trim() else text
        if (joined.isNotEmpty()) shared = joined.take(SHARED_MAX)
      }
    }
  }

  private fun dataOf(intent: Intent) = intent.data?.schemeSpecificPart?.trim().orEmpty()

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    if (SignInTab.ended(intent)) return signInTab.closed()
    take(intent)
    web?.get()?.let { view -> view.post { view.evaluateJavascript("window.dispatchEvent(new Event('$SHARED_EVENT'))", null) } }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // An activity that is restored, or opened from Recents, carries the
    // intent it was first opened with, whose text was already taken.
    val fromRecents = intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
    if (savedInstanceState == null && !fromRecents) take(intent)
    // Edge to edge, Android no longer resizes the window for the keyboard
    // (adjustResize), and WebView 109 does not shrink the page for it
    // either: the keyboard covered the page and the page never knew.
    // Padding the content by the keyboard's inset alone shrinks the WebView
    // as adjustResize would, and the page still draws behind the bars.
    // The WebView gets what is left of the insets above that padding, or a
    // newer one, which reads them itself, would make room for both again.
    ViewCompat.setOnApplyWindowInsetsListener(findViewById(android.R.id.content)) { view, insets ->
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      if (view.paddingBottom != keyboard) view.setPadding(0, 0, 0, keyboard)
      insets.inset(0, 0, 0, keyboard).also(::keepPageInsets)
    }
    RecoveryCode.activity = WeakReference(this)
    WorkspaceFolder.register(this)
    Captures.run({ runCatching { Shortcuts.publish(applicationContext) } }) {}
  }

  private fun keepPageInsets(insets: WindowInsetsCompat) {
    val density = resources.displayMetrics.density.toDouble()
    val sides = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
    val json = JSONObject().put("top", sides.top / density).put("right", sides.right / density)
      .put("bottom", sides.bottom / density).put("left", sides.left / density).toString()
    if (json == pageInsets) return
    pageInsets = json
    web?.get()?.evaluateJavascript("window.dispatchEvent(new Event('$INSETS_EVENT'))", null)
  }

  override fun onWebViewCreate(webView: WebView) {
    web = WeakReference(webView)
    webView.addJavascriptInterface(Host(), "aquamarineAndroid")
    // The Needs you widget's sign-in: src/android_needs.ts. The interface
    // above is in every frame of any origin; this is in the app's page alone.
    if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
      WebViewCompat.addWebMessageListener(webView, "aquamarineNeeds", setOf("http://tauri.localhost")) { _, message, _, isMainFrame, _ ->
        if (isMainFrame) NeedsStore.signIn(applicationContext, message.data.orEmpty())
      }
      WebViewCompat.addWebMessageListener(webView, "aquamarinePush", setOf("http://tauri.localhost")) { _, message, _, isMainFrame, reply ->
        if (isMainFrame) DevicePush.take(this, message.data.orEmpty(), reply)
      }
      WebViewCompat.addWebMessageListener(webView, "aquamarineCapture", setOf("http://tauri.localhost")) { _, message, _, isMainFrame, reply ->
        if (isMainFrame) Captures.take(applicationContext, message.data.orEmpty(), reply)
      }
      if (SignInTab.offered(this)) {
        WebViewCompat.addWebMessageListener(webView, "aquamarineSignIn", setOf("http://tauri.localhost")) { _, message, _, isMainFrame, reply ->
          if (isMainFrame) signInTab.open(message.data.orEmpty(), reply)
        }
      }
    }
  }

  private val signInTab = SignInTab(this)
  private var web: WeakReference<WebView>? = null
  // The last stylus event as Android delivered it, before the WebView, for the Pen check view.
  @Volatile private var lastPen: JSONObject? = null
  // The last press on its own: by the time the page asks, a moving pen's latest event is ahead of the page's.
  @Volatile private var lastDown: JSONObject? = null

  private fun notePen(ev: MotionEvent) {
    if (ev.getToolType(0) != MotionEvent.TOOL_TYPE_STYLUS && ev.getToolType(0) != MotionEvent.TOOL_TYPE_ERASER) return
    val seen = JSONObject().put("action", MotionEvent.actionToString(ev.actionMasked))
      .put("x", ev.x.toDouble()).put("y", ev.y.toDouble())
      .put("rawX", ev.rawX.toDouble()).put("rawY", ev.rawY.toDouble())
    lastPen = seen
    if (ev.actionMasked == MotionEvent.ACTION_DOWN) lastDown = seen
  }

  override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
    notePen(ev)
    return super.dispatchTouchEvent(ev)
  }

  override fun dispatchGenericMotionEvent(ev: MotionEvent): Boolean {
    notePen(ev)
    return super.dispatchGenericMotionEvent(ev)
  }

  override fun onResume() {
    super.onResume()
    Captures.look(applicationContext)
  }

  override fun onPause() {
    FirmwareInk.pause(this)
    super.onPause()
  }

  // A dialog or the file picker takes focus without pausing the activity.
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) FirmwareInk.resume(this) else FirmwareInk.pause(this)
  }

  // What src/android.ts asks of the activity.
  inner class Host {
    // The shared text, once; null when none waits.
    @JavascriptInterface
    fun takeShared(): String? {
      val text = shared
      shared = null
      return text
    }

    // What a widget asked to open, once; null when nothing waits.
    @JavascriptInterface
    fun takeEntry(): String? {
      val json = entry
      entry = null
      return json
    }

    // src/android_insets.ts.
    @JavascriptInterface
    fun insets(): String = pageInsets

    // src/android_widget.ts: the days the home-screen widgets show.
    @JavascriptInterface
    fun setWidgetDays(json: String) {
      WidgetDays.save(this@MainActivity, json)
    }

    @JavascriptInterface
    fun clearWidgetDays() {
      WidgetDays.save(this@MainActivity, null)
    }

    // Whether a Needs you widget wants the sign-in.
    @JavascriptInterface
    fun needsPlaced(): Boolean = NeedsStore.placed(this@MainActivity)

    // Android 15 ignores status bar colours: the page draws behind the
    // bars, and only the icons' shade can follow the app's theme.
    @JavascriptInterface
    fun setDarkBars(dark: Boolean) {
      runOnUiThread {
        WindowCompat.getInsetsController(window, window.decorView).apply {
          isAppearanceLightStatusBars = !dark
          isAppearanceLightNavigationBars = !dark
        }
      }
    }

    // Back on the start page with nothing open: to the home screen, as
    // Android 12 and later do for a launcher activity.
    @JavascriptInterface
    fun leave() {
      runOnUiThread { moveTaskToBack(true) }
    }

    // The Supernote's own live pen ink (FirmwareInk.kt), for the canvas.
    @JavascriptInterface
    fun firmwareInk(): Boolean = FirmwareInk.exists()

    // `width` is the line's width in device pixels; `shade` 0 to 3 is black to light grey.
    @JavascriptInterface
    fun setFirmwareInk(on: Boolean, width: Double, shade: Int) {
      FirmwareInk.set(this@MainActivity, on, width.toFloat(), shade)
    }

    @JavascriptInterface
    fun clearFirmwareInk() {
      FirmwareInk.clear()
    }

    // Comma-separated left, top, right, bottom of the writing area, then of
    // each control over it, in device pixels from the WebView's corner.
    @JavascriptInterface
    fun setFirmwareInkAreas(areas: String) {
      val at = IntArray(2)
      web?.get()?.getLocationOnScreen(at)
      val flat = areas.split(',').mapNotNull { it.trim().toIntOrNull() }.mapIndexed { i, v -> v + at[i % 2] }
      FirmwareInk.setAreas(FirmwareInk.areasFor(flat.toIntArray()))
    }

    // For the Pen check view: the last stylus event in screen pixels, where
    // the WebView sits, the insets around it, and how the firmware calls went.
    @JavascriptInterface
    fun penDiagnostics(): String {
      val info = JSONObject()
      try {
        info.put("density", resources.displayMetrics.density.toDouble())
        info.put("pen", lastPen ?: JSONObject.NULL)
        info.put("down", lastDown ?: JSONObject.NULL)
        web?.get()?.let { v ->
          val at = IntArray(2)
          v.getLocationOnScreen(at)
          info.put("webView", JSONObject().put("x", at[0]).put("y", at[1]).put("width", v.width).put("height", v.height))
          ViewCompat.getRootWindowInsets(v)?.let { insets ->
            val sides = { type: Int -> insets.getInsets(type).let { "${it.left}, ${it.top}, ${it.right}, ${it.bottom}" } }
            info.put("ime", sides(WindowInsetsCompat.Type.ime()) + if (insets.isVisible(WindowInsetsCompat.Type.ime())) " shown" else " hidden")
            info.put("systemBars", sides(WindowInsetsCompat.Type.systemBars()))
            info.put("displayCutout", sides(WindowInsetsCompat.Type.displayCutout()))
          }
        }
        findViewById<View>(android.R.id.content)?.let {
          info.put("contentPadding", "${it.paddingLeft}, ${it.paddingTop}, ${it.paddingRight}, ${it.paddingBottom}")
        }
        info.put("firmware", FirmwareInk.status())
      } catch (e: Throwable) {
        info.put("error", e.toString())
      }
      return info.toString()
    }

    // For the device probe in Settings > About > Diagnostics. "eink" is the
    // hidden service of Rockchip e-ink firmware that KOReader calls; it is
    // only looked up here, never called.
    @JavascriptInterface
    fun deviceInfo(): String {
      val info = JSONObject()
      try {
        info.put("manufacturer", Build.MANUFACTURER)
        info.put("brand", Build.BRAND)
        info.put("model", Build.MODEL)
        info.put("device", Build.DEVICE)
        info.put("hardware", Build.HARDWARE)
        info.put("sdk", Build.VERSION.SDK_INT)
        val webView = WebViewCompat.getCurrentWebViewPackage(this@MainActivity)
        info.put("webViewPackage", webView?.packageName ?: JSONObject.NULL)
        info.put("webViewVersion", webView?.versionName ?: JSONObject.NULL)
        val eink = getSystemService("eink")
        info.put("einkService", eink?.javaClass?.name ?: JSONObject.NULL)
        info.put("einkFullFrame", eink != null && eink.javaClass.methods.any { it.name == "sendOneFullFrame" })
      } catch (e: Throwable) {
        info.put("error", e.toString())
      }
      return info.toString()
    }
  }
}
