package app.aquamarine.mobile

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.browser.auth.AuthTabIntent
import androidx.browser.customtabs.CustomTabsClient
import androidx.webkit.JavaScriptReplyProxy

// Google and GitHub sign-in in a browser tab over the app: screens/gate.tsx.
// The tab closes itself at SIGNED_IN. A browser without Auth Tab shows a
// Custom Tab instead, and opens SIGNED_IN as an intent for MainActivity,
// which closes the tab because MainActivity is singleTask.
class SignInTab(activity: MainActivity) {
  companion object {
    private const val SCHEME = "aquamarine"
    // sign_in.rs `APP_ADDRESS`. Any app can send it, so it only makes the page ask the server.
    private const val SIGNED_IN = "$SCHEME://signed-in"

    // Whether the default browser can show one.
    fun offered(context: Context) = CustomTabsClient.getPackageName(context, null) != null

    fun ended(intent: Intent) = intent.action == Intent.ACTION_VIEW && intent.dataString == SIGNED_IN
  }

  private var shown = false
  private val tab = AuthTabIntent.registerActivityResultLauncher(activity) {
    shown = false
    closed()
  }
  private var page: JavaScriptReplyProxy? = null

  fun open(url: String, reply: JavaScriptReplyProxy) {
    val address = Uri.parse(url)
    if (shown || (address.scheme != "https" && address.scheme != "http")) return
    page = reply
    shown = true
    try {
      AuthTabIntent.Builder().build().launch(tab, address, SCHEME)
    } catch (_: ActivityNotFoundException) {
      // The browser was removed since `offered`.
      shown = false
      closed()
    }
  }

  fun closed() {
    page?.postMessage("closed")
    page = null
  }
}
