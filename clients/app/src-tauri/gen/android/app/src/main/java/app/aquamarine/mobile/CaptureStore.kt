package app.aquamarine.mobile

import androidx.core.util.AtomicFile
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.security.MessageDigest
import java.security.UnrecoverableKeyException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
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
  // The AI provider that reads what is sent from here. Empty when none does,
  // or when the page has never said.
  val reader: String = json.optString("reader")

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
// (CaptureStore.adopt). `shared`: some of the text came from another app, so
// the server starts no workflow that it asks for.
data class Draft(val text: String = "", val files: List<DraftFile> = emptyList(), val adopted: Long? = null, val shared: Boolean = false) {
  val isEmpty get() = text.isBlank() && files.isEmpty()

  fun with(more: Draft) = copy(
    text = if (text.isBlank()) more.text else if (more.text.isBlank()) text else "$text\n\n${more.text}",
    files = files + more.files,
    shared = shared || more.shared
  )
}

// A capture to send, marked as sent already. Without `id` it is the question
// that comes before an encrypted workspace's captures, and holds no text.
class Unsent(val id: String?, val key: String, val session: Session, val body: JSONObject) {
  val path = if (id == null) "/journal/check" else "/journal"
}

// One pass over the captures that can be sent.
class SendRound {
  // The ids already sent in it, and the workspaces that take no more now.
  val tried = mutableSetOf<String>()
  val full = mutableSetOf<String>()
  // The consent that the server answered yes to, by encrypted workspace.
  val agreed = mutableMapOf<String, String>()
  // Something is left that a later round can send.
  var again = false
}

