package app.aquamarine.mobile

import androidx.core.util.AtomicFile
import java.io.File
import java.security.MessageDigest
import javax.crypto.AEADBadTagException
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

// The workspace and person that text from the capture box goes to, as the page
// last told it (src/android_capture.ts). None of it is the person's writing.
class CaptureTarget(json: JSONObject) {
  val name: String = json.optString("name")
  val several = json.optBoolean("several")
  val encrypted = json.optBoolean("encrypted")
  val eink = json.optBoolean("eink")

  // Signed in with no workspace open.
  val signedIn = json.optBoolean("signed_in")

  // What this target's files are named by. Null while no workspace is open.
  val key: String? = keyOf(json.optString("server"), json.optString("account"), json.optString("user"))

  companion object {
    private val ID = Regex("[A-Za-z0-9-]{1,64}")

    fun server(address: String) =
      MessageDigest.getInstance("SHA-256").digest(address.toByteArray()).take(8).joinToString("") { "%02x".format(it) }

    fun keyOf(server: String, account: String, user: String) =
      if (server.isNotEmpty() && ID.matches(account) && ID.matches(user)) "${server(server)}_${account}_$user" else null
  }
}

// Text from the capture box, until the page has it in a note. Each capture is
// a sealed file of its own, so one that is damaged doesn't block the others:
//   note_<server>_<account>_<user>_<id>    waits for the page
//   given_<server>_<account>_<user>_<id>   the page has it but has not said that it is in the note
//   draft_, cleared_<server>_<account>_<user>
class CaptureStore(
  private val dir: File,
  private val seal: (ByteArray) -> ByteArray,
  // Throws AEADBadTagException for a file that can never be opened. After any
  // other exception the file is kept and tried again.
  private val open: (ByteArray) -> ByteArray,
  private val now: () -> Long
) {
  // Null until the page has told who is signed in.
  fun target(): CaptureTarget? = try {
    CaptureTarget(JSONObject(String(AtomicFile(File(dir, TARGET)).readFully())))
  } catch (_: Exception) {
    null
  }

  // How many captures for the open workspace are not in its notes yet.
  fun waiting(): Int {
    val key = target()?.key ?: return 0
    return files().count { it.isNote && it.key == key }
  }

  // Empty for a draft that can never be opened. Throws when it may open later.
  @Synchronized
  fun draft(key: String): String = try {
    text(File(dir, "draft_$key")).orEmpty()
  } catch (_: AEADBadTagException) {
    ""
  } catch (_: JSONException) {
    ""
  }

  @Synchronized
  fun keepDraft(key: String, text: String) {
    val file = File(dir, "draft_$key")
    if (text.isBlank()) file.delete() else write(file, JSONObject().put("text", text))
  }

  @Synchronized
  fun clear(key: String, text: String) {
    write(File(dir, "cleared_$key"), JSONObject().put("text", text))
    File(dir, "draft_$key").delete()
  }

  // The cleared text, for a day. It becomes the draft again with `restore`.
  @Synchronized
  fun cleared(key: String): String? {
    expire()
    return text(File(dir, "cleared_$key"))
  }

  @Synchronized
  fun restore(key: String): String? {
    val text = cleared(key) ?: return null
    keepDraft(key, text)
    File(dir, "cleared_$key").delete()
    return text
  }

  // `keepDraft`: `text` was written without the stored draft, which stays.
  @Synchronized
  fun save(key: String, id: String, text: String, keepDraft: Boolean) {
    write(File(dir, "note_${key}_$id"), JSONObject().put("text", text).put("written_at", now()))
    if (keepDraft) return
    File(dir, "draft_$key").delete()
    File(dir, "cleared_$key").delete()
  }

  // Makes a saved capture the draft again. False once the page has it.
  @Synchronized
  fun undo(key: String, id: String, text: String): Boolean {
    val file = File(dir, "note_${key}_$id")
    if (!file.exists()) return false
    keepDraft(key, text)
    return file.delete()
  }

  // One message of src/android_capture.ts `Message`, and the reply to it.
  @Synchronized
  fun answer(message: JSONObject): JSONObject? {
    val server = message.optString("server")
    when (message.optString("do")) {
      "target" -> {
        dir.mkdirs()
        replace(File(dir, TARGET), message.toString().toByteArray())
        expire()
      }
      "take" -> CaptureTarget.keyOf(server, message.optString("account"), message.optString("user"))?.let { return take(it) }
      "taken" -> message.optString("id").let { id -> files().filter { it.isNote && it.id == id }.forEach { it.file.delete() } }
      "drop" -> {
        val held = message.optJSONArray("accounts") ?: return null
        val accounts = (0 until held.length()).map { held.optString(it) }
        return drop(server) { it.user == message.optString("user") && it.account !in accounts }
      }
      "forget" -> drop(server) { it.account == message.optString("account") }
    }
    return null
  }

  private fun take(key: String): JSONObject {
    val entries = mutableListOf<JSONObject>()
    var lost = 0
    for (kept in files().filter { it.isNote && it.key == key }) {
      val entry = try {
        read(kept.file)
      } catch (_: AEADBadTagException) {
        null
      } catch (_: JSONException) {
        null
      } catch (_: Exception) {
        continue
      }
      if (entry == null) {
        if (kept.file.delete()) lost++
        continue
      }
      if (!kept.given && !kept.file.renameTo(File(dir, "given_${key}_${kept.id}"))) continue
      entries += entry.put("id", kept.id).put("again", kept.given)
    }
    return JSONObject().put("entries", JSONArray(entries.sortedBy { it.optLong("written_at") })).put("lost", lost)
  }

  // Deletes what `gone` picks on one server, and says how many captures went
  // for each workspace. The box then no longer writes for one that is gone.
  private fun drop(server: String, gone: (Kept) -> Boolean): JSONObject {
    val counts = JSONObject()
    val on = CaptureTarget.server(server)
    val target = target()
    target?.key?.let { key ->
      val open = Kept(File(dir, TARGET), listOf(TARGET) + key.split('_'))
      if (open.server == on && gone(open)) {
        replace(open.file, JSONObject().put("eink", target.eink).put("signed_in", true).toString().toByteArray())
      }
    }
    for (kept in files().filter { it.server == on && gone(it) }) {
      if (kept.file.delete() && kept.isNote) counts.put(kept.account, counts.optInt(kept.account) + 1)
    }
    return counts
  }

  private fun expire() {
    for (kept in files()) if (kept.kind == "cleared" && now() - kept.file.lastModified() >= DAY) kept.file.delete()
  }

  private class Kept(val file: File, parts: List<String>) {
    val kind = parts[0]
    val server = parts[1]
    val account = parts[2]
    val user = parts[3]
    val id = parts.getOrNull(4)
    val key = "${server}_${account}_$user"
    val given = kind == "given"
    val isNote = given || kind == "note"
  }

  // AtomicFile's unfinished writes have a dot in their names.
  private fun files(): List<Kept> = dir.listFiles().orEmpty().filter { '.' !in it.name }.mapNotNull { file ->
    file.name.split('_').takeIf { it.size in 4..5 }?.let { Kept(file, it) }
  }

  private fun read(file: File) = JSONObject(String(open(AtomicFile(file).readFully())))

  private fun text(file: File): String? = if (file.exists()) read(file).optString("text").ifEmpty { null } else null

  private fun write(file: File, content: JSONObject) {
    dir.mkdirs()
    replace(file, seal(content.toString().toByteArray()))
    file.setLastModified(now())
  }

  private fun replace(file: File, bytes: ByteArray) {
    val atomic = AtomicFile(file)
    val out = atomic.startWrite()
    try {
      out.write(bytes)
      atomic.finishWrite(out)
    } catch (e: Exception) {
      atomic.failWrite(out)
      throw e
    }
  }

  private companion object {
    const val TARGET = "target"
    const val DAY = 24 * 60 * 60 * 1000L
  }
}
