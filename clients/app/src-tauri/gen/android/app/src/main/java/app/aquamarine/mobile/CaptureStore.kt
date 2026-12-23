package app.aquamarine.mobile

import androidx.core.util.AtomicFile
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID
import javax.crypto.AEADBadTagException
import kotlin.io.encoding.Base64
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

// A photo or file shared into the box. `key` opens its sealed copy, and the
// page never gets it.
class SharedFile(val id: String, val name: String, val type: String, val size: Long, private val key: ByteArray) {
  constructor(json: JSONObject) : this(
    json.getString("id"), json.optString("name"), json.optString("type"), json.optLong("size"), Base64.decode(json.getString("key"))
  )

  fun json(): JSONObject = shown().put("key", Base64.encode(key))
  fun shown(): JSONObject = JSONObject().put("id", id).put("name", name).put("type", type).put("size", size)
  fun read(copy: File, number: Int) = SealedFile.read(key, copy, number)

  override fun equals(other: Any?) = other is SharedFile && other.id == id
  override fun hashCode() = id.hashCode()
}

enum class FileState { COPYING, READY, TOO_LARGE, NO_ROOM, PHONE_FULL, FAILED }

// A photo or file of a draft. Only a READY one has a sealed copy.
data class DraftFile(val name: String, val type: String, val state: FileState, val copy: SharedFile? = null) {
  constructor(copy: SharedFile) : this(copy.name, copy.type, FileState.READY, copy)

  fun json(): JSONObject = copy?.json() ?: JSONObject().put("name", name).put("type", type).put("state", state.name)

  companion object {
    fun of(json: JSONObject): DraftFile {
      if (json.has("key")) return DraftFile(SharedFile(json))
      // The process ended before the copy did.
      val state = FileState.entries.find { it.name == json.optString("state") && it != FileState.COPYING } ?: FileState.FAILED
      return DraftFile(json.optString("name"), json.optString("type"), state)
    }
  }
}

// `adopted` names the share with no workspace open that is part of it, if any
// (CaptureStore.adopt).
data class Draft(val text: String = "", val files: List<DraftFile> = emptyList(), val adopted: Long? = null) {
  val isEmpty get() = text.isBlank() && files.isEmpty()

  fun with(more: Draft) = copy(
    text = if (text.isBlank()) more.text else if (more.text.isBlank()) text else "$text\n\n${more.text}",
    files = files + more.files
  )
}

