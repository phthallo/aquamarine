package app.aquamarine.mobile

import java.util.UUID

// Runs `task` off the main thread, one at a time in order, and then `then`
// with its result on the main thread.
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

// What the capture box holds and offers, without its views. Main thread only.
class CaptureBox(
  private val store: CaptureStore,
  private val now: () -> Long,
  private val work: CaptureWork,
  private val draw: () -> Unit
) {
  enum class Offer { NONE, CLEAR, UNDO_CLEAR }

  // Where in `text` the words are that the recogniser may still change.
  data class Heard(val from: Int, val to: Int) {
    fun moved(by: Int) = Heard(from + by, to + by)
  }

  var target: CaptureTarget? = null
    private set
  var text = ""
    private set
  // Null when nobody is speaking.
  var heard: Heard? = null
    private set
  var offer = Offer.NONE
    private set
  var failed = false
    private set
  // The id of the capture just saved, whose row shows in place of the field.
  var saved: String? = null
    private set
  var canUndo = false
    private set

  var saving = false
    private set
  // The field is closed while a save runs, so that nothing typed then is lost.
  val takesText get() = target?.key != null && !saving && saved == null

  private var loaded = false
  // The stored draft can't be read now, so nothing may be written over it.
  private var unread = false
  private var savedAt = 0L
  private var savedText = ""
  // The draft as last stored.
  private var kept = ""
  private var cleared: String? = null

  // A second tap meant for Save must not press Undo, or reach what is behind the box.
  val takesTaps get() = saved == null || now() - savedAt >= SETTLE

  fun open() {
    target = store.target()
    text = ""
    heard = null
    offer = Offer.NONE
    failed = false
    saved = null
    canUndo = false
    loaded = false
    unread = false
    kept = ""
    cleared = null
    draw()
    load()
  }

  private fun load() {
    val key = target?.key ?: return
    work.run({
      val draft = attempt { store.draft(key) }
      draft to if (draft?.isEmpty() == true) attempt { store.cleared(key) } else null
    }) { (draft, before) ->
      if (loaded || saving || saved != null) return@run
      unread = draft == null
      if (draft == null) return@run
      loaded = true
      kept = draft
      cleared = before
      if (text.isEmpty()) {
        text = draft
        offer = if (heard != null) Offer.NONE else if (draft.isNotEmpty()) Offer.CLEAR else if (before != null) Offer.UNDO_CLEAR else Offer.NONE
        heard = heard?.moved(draft.length)
      } else if (draft.isNotEmpty()) {
        // Typed or spoken before the draft was read.
        text = "$draft\n$text"
        heard = heard?.moved(draft.length + 1)
      }
      keep()
      draw()
    }
  }

  fun type(next: String) {
    if (next == text || !takesText) return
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
    offer = Offer.NONE
    failed = false
    draw()
  }

  // From here `hear` puts what is said at the end of the text.
  fun listen() {
    heard = Heard(text.length, text.length)
    offer = Offer.NONE
    failed = false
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
    if (paused && loaded && text.isNotEmpty()) offer = Offer.CLEAR
  }

  // Stores the draft: soon after typing stops, and whenever the box closes.
  fun keep() {
    val key = target?.key ?: return
    if (unread && takesText && text.isNotEmpty()) load()
    if (!loaded || saving || saved != null || text == kept) return
    val draft = text
    kept = draft
    work.run({ attempt { store.keepDraft(key, draft) } != null }) { stored -> if (!stored && kept == draft) kept = "" }
  }

  fun clear() {
    val key = target?.key ?: return
    if (text.isEmpty() || saving) return
    val gone = text
    text = ""
    kept = ""
    cleared = gone
    offer = Offer.UNDO_CLEAR
    failed = false
    draw()
    work.run({ attempt { store.clear(key, gone) } })
  }

  fun undoClear() {
    val key = target?.key ?: return
    text = cleared ?: return
    cleared = null
    offer = Offer.CLEAR
    draw()
    work.run({ attempt { store.restore(key) } })
  }

  fun save() {
    val key = target?.key ?: return
    if (!(loaded || unread) || text.isBlank() || !takesText) return
    val id = UUID.randomUUID().toString()
    val said = text
    val beside = unread
    saving = true
    failed = false
    draw()
    work.run({ attempt { store.save(key, id, said.trim(), keepDraft = beside) } != null }) { stored ->
      saving = false
      if (stored) {
        saved = id
        savedAt = now()
        savedText = said
        // Undo makes the text the draft, over the one that couldn't be read.
        canUndo = !beside
        text = ""
        kept = ""
        cleared = null
        offer = Offer.NONE
      } else {
        failed = true
        keep()
      }
      draw()
    }
  }

  fun undo() {
    val key = target?.key ?: return
    val id = saved ?: return
    if (!canUndo || !takesTaps) return
    val said = savedText
    work.run({ attempt { store.undo(key, id, said) } == true }) { back ->
      if (saved != id) return@run
      canUndo = false
      if (back) {
        saved = null
        text = said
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
    const val TEXT_MAX = 20_000
  }
}
