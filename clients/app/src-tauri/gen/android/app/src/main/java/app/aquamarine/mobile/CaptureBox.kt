package app.aquamarine.mobile

import java.io.InputStream
import java.util.UUID

// Runs `task` off the main thread, and then `then` with its result on the
// main thread.
interface CaptureWork {
  fun <T> run(task: () -> T, then: (T) -> Unit = {})
}

// The part of `old`, `from` to `to`, that `with` replaces to give `next`.
class TextChange(old: String, next: String) {
  val from = old.commonPrefixWith(next).length
  private val same = minOf(old.commonSuffixWith(next).length, minOf(old.length, next.length) - from)
  val to = old.length - same
  val with = next.substring(from, next.length - same)
}

// The bytes of another app's file.
class Source(private val from: InputStream) : InputStream() {
  // How many came so far. It stands still when the app has stopped answering.
  @Volatile var count = 0L
    private set
  // The other app is why the copy failed, and not this phone.
  @Volatile var failed = false
    private set

  override fun read(): Int = ByteArray(1).let { if (read(it, 0, 1) < 0) -1 else it[0].toInt() and 0xff }

  override fun read(bytes: ByteArray, at: Int, most: Int): Int = try {
    from.read(bytes, at, most).also { if (it > 0) count += it }
  } catch (e: Exception) {
    failed = true
    throw e
  }

  override fun close() = from.close()
}

// A file of another app, opened. The app says what it likes about it, so its
// size is counted while it is copied.
class Opened(val name: String, val type: String, from: InputStream) {
  val bytes = Source(from)
}

// `open` throws when the file can't be opened, and may take long. `type` is
// what the share says before that, such as image/*.
class SharedUri(val type: String, val open: () -> Opened)

// What another app shares into the box.
class Shared(val text: String, val files: List<SharedUri>)

// A photo or file in the box.
class BoxFile(name: String, type: String) {
  constructor(file: DraftFile) : this(file.name, file.type) {
    state = file.state
    stored = file.copy
  }

  // Empty until the file is open.
  var name = name
    private set
  var type = type
    private set
  var state = FileState.COPYING
  // Its sealed copy, once it is READY.
  var stored: SharedFile? = null

  val missing get() = state != FileState.COPYING && state != FileState.READY
  val kept get() = DraftFile(name, type, state, stored)

  fun opened(file: Opened) {
    name = file.name
    type = file.type
  }
}

// The boxes of this process, one for each workspace. A box outlives its
// window, so what it still copies or saves isn't lost, and the next window
// shows the same box. Main thread only.
class CaptureBoxes(
  private val store: CaptureStore,
  private val now: () -> Long,
  // One task at a time, in order.
  private val work: CaptureWork,
  // Each task on a thread of its own, so that a slow app holds up nothing else.
  private val copies: CaptureWork,
  private val later: (Long, () -> Unit) -> Unit,
  // Sends what is saved, after this many milliseconds.
  private val send: (Long) -> Unit,
  // Called when a capture was saved or taken back, which may be after the window closed.
  private val counted: () -> Unit
) {
  private val boxes = HashMap<String, CaptureBox>()
  private val nobodysSettled get() = boxes[CaptureStore.NOBODY]?.settled != false

  // The box of the workspace that is open in the app.
  fun current(): CaptureBox {
    val target = store.target()
    val key = target?.key ?: CaptureStore.NOBODY
    boxes.entries.removeAll { it.key != key && it.value.settled }
    return boxes.getOrPut(key) { CaptureBox(store, now, work, copies, later, send, counted, key) { nobodysSettled } }.also { it.target = target }
  }

  // The page has these captures now.
  fun taken(ids: Set<String>) = boxes.values.forEach { it.taken(ids) }

  // Calls `show` if something was shared before a workspace was open, and one
  // is open now. The box then has it when it opens.
  fun claim(tries: Int = CLAIM_TRIES, show: () -> Unit) {
    if (store.target()?.key == null) return
    // One that could not be stored is tried again too.
    boxes[CaptureStore.NOBODY]?.keep()
    if (nobodysSettled) {
      if (store.unclaimed()) show()
    } else if (tries > 1) later(CLAIM_AGAIN) { claim(tries - 1, show) }
  }

  private companion object {
    const val CLAIM_AGAIN = 2000L
    // The app's next start or change of workspace asks again after these.
    const val CLAIM_TRIES = 30
  }
}