// Text from the capture box, until the page has it in a note. Each capture is
// a sealed file of its own, so one that is damaged doesn't block the others:
//   note_<server>_<account>_<user>_<id>    waits for the page
//   given_<server>_<account>_<user>_<id>   the page has it but has not said that it is in the note
//   draft_, cleared_<server>_<account>_<user>
//   file_<server>_<account>_<user>_<id>    a photo or file that one of these lists (SealedFile.kt)
// `NOBODY` stands for the three while no workspace is open.
class CaptureStore(
  private val dir: File,
  private val seal: (ByteArray) -> ByteArray,
  // Throws AEADBadTagException for a file that can never be opened. After any
  // other exception the file is kept and tried again.
  private val open: (ByteArray) -> ByteArray,
  private val now: () -> Long
) {
  // The workspaces the person left while this process ran. A box may still
  // hold text for one, and nothing is stored for it any more.
  private val left = mutableSetOf<String>()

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
  fun draft(key: String): Draft = try {
    if (key == NOBODY) expire()
    stored(File(dir, "draft_$key")) ?: Draft()
  } catch (_: AEADBadTagException) {
    Draft()
  } catch (_: JSONException) {
    Draft()
  }

  @Synchronized
  fun keepDraft(key: String, draft: Draft) {
    val file = File(dir, "draft_$key")
    if (draft.isEmpty) file.delete() else if (key !in left) write(file, json(draft))
  }

  // Whether something was shared while no workspace was open.
  fun unclaimed() = File(dir, "draft_$NOBODY").exists()

  // Puts that into the draft of `key`, which may then be more than a box takes.
  // The process can end after any step: the draft names the share it already
  // has, so the next call only does the steps that are left.
  @Synchronized
  fun adopt(key: String) {
    if (!unclaimed() || key in left) return
    val own = draft(key)
    val shared = File(dir, "draft_$NOBODY")
    val id = shared.lastModified()
    val found = draft(NOBODY)
    if (!found.isEmpty && own.adopted != id) keepDraft(key, own.with(found).copy(adopted = id))
    for (file in found.files) file.copy?.let { copy(NOBODY, it.id).renameTo(copy(key, it.id)) }
    shared.delete()
  }

  @Synchronized
  fun clear(key: String, draft: Draft) {
    write(File(dir, "cleared_$key"), json(draft))
    File(dir, "draft_$key").delete()
  }

  // What was cleared, for a day. It becomes the draft again with `restore`.
  @Synchronized
  fun cleared(key: String): Draft? {
    expire()
    return stored(File(dir, "cleared_$key"))
  }

  @Synchronized
  fun restore(key: String) {
    keepDraft(key, cleared(key) ?: return)
    File(dir, "cleared_$key").delete()
  }

  // `next` becomes the draft. It is null when `draft` was written without the
  // stored draft, which then stays. The page gets only the files that were copied.
  @Synchronized
  fun save(key: String, id: String, draft: Draft, next: Draft?) {
    if (key in left) throw IOException()
    write(File(dir, "note_${key}_$id"), json(Draft(draft.text, draft.files.filter { it.copy != null })).put("written_at", now()))
    if (next == null) return
    try {
      keepDraft(key, next)
    } catch (_: Exception) {
      // The text is saved, so it must not come back as the draft too.
      File(dir, "draft_$key").delete()
    }
    File(dir, "cleared_$key").delete()
  }

  // Makes a saved capture the draft again. False once the page has it.
  @Synchronized
  fun undo(key: String, id: String, draft: Draft): Boolean {
    val file = File(dir, "note_${key}_$id")
    if (!file.exists()) return false
    keepDraft(key, draft)
    return file.delete()
  }

  // Copies a shared file. `room` is what the files of one box may still hold.
  // Not synchronized: the other app can take minutes to give the bytes.
  fun addFile(key: String, name: String, type: String, from: Source, room: Long): DraftFile {
    val id = UUID.randomUUID().toString()
    val fileKey = SealedFile.newKey()
    val copy = copy(key, id)
    var size: Long? = null
    try {
      dir.mkdirs()
      size = SealedFile.write(fileKey, from, copy, minOf(CaptureBox.FILE_MAX, room))
    } catch (_: IOException) {
      return DraftFile(name, type, if (from.failed) FileState.FAILED else FileState.PHONE_FULL)
    } finally {
      if (size == null) copy.delete()
    }
    if (size == null) return DraftFile(name, type, if (room < CaptureBox.FILE_MAX) FileState.NO_ROOM else FileState.TOO_LARGE)
    copy.setLastModified(now())
    return DraftFile(SharedFile(id, name, type, size, fileKey))
  }

  fun removeFile(key: String, file: SharedFile) {
    copy(key, file.id).delete()
  }

  fun bytes(key: String, file: SharedFile): ByteArray {
    val out = ByteArrayOutputStream(file.size.toInt())
    var number = 0
    do {
      val block = file.read(copy(key, file.id), number++)
      out.write(block.bytes)
    } while (!block.last)
    return out.toByteArray()
  }

  private fun copy(key: String, id: String) = File(dir, "file_${key}_$id")

  // One message of src/android_capture.ts `Message`, and the reply to it.
  @Synchronized
  fun answer(message: JSONObject): JSONObject? {
    val server = message.optString("server")
    when (message.optString("do")) {
      "target" -> {
        dir.mkdirs()
        replace(File(dir, TARGET), message.toString().toByteArray())
        target()?.key?.let(left::remove)
        expire()
      }
      "take" -> CaptureTarget.keyOf(server, message.optString("account"), message.optString("user"))?.let { return take(it) }
      "file" -> CaptureTarget.keyOf(server, message.optString("account"), message.optString("user"))?.let {
        return piece(it, message.optString("id"), message.optString("file"), message.optInt("at", -1))
      }
      "taken" -> message.optString("id").let { id -> files().filter { it.isNote && it.id == id }.forEach(::done) }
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
      if (entry.has("files")) entry.put("files", JSONArray(listed(entry).map { it.shown() }))
      entries += entry.put("id", kept.id).put("again", kept.given)
    }
    return JSONObject().put("entries", JSONArray(entries.sortedBy { it.optLong("written_at") })).put("lost", lost)
  }

  // The capture whose files the page is reading, by its file's name, so that
  // the Keystore isn't asked again for each block.
  private var reading: Pair<String, List<SharedFile>>? = null

  // One block of a capture's file. `gone`: it can never be read.
  private fun piece(key: String, id: String, file: String, at: Int): JSONObject {
    val note = File(dir, "given_${key}_$id")
    val gone = JSONObject().put("gone", true)
    val shared = reading?.takeIf { it.first == note.name }?.second
      ?: (if (note.exists()) listed(read(note)) else return gone).also { reading = note.name to it }
    val block = try {
      shared.find { it.id == file }?.read(copy(key, file), at) ?: return gone
    } catch (_: AEADBadTagException) {
      return gone
    } catch (_: FileNotFoundException) {
      return gone
    }
    return JSONObject().put("data", Base64.encode(block.bytes)).put("last", block.last)
  }

  private fun done(kept: Kept) {
    val shared = try {
      listed(read(kept.file))
    } catch (_: Exception) {
      // `prune` deletes them later.
      emptyList()
    }
    reading = null
    if (kept.file.delete()) shared.forEach { removeFile(kept.key, it) }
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
        left += key
        replace(open.file, JSONObject().put("eink", target.eink).put("signed_in", true).toString().toByteArray())
      }
    }
    for (kept in files().filter { it.server == on && gone(it) }) {
      left += kept.key
      if (kept.file.delete() && kept.isNote) counts.put(kept.account, counts.optInt(kept.account) + 1)
    }
    return counts
  }

  // What was cleared, or shared with no workspace open, is kept for a day.
  private fun expire() {
    for (kept in files()) if ((kept.kind == "cleared" || (kept.kind == "draft" && kept.key == NOBODY)) && old(kept)) kept.file.delete()
    prune()
  }

  private fun old(kept: Kept) = now() - kept.file.lastModified() >= DAY

  // Deletes the copies that nothing lists: a cleared draft's, or those of a
  // box that ended before it kept them.
  private fun prune() {
    val (copies, records) = files().partition { it.kind == "file" }
    val unsure = copies.filter(::old).ifEmpty { return }
    val used = mutableSetOf<String?>()
    for (kept in records) {
      try {
        listed(read(kept.file)).mapTo(used) { it.id }
      } catch (_: AEADBadTagException) {
        continue
      } catch (_: JSONException) {
        continue
      } catch (_: Exception) {
        return
      }
    }
    for (kept in unsure) if (kept.id !in used) kept.file.delete()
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

  private fun listed(record: JSONObject) = drafted(record).mapNotNull { it.copy }

  private fun drafted(record: JSONObject): List<DraftFile> {
    val files = record.optJSONArray("files") ?: return emptyList()
    return (0 until files.length()).map { DraftFile.of(files.getJSONObject(it)) }
  }

  private fun json(draft: Draft): JSONObject {
    val json = JSONObject().put("text", draft.text).putOpt("adopted", draft.adopted)
    return if (draft.files.isEmpty()) json else json.put("files", JSONArray(draft.files.map { it.json() }))
  }

  private fun stored(file: File): Draft? =
    if (file.exists()) read(file).let { Draft(it.optString("text"), drafted(it), if (it.has("adopted")) it.getLong("adopted") else null) }.takeIf { !it.isEmpty } else null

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

  companion object {
    const val NOBODY = "0_0_0"
    private const val TARGET = "target"
    private const val DAY = 24 * 60 * 60 * 1000L
  }
}
