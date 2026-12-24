package app.aquamarine.mobile

import org.json.JSONException
import org.json.JSONObject

// One notification, from a push or from the page's own sync. `path` is one of
// the app's, checked, or null when a tap only opens the app.
class Notice(val id: String, val title: String, val body: String, val path: String?) {
  // The workspace it is for; a digest names none.
  val account get() = path?.substring(1, 1 + UUID_LENGTH)
  val channel get() = if (path == null || path.contains("/settings/") || path.endsWith("/activity")) REVIEWS else REMINDERS

  companion object {
    const val REMINDERS = "reminders"
    const val REVIEWS = "reviews"
    private const val UUID_LENGTH = 36
    private const val TITLE_MAX = 200
    private const val BODY_MAX = 1000
    private const val UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
    private val ID = Regex(UUID)
    // The same shapes as src/android_entry.ts `NOTICE`.
    private val PATH = Regex("/$UUID/(?:today|activity|tasks/$UUID|settings/ai\\?workflow=$UUID(?:&run=$UUID)?)")

    // The server's {id, title, body, path}. Null when it can't be shown. A
    // push service or another app may have written it.
    fun parse(json: String): Notice? {
      val sent = try {
        JSONObject(json)
      } catch (_: JSONException) {
        return null
      }
      val id = sent.text("id").takeIf { ID.matches(it) } ?: return null
      val title = plain(sent.text("title"), TITLE_MAX).replace('\n', ' ').ifEmpty { return null }
      return Notice(id, title, plain(sent.text("body"), BODY_MAX), sent.text("path").takeIf { PATH.matches(it) })
    }

    private fun JSONObject.text(key: String) = opt(key) as? String ?: ""

    private fun plain(text: String, max: Int) = text.filter { it == '\n' || !it.isISOControl() }.trim().take(max)
  }
}