// Text from the capture box, until the page has it in a note or has seen what
// the server made of it. Each capture is a sealed file of its own, so one that
// is damaged doesn't block the others:
//   note_<server>_<account>_<user>_<id>    waits for the page, or to be sent
//   given_<server>_<account>_<user>_<id>   the page has it but has not said that it is in the note; never sent
//   sent_<server>_<account>_<user>_<id>    the server may have it, so only the server can say who writes it
//   done_<server>_<account>_<user>_<id>    the server wrote it, and the page has not seen that
//   read_<server>_<account>_<user>_<id>    the server's AI reads it, and the page writes it; never sent again
//   draft_, cleared_<server>_<account>_<user>
//   file_<server>_<account>_<user>_<id>    a photo or file that one of these lists (SealedFile.kt)
//   token_<server>_<account>_<user>        sends captures, and does nothing else
//   reads_<server>_<account>_<user>        the AI provider's host that the person agreed to for this encrypted workspace
// `NOBODY` stands for the three while no workspace is open.
class CaptureStore(
  private val dir: File,
  private val seal: (ByteArray) -> ByteArray,
  // Throws AEADBadTagException or KeyLost for a file that can never be opened.
  // After any other exception the file is kept and tried again. An
  // UnrecoverableKeyException may never pass, so the person may delete the file.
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
    return files().count { it.waits && it.key == key }
  }

  // Whether the page has something to take for the open workspace.
  fun holds(): Boolean {
    val key = target()?.key ?: return false
    return files().any { it.isNote && it.key == key }
  }

  // Whether captures for `key`, or for any workspace, can be sent from here.
  fun sends(key: String? = null) = files().any { it.kind == "token" && (key == null || it.key == key) }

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
  // The capture is not sent before `release`, while Undo can take it back.
  @Synchronized
  fun save(key: String, id: String, draft: Draft, next: Draft?) {
    if (key in left) throw IOException()
    write(File(dir, "note_${key}_$id"), json(Draft(draft.text, draft.files.filter { it.copy != null }, shared = draft.shared)).put("written_at", now()))
    held += id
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
    held -= id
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

  // Not in a file: once the app has ended, no Undo is left either.
  private val held: MutableSet<String> = ConcurrentHashMap.newKeySet()

  fun release(id: String) {
    held -= id
  }

  fun holding() = held.isNotEmpty()

  // The capture that `next` marked as sent last, while its request can still
  // turn out to have never left and the page has not been given it.
  private var fresh: String? = null

  // The oldest capture that `round` can still send, of any workspace. It is
  // marked as sent before the request leaves, so that the page asks the server
  // before it writes it too. For an encrypted workspace the server is first
  // asked, without the text, whether its provider is the one agreed to.
  @Synchronized
  fun next(round: SendRound): Unsent? {
    val files = files()
    val tokens = files.filter { it.kind == "token" }.associateBy { it.key }
    val consents = files.filter { it.kind == "reads" }.associateBy { it.key }
    val ready = files.filter { (it.kind == "note" || it.kind == "sent") && it.id !in round.tried && it.key !in round.full && it.id !in held }
    for (kept in ready.sortedBy { it.file.lastModified() }) {
      val token = tokens[kept.key] ?: continue
      val session = readable(round) { session(token) } ?: continue
      // A damaged one is left to `take`, which says so.
      val entry = readable(round) { read(kept.file) } ?: continue
      // The server takes text only here, so the page uploads the files.
      if (entry.has("files")) continue
      val text = entry.getString("text")
      val body = JSONObject()
      consents[kept.key]?.let { consent ->
        val agreed = readable(round) { read(consent.file) } ?: continue
        // The server could only refuse it, once it has the text.
        if (text.trim().let { it.codePointCount(0, it.length) } > CaptureBox.PROMPT_MAX) continue
        if (round.agreed[kept.key] != agreed.toString()) return Unsent(null, kept.key, session, agreed)
        body.put("host", agreed.getString("host")).put("terms", agreed.getInt("terms"))
      }
      if (kept.kind == "note" && !move(kept, "sent")) continue
      fresh = kept.id.takeIf { kept.kind == "note" }
      body.put("id", kept.id).put("text", text).put("written_at", iso(entry.getLong("written_at"))).put("read", true).put("shared", entry.optBoolean("shared"))
      return Unsent(kept.id!!, kept.key, session, body)
    }
    return null
  }

  // Null for a file that can never be opened, and for one that may open in a
  // later round.
  private fun <T> readable(round: SendRound, task: () -> T): T? = try {
    task()
  } catch (_: AEADBadTagException) {
    null
  } catch (_: JSONException) {
    null
  } catch (_: Exception) {
    round.again = true
    null
  }

  // The request never left, so the page can write the capture without asking
  // the server. Not if an earlier request may have left, or if the page was
  // given it as sent: it may still write it.
  @Synchronized
  fun unsent(sent: Unsent) {
    if (sent.id == null || fresh != sent.id) return
    files().find { it.kind == "sent" && it.key == sent.key && it.id == sent.id }?.let { move(it, "note") }
  }

  // The server answered `written`, that it wrote the capture, or `reading`,
  // that it only has its AI read it. With neither the page took it.
  @Synchronized
  fun answered(sent: Unsent, written: Boolean, reading: Boolean) {
    val kept = files().find { it.kind == "sent" && it.key == sent.key && it.id == sent.id } ?: return
    // `expire` counts from here.
    kept.file.setLastModified(now())
    move(kept, if (written) "done" else if (reading) "read" else "given")
  }

  // The server no longer takes captures with this token.
  @Synchronized
  fun refused(sent: Unsent) {
    val kept = files().find { it.kind == "token" && it.key == sent.key } ?: return
    if (attempt { session(kept) }?.token == sent.session.token) kept.file.delete()
  }

  private fun session(kept: Kept) = read(kept.file).let { Session(it.getString("server"), it.getString("token"), kept.account) }

  private fun <T> attempt(task: () -> T): T? = try {
    task()
  } catch (_: Exception) {
    null
  }

  private fun iso(at: Long) =
    SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(at))

  // One message of src/android_capture.ts `Message`, and the reply to it.
  @Synchronized
  fun answer(message: JSONObject): JSONObject? {
    val server = message.optString("server")
    when (message.optString("do")) {
      "target" -> {
        dir.mkdirs()
        val target = CaptureTarget(message)
        // The page has not read its settings yet, or can't while offline.
        if (!message.has("reader")) target()?.let { if (it.key == target.key) message.put("reader", it.reader) }
        // Null when the person agreed to no provider that is in use now.
        val told = message.has("reads")
        val agreed = message.remove("reads") as? JSONObject
        val consent = target.key?.let { File(dir, "reads_$it") }
        val wrote = consent != null && target.encrypted && agreed != null && attempt { write(consent, agreed) } != null
        val ended = !wrote && (told || !target.encrypted)
        val signedOut = target.key == null && !target.signedIn
        val mayNotSend = target.encrypted && (ended || consent?.exists() != true)
        // The token first: without the consent, it would send the text unasked.
        if (signedOut || mayNotSend) files().filter { it.kind == "token" && (signedOut || it.key == target.key) }.forEach { it.file.delete() }
        if (signedOut || ended) files().filter { it.kind == "reads" && (signedOut || it.key == target.key) }.forEach { it.file.delete() }
        replace(File(dir, TARGET), message.toString().toByteArray())
        target.key?.let(left::remove)
        expire()
      }
      "token" -> {
        val key = CaptureTarget.keyOf(server, message.optString("account"), message.optString("user")) ?: return null
        val token = message.optString("token")
        val sealedNotes = target()?.let { it.key == key && it.encrypted } == true
        if ((sealedNotes && !File(dir, "reads_$key").exists()) || key in left || token.isEmpty() || !server.startsWith("https://")) return null
        write(File(dir, "token_$key"), JSONObject().put("server", server.trimEnd('/')).put("token", token))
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
      "forget" -> drop(server) { it.account == message.optString("account") && it.user == message.optString("user") }
      "waiting" -> {
        val account = message.optString("account").ifEmpty { null }
        return waiting(CaptureTarget.server(server), message.optString("user"), account)
      }
    }
    return null
  }

  // What this person would lose with `account`, or with each workspace: the
  // ids of the captures that aren't known to be in a note, and which boxes hold
  // files that weren't saved. A box that there is no key for counts as a
  // capture. Throws when one can't be opened yet for another reason.
  private fun waiting(server: String?, user: String, account: String?): JSONObject {
    val entries = JSONObject()
    val drafts = JSONArray()
    for (kept in files().filter { it.server == server && it.user == user && (account == null || it.account == account) }) {
      if (kept.waits || (kept.kind == "draft" && keyless(kept))) entries.put(kept.account, (entries.optJSONArray(kept.account) ?: JSONArray()).put(kept.id ?: kept.file.name))
      else if (kept.kind == "draft" && draftHoldsFiles(kept.file)) drafts.put(kept.account)
    }
    return JSONObject().put("entries", entries).put("drafts", drafts)
  }

  private fun keyless(kept: Kept) = try {
    read(kept.file)
    false
  } catch (_: UnrecoverableKeyException) {
    true
  } catch (_: Exception) {
    false
  }

  // Also a file that is still being copied, which `draft` reads as failed.
  private fun draftHoldsFiles(draft: File) = try {
    val files = read(draft).optJSONArray("files") ?: JSONArray()
    (0 until files.length()).map(files::getJSONObject).any { it.has("key") || it.optString("state") == FileState.COPYING.name }
  } catch (_: AEADBadTagException) {
    false
  } catch (_: JSONException) {
    false
  }

  private fun take(key: String): JSONObject {
    val entries = mutableListOf<JSONObject>()
    val unread = JSONArray()
    files().find { it.kind == "draft" && it.key == key && keyless(it) }?.let { unread.put(it.file.name) }
    var lost = 0
    for (kept in files().filter { it.isNote && it.key == key }) {
      val entry = try {
        read(kept.file)
      } catch (_: AEADBadTagException) {
        null
      } catch (_: JSONException) {
        null
      } catch (_: UnrecoverableKeyException) {
        if (kept.waits) unread.put(kept.id)
        continue
      } catch (_: Exception) {
        continue
      }
      if (entry == null) {
        if (kept.file.delete() && kept.waits) lost++
        continue
      }
      if (kept.kind == "note" && !move(kept, "given")) continue
      if (kept.id == fresh) fresh = null
      if (entry.has("files")) entry.put("files", JSONArray(listed(entry).map { it.shown() }))
      // One that was sent keeps its name, which doesn't say whether the page had it before.
      entries += entry.put("id", kept.id).put("again", kept.kind != "note")
      if (kept.kind == "sent" || kept.kind == "done" || kept.kind == "read") entry.put("sent", true)
    }
    return JSONObject().put("entries", JSONArray(entries.sortedBy { it.optLong("written_at") })).put("lost", lost).put("unread", unread)
      .put("token", files().any { it.kind == "token" && it.key == key && attempt { session(it) } != null })
  }

  private fun move(kept: Kept, kind: String) = kept.file.renameTo(File(dir, "${kind}_${kept.key}_${kept.id}"))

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
    // Tokens first, as in "target".
    for (kept in files().filter { it.server == on && gone(it) }.sortedBy { it.kind != "token" }) {
      left += kept.key
      if (kept.file.delete() && kept.waits) counts.put(kept.account, counts.optInt(kept.account) + 1)
    }
    return counts
  }

  // What was cleared, or shared with no workspace open, is kept for a day.
  // What the server wrote is kept for 30, unless the page sees it before.
  @Synchronized
  fun expire() {
    for (kept in files()) {
      val days = when {
        kept.kind == "cleared" || (kept.kind == "draft" && kept.key == NOBODY) -> 1
        kept.kind == "done" -> 30
        else -> continue
      }
      if (old(kept, days)) kept.file.delete()
    }
    prune()
  }

  private fun old(kept: Kept, days: Int = 1) = now() - kept.file.lastModified() >= days * DAY

  // Deletes the copies that nothing lists: a cleared draft's, or those of a
  // box that ended before it kept them.
  private fun prune() {
    val (copies, records) = files().partition { it.kind == "file" }
    val unsure = copies.filter { old(it) }.ifEmpty { return }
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
    // Not known to be in a note.
    val waits = kind == "note" || kind == "given" || kind == "sent" || kind == "read"
    val isNote = waits || kind == "done"
  }

  // AtomicFile's unfinished writes have a dot in their names.
  private fun files(): List<Kept> = dir.listFiles().orEmpty().filter { '.' !in it.name }.mapNotNull { file ->
    file.name.split('_').takeIf { it.size in 4..5 }?.let { Kept(file, it) }
  }

  private fun read(file: File) = try {
    JSONObject(String(open(AtomicFile(file).readFully())))
  } catch (_: KeyLost) {
    throw AEADBadTagException()
  }

  private fun listed(record: JSONObject) = drafted(record).mapNotNull { it.copy }

  private fun drafted(record: JSONObject): List<DraftFile> {
    val files = record.optJSONArray("files") ?: return emptyList()
    return (0 until files.length()).map { DraftFile.of(files.getJSONObject(it)) }
  }

  private fun json(draft: Draft): JSONObject {
    val json = JSONObject().put("text", draft.text).putOpt("adopted", draft.adopted)
    if (draft.shared) json.put("shared", true)
    return if (draft.files.isEmpty()) json else json.put("files", JSONArray(draft.files.map { it.json() }))
  }

  private fun stored(file: File): Draft? =
    if (file.exists()) read(file).let { Draft(it.optString("text"), drafted(it), if (it.has("adopted")) it.getLong("adopted") else null, it.optBoolean("shared")) }.takeIf { !it.isEmpty } else null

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
