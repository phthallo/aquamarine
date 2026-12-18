package app.aquamarine.mobile

import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import java.lang.ref.WeakReference
import org.json.JSONObject

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Edge to edge, Android no longer resizes the window for the keyboard
    // (adjustResize), and WebView 109 does not shrink the page for it
    // either: the keyboard covered the page and the page never knew.
    // Padding the content by the keyboard's inset alone shrinks the WebView
    // as adjustResize would, and the page still draws behind the bars.
    ViewCompat.setOnApplyWindowInsetsListener(findViewById(android.R.id.content)) { view, insets ->
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      if (view.paddingBottom != keyboard) view.setPadding(0, 0, 0, keyboard)
      insets
    }
    RecoveryCode.activity = WeakReference(this)
    WorkspaceFolder.register(this)
  }

  override fun onWebViewCreate(webView: WebView) {
    webView.addJavascriptInterface(Host(), "aquamarineAndroid")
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