// What the capture box holds and offers, without its views. Main thread only.
class CaptureBox(
  private val store: CaptureStore,
  private val now: () -> Long,
  private val work: CaptureWork,
  private val copies: CaptureWork,
  private val later: (Long, () -> Unit) -> Unit,
  private val send: (Long) -> Unit,
  private val counted: () -> Unit,
  // The workspace's files are named by it (CaptureStore.kt).
  private val key: String,
  // Whether what was shared with no workspace open can be put in this box.
  private val mayAdopt: () -> Boolean
) {
  enum class Offer { NONE, CLEAR, UNDO_CLEAR, UNDO_REMOVE }

  // Where in `text` the words are that the recogniser may still change.
  data class Heard(val from: Int, val to: Int) {
    fun moved(by: Int) = Heard(from + by, to + by)
  }

  // A share that isn't in the box yet.
  private class Arrival(val text: String, val files: List<BoxFile>, val tooMany: Boolean)

  var target: CaptureTarget? = null
  var text = ""
    private set
  var files = emptyList<BoxFile>()
    private set
  // Set when a share made with no workspace open is part of it (Draft.adopted).
  var adopted: Long? = null
    private set
  // Some of the text came from another app (Draft.shared).
  private var outside = false
  // Null when nobody is speaking.
  var heard: Heard? = null
    private set
  var offer = Offer.NONE
    private set
  var failed = false
    private set
  // The last share had more files than the box takes.
  var tooMany = false
    private set
  // The last share's text was longer than the box takes.
  var cut = false
    private set
  // How many files could not be added, until the person does something else.
  var notAdded = 0
    private set
  // The phone has no app that could do what was chosen under Attach.
  var noApp = false
    private set
  // The id of the capture just saved, whose row shows in place of the field.
  var saved: String? = null
    private set
  var canUndo = false
    private set

  var saving = false
    private set
  private val editable get() = !saving && saved == null
  // The field is closed while a save runs, so that nothing typed then is lost.
  val takesText get() = key != CaptureStore.NOBODY && editable
  val canSave get() = text.isNotBlank() || copying || files.any { it.state == FileState.READY }
  // A draft that can't be read yet would be deleted too.
  val canClear get() = loaded && editable && !copying && !isEmpty
  val isEmpty get() = draft.isEmpty

  // Null while no window shows the box.
  private var view: (() -> Unit)? = null
  private var loaded = false
  // The stored draft can't be read now, so nothing may be written over it.
  private var unread = false
  private var savedAt = 0L
  private var savedDraft = Draft()
  // The saved capture that may not be sent yet, because Undo can take it back.
  private var held: String? = null
  // Whether the saved capture is sent from here. One with files waits for the
  // app, and so does one that an encrypted workspace's AI can't read.
  val sends get() = savedDraft.files.none { it.copy != null } && (read || target?.encrypted != true)
  // The server gives no longer text to the AI. It counts an emoji as one.
  val read get() = savedDraft.text.trim().let { it.codePointCount(0, it.length) } <= PROMPT_MAX
  // The draft as last stored.
  private var kept = Draft()
  private var cleared: Draft? = null

  // The save waits for files that are still copied.
  private var waiting = false
  private val incoming = ArrayDeque<Arrival>()
  private val toCopy = ArrayDeque<Pair<BoxFile, Source>>()
  private var copyRuns = false
  private val copying get() = files.any { it.state == FileState.COPYING }
  // The file that Undo puts back, and its place.
  private var removed: Pair<BoxFile, Int>? = null

  // Everything in the box is stored, so it can start again from the store.
  val settled get() = !saving && !copying && incoming.isEmpty() && (saved != null || draft == kept)

  // A second tap meant for Save must not press Undo, or reach what is behind the box.
  val takesTaps get() = saved == null || now() - savedAt >= SETTLE

  private val shown get() = Draft(text, files.map { it.kept }, adopted, outside)
  // With the shares that still wait, or they would be lost if the process ended.
  private val draft get() = shown.with(arrived)
  private val arrived get() = incoming.fold(Draft()) { all, next -> all.with(Draft(next.text, next.files.map { it.kept }, shared = next.text.isNotBlank())) }

  private fun fill(from: Draft) {
    text = from.text
    files = from.files.map(::BoxFile)
    adopted = from.adopted
    outside = from.shared
  }

  private fun draw() {
    view?.invoke()
  }

  // `window` is called whenever there is something new to draw.
  fun open(window: () -> Unit) {
    view = window
    if (settled) return restart()
    keep()
    draw()
    takeShared()
  }

  // Undo is no longer offered. On the worker, so that one already asked for comes first.
  private fun release() {
    val id = held ?: return
    held = null
    work.run({ store.release(id) }) { send(0) }
  }

  private fun restart() {
    release()
    fill(Draft())
    heard = null
    offer = Offer.NONE
    failed = false
    tooMany = false
    cut = false
    notAdded = 0
    noApp = false
    saved = null
    canUndo = false
    loaded = false
    unread = false
    kept = Draft()
    cleared = null
    draw()
    load()
  }

  private fun load() {
    val adopt = key != CaptureStore.NOBODY && mayAdopt()
    work.run({
      if (adopt) attempt { store.adopt(key) }
      val draft = attempt { store.draft(key) }
      draft to if (draft?.isEmpty == true) attempt { store.cleared(key) } else null
    }) { (draft, before) ->
      if (loaded || !editable) return@run
      unread = draft == null
      if (draft == null) return@run takeShared()
      loaded = true
      kept = draft
      cleared = before
      adopted = draft.adopted
      outside = outside || draft.shared
      // A draft that took in a share can be more than the box takes.
      val stored = draft.text.take(TEXT_MAX)
      cut = cut || draft.text.length > TEXT_MAX
      if (text.isEmpty() && files.isEmpty()) {
        text = stored
        offer = if (heard != null) Offer.NONE else if (!draft.isEmpty) Offer.CLEAR else if (before != null) Offer.UNDO_CLEAR else Offer.NONE
        heard = heard?.moved(stored.length)
      } else if (stored.isNotEmpty()) {
        // Typed or spoken before the draft was read.
        text = "$stored\n$text"
        heard = heard?.moved(stored.length + 1)
      }
      val all = draft.files.map(::BoxFile) + files
      files = all.take(FILES_MAX)
      tooMany = tooMany || all.size > FILES_MAX
      notAdded = files.count { it.missing }
      keep()
      all.drop(FILES_MAX).forEach { it.stored?.let(::discard) }
      draw()
      takeShared()
    }
  }

  fun type(next: String) {
    if (next == text || !takesText) return
    put(next)
    movedOn()
    draw()
  }

  private fun put(next: String) {
    val change = TextChange(text, next)
    heard = heard?.let {
      when {
        change.from >= it.to -> it
        change.to <= it.from -> it.moved(next.length - text.length)
        // The words themselves were edited, so they are the person's now.
        else -> null
      }
    }
    text = next
    if (next.isBlank()) outside = false
  }

  // The person did something else, so the messages and offers go.
  private fun movedOn() {
    letGo()
    offer = Offer.NONE
    failed = false
    tooMany = false
    cut = false
    notAdded = 0
    noApp = false
  }

  // Says so when the box takes no more files.
  fun hasRoom(): Boolean {
    if (files.size < FILES_MAX) return true
    movedOn()
    tooMany = true
    draw()
    return false
  }

  fun noApp() {
    movedOn()
    noApp = true
    draw()
  }

  // From here `hear` puts what is said at the end of the text.
  fun listen() {
    heard = Heard(text.length, text.length)
    movedOn()
  }

  // Replaces the words heard so far.
  fun hear(words: String) {
    val at = heard ?: return
    val before = text.substring(0, at.from)
    val after = text.substring(at.to)
    var said = words.trim().ifEmpty { return }
    if (before.isNotEmpty() && !before.last().isWhitespace()) said = " $said"
    if (after.isNotEmpty() && after.first().isLetterOrDigit()) said += " "
    said = said.take(maxOf(0, TEXT_MAX - before.length - after.length))
    text = before + said + after
    heard = Heard(at.from, at.from + said.length)
    draw()
  }

  // The words heard are ordinary text now.
  fun settle(paused: Boolean) {
    heard = null
    // Clear would also delete a draft that couldn't be read.
    if (paused && loaded && text.isNotEmpty() && !copying) offer = Offer.CLEAR
  }

  // Adds what another app shares below what the box holds.
  fun share(shared: Shared) {
    val some = shared.files.take(FILES_MAX)
    val added = some.map { BoxFile("", it.type) }
    if (editable) movedOn()
    incoming += Arrival(shared.text, added, some.size < shared.files.size)
    // All now: the right to open them can end with the window.
    added.zip(some, ::openFile)
    if (saved != null) return restart()
    // It waits for the save, and is stored meanwhile.
    if (saving) return keep()
    takeShared()
  }

  // What the last save says about itself stays.
  private fun takeShared() {
    if (!(loaded || unread) || !editable) return
    val next = incoming.removeFirstOrNull() ?: return
    letGo()
    offer = Offer.NONE
    val both = Draft(text).with(Draft(next.text)).text
    put(both.take(TEXT_MAX))
    cut = cut || both.length > TEXT_MAX
    if (next.text.isNotBlank()) outside = true
    val fit = next.files.take(maxOf(0, FILES_MAX - files.size))
    tooMany = tooMany || next.tooMany || fit.size < next.files.size
    files += fit
    miss()
    // Lists the files too, so that one whose copy never ends isn't forgotten.
    keep()
    copyNext()
    draw()
    takeShared()
  }

  private fun openFile(file: BoxFile, from: SharedUri) {
    var waits = true
    copies.run({ attempt(from.open) }) { opened ->
      if (!waits) {
        opened?.let { shut(it.bytes) }
        return@run
      }
      waits = false
      if (opened == null) return@run fail(file, FileState.FAILED)
      file.opened(opened)
      toCopy += file to opened.bytes
      keep()
      copyNext()
      draw()
    }
    later(PATIENCE) {
      if (waits) {
        waits = false
        fail(file, FileState.FAILED)
      }
    }
  }

  // One at a time, because the room for each depends on those before it.
  private fun copyNext() {
    if (copyRuns) return
    toCopy.filter { !holds(it.first) }.forEach {
      toCopy -= it
      shut(it.second)
    }
    val next = toCopy.find { (file) -> file in files || file === removed?.first } ?: return saveWaiting()
    toCopy -= next
    copyRuns = true
    val (file, bytes) = next
    // Undo can put the removed file back.
    val room = SHARE_MAX - (files + listOfNotNull(removed?.first)).sumOf { it.stored?.size ?: 0 }
    var waits = true
    copies.run({ attempt { bytes.use { store.addFile(key, file.name, file.type, it, room) } } }) { copy ->
      if (waits) {
        waits = false
        copied(file, copy)
      } else copy?.copy?.let(::discard)
    }
    fun watch(seen: Long) {
      later(PATIENCE) {
        if (waits && bytes.count != seen) watch(bytes.count)
        else if (waits) {
          waits = false
          shut(bytes)
          copied(file, null)
        }
      }
    }
    watch(bytes.count)
  }

  // `copy` is null when it was given up.
  private fun copied(file: BoxFile, copy: DraftFile?) {
    copyRuns = false
    if (!holds(file)) copy?.copy?.let(::discard)
    else if (copy?.copy == null) fail(file, copy?.state ?: FileState.FAILED)
    else {
      file.stored = copy.copy
      file.state = FileState.READY
      keep()
      draw()
    }
    copyNext()
  }

  private fun shut(bytes: Source) = copies.run({ attempt { bytes.close() } })

  private fun holds(file: BoxFile) = file in files || file === removed?.first || incoming.any { file in it.files }

  private fun fail(file: BoxFile, state: FileState) {
    file.state = state
    if (file in files) miss()
    keep()
    draw()
    takeShared()
  }

  // A save that waits for the files doesn't go on: the person first sees what is missing.
  private fun miss() {
    notAdded = files.count { it.missing }
    if (!waiting) return
    waiting = false
    saving = false
  }

  private fun saveWaiting() {
    if (!waiting || copying) return
    waiting = false
    saving = false
    save()
    draw()
    // There may be nothing left to save.
    takeShared()
  }

  fun remove(file: BoxFile) {
    if (file !in files || saved != null || (saving && !waiting)) return
    letGo()
    val at = files.indexOf(file)
    files -= file
    tooMany = false
    if (notAdded > 0) notAdded = files.count { it.missing }
    offer = Offer.NONE
    if (!file.missing) {
      removed = file to at
      offer = Offer.UNDO_REMOVE
    }
    keep()
    draw()
    saveWaiting()
  }

  fun undoRemove() {
    val (file, at) = removed ?: return
    removed = null
    files = files.toMutableList().apply { add(minOf(at, size), file) }
    // It may have failed since.
    if (file.missing) miss()
    offer = Offer.NONE
    keep()
    draw()
    takeShared()
  }

  // Undo no longer puts the removed file back, so its copy goes.
  private fun letGo() {
    val file = removed?.first ?: return
    removed = null
    if (offer == Offer.UNDO_REMOVE) offer = Offer.NONE
    file.stored?.let(::discard)
  }

  private fun discard(file: SharedFile) = work.run({ attempt { store.removeFile(key, file) } })

  // Stores the draft: soon after typing stops, when its files change, and
  // whenever the window closes.
  fun keep() {
    val draft = draft
    // `load` keeps the draft itself.
    if (unread && editable && !draft.isEmpty) return load()
    if (!loaded || (saving && !waiting) || saved != null || draft == kept) return
    kept = draft
    work.run({ attempt { store.keepDraft(key, draft) } != null }) { stored ->
      if (stored || kept !== draft) return@run
      kept = Draft()
      if (key != CaptureStore.NOBODY) return@run
      // Nothing else tells them: the window has no field here.
      failed = true
      draw()
    }
  }

  // `window` is gone. Another one may show the box already.
  fun close(window: () -> Unit) {
    if (view !== window) return
    keep()
    letGo()
    release()
    view = null
  }

  fun clear() {
    if (!canClear) return
    val gone = draft
    fill(Draft())
    kept = Draft()
    cleared = gone
    movedOn()
    offer = Offer.UNDO_CLEAR
    draw()
    work.run({ attempt { store.clear(key, gone) } })
  }

  fun undoClear() {
    val back = cleared ?: return
    fill(back)
    kept = back
    cleared = null
    offer = Offer.CLEAR
    draw()
    work.run({ attempt { store.restore(key) } })
  }

  fun save() {
    if (!(loaded || unread) || !canSave || !takesText) return
    movedOn()
    saving = true
    if (copying) {
      waiting = true
      return draw()
    }
    val id = UUID.randomUUID().toString()
    val said = shown
    val beside = unread
    val next = if (beside) null else arrived
    draw()
    work.run({ attempt { store.save(key, id, said.copy(text = said.text.trim()), next) } != null }) { stored ->
      saving = false
      if (stored) {
        saved = id
        savedAt = now()
        savedDraft = said
        // Undo makes the text the draft, over the one that couldn't be read.
        canUndo = !beside
        fill(Draft())
        kept = Draft()
        cleared = null
        counted()
        held = id
        // Android may end the app while the row shows, before `release`.
        if (view == null) release() else send(LATEST)
      } else {
        failed = true
        keep()
      }
      draw()
      if (incoming.isEmpty()) return@run
      if (stored && beside) return@run restart()
      if (stored) {
        // The stored draft is `next`, so reading it would add the shares twice.
        release()
        saved = null
        canUndo = false
      }
      takeShared()
    }
  }

  fun undo() {
    val id = saved ?: return
    if (!canUndo || !takesTaps) return
    val said = savedDraft
    work.run({ attempt { store.undo(key, id, said) } == true }) { back ->
      if (back) counted()
      if (saved != id) return@run
      canUndo = false
      if (back) {
        saved = null
        held = null
        fill(said)
        kept = said
        offer = Offer.CLEAR
      }
      draw()
    }
  }

  // The page has these captures now, so Undo can't take them back.
  fun taken(ids: Set<String>) {
    if (!canUndo || saved !in ids) return
    canUndo = false
    draw()
  }

  private fun <T> attempt(task: () -> T): T? = try {
    task()
  } catch (_: Exception) {
    null
  }

  companion object {
    const val SETTLE = 500L
    const val LATEST = 60_000L
    // How long another app may give nothing before its file counts as failed.
    const val PATIENCE = 30_000L
    const val TEXT_MAX = 20_000
    // runs.rs `PROMPT_LIMIT`.
    const val PROMPT_MAX = 8000
    const val FILES_MAX = 10
    // The server's own limit unless it was changed (attachments.rs).
    const val FILE_MAX = 25L * 1024 * 1024
    const val SHARE_MAX = 100L * 1024 * 1024
  }
}
