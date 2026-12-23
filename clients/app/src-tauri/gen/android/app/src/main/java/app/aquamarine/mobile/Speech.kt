package app.aquamarine.mobile

import java.util.Locale

// One way the phone can turn speech into text (PhoneRecogniser). Every method
// and every answer is on the main thread.
interface Recogniser {
  // Whether the audio is certain to stay on the phone.
  val local: Boolean
  // The service's package, and its name for the person.
  val id: String
  val name: String

  // Null if the phone can't say.
  fun languages(then: (Languages?) -> Unit)
  fun download(language: String)

  // One session. A null `language` leaves the choice to the service.
  fun start(language: String?, hearing: Hearing)
  // Ends the recording. The last words still come.
  fun stop()
  fun close()
  // The capture box is gone.
  fun release()
}

interface Hearing {
  // The service sent something, whatever it was.
  fun alive()
  fun ready()
  // All the words so far. They may still change.
  fun words(text: String)
  fun done(text: String)
  fun failed(why: Failure)
}

enum class Failure { OFFLINE, SILENT, BUSY, NOT_ALLOWED, LANGUAGE, OTHER }

// Language tags: on the phone, on their way to it, and available for it.
class Languages(private val installed: List<String>, private val pending: List<String>, private val available: List<String>) {
  enum class Has { YES, COMING, NO, NEVER }

  // The person's own variant if there is one, otherwise another of the same
  // language. One that is on the phone comes before both of the others.
  fun find(wanted: String): Pair<Has, String> {
    for ((has, tags) in listOf(Has.YES to installed, Has.COMING to pending, Has.NO to available)) {
      val found = exact(tags, wanted) ?: tags.find { tag(it).substringBefore('-') == tag(wanted).substringBefore('-') }
      if (found != null) return has to found
    }
    return Has.NEVER to wanted
  }

  // The person's own variant, if the phone could still download it.
  fun better(wanted: String) = if (exact(installed + pending, wanted) == null) exact(available, wanted) else null

  private fun exact(tags: List<String>, wanted: String) = tags.find { tag(it) == tag(wanted) }

  private fun tag(name: String) = name.replace('_', '-').lowercase(Locale.ROOT)
}

interface SpeechHost {
  val language: String
  // How long a screen reader may still be talking after a tap, which the
  // microphone would hear.
  val quiet: Long

  fun allowed(): Boolean
  // Shows Android's question. Speech.answered gets the reply.
  fun askAccess()
  // Whether a service may get the audio. `answer` names the person, the
  // workspace and the service.
  fun agreed(answer: String): Boolean
  fun agree(answer: String)
  fun after(time: Long, task: () -> Unit)
}

// Speaking into the capture box, without its views. Main thread only.
class Speech(
  private val box: CaptureBox,
  // In order of preference.
  private val recognisers: List<Recogniser>,
  private val host: SpeechHost,
  private val now: () -> Long,
  // The shortest time between two redraws of unfinished words.
  private val redraw: Long,
  private val draw: () -> Unit
) {
  enum class State {
    IDLE, CONSENT, ASKING,
    STARTING, LISTENING, STOPPING,
    // BLOCKED: the app may use the microphone, but the service says that it can't.
    PAUSED, SILENT, BUSY, STOPPED, OFFLINE, REFUSED, BLOCKED, NOT_DOWNLOADED, DOWNLOADING, NO_SERVICE
  }

  var state = State.IDLE
    private set
  // The language to offer for download. While it is offered, the phone may
  // already listen with another variant.
  var missing: String? = null
    private set
  // The download was asked for in this session.
  var requested = false
    private set
  // Listening starts again when this session ends.
  var again = false
    private set
  val active get() = state in listOf(State.STARTING, State.LISTENING, State.STOPPING)
  val available get() = recognisers.isNotEmpty()
  val service get() = recognisers[using].name
  val serviceId get() = recognisers[using].id

  private var using = 0
  // The box takes no text without a target that has a key (takesText).
  private val consent get() = "${box.target?.key}.${recognisers[using].id}"
  // Answers to an earlier session are ignored.
  private var session = 0
  private var words = ""
  private var shownAt = 0L
  private var aliveAt = 0L
  private var then: (() -> Unit)? = null
  // `finish` waits for the last words.
  val finishing get() = then != null

  // The microphone's button. The last session may still wait for its last words.
  fun toggle() {
    if (state != State.STOPPING) return if (active) pause() else begin()
    if (then != null) return
    again = !again
    draw()
  }

  fun begin() {
    if (active || state == State.ASKING || !box.takesText) return
    if (!available) return enter(State.NO_SERVICE)
    val recogniser = recognisers[using]
    if (!recogniser.local && !host.agreed(consent)) return enter(State.CONSENT)
    if (!host.allowed()) {
      enter(State.ASKING)
      return host.askAccess()
    }
    val turn = ++session
    words = ""
    box.listen()
    enter(State.STARTING)
    if (host.quiet == 0L) return ask(turn)
    host.after(host.quiet) { if (turn == session) ask(turn) }
  }

  // Finds out the language, and then listens.
  private fun ask(turn: Int) {
    val recogniser = recognisers[using]
    if (!recogniser.local) return listen(turn, null)
    var answered = false
    val answer = { languages: Languages? ->
      if (turn == session && !answered) {
        answered = true
        choose(turn, languages)
      }
    }
    recogniser.languages(answer)
    host.after(CHECK) { answer(null) }
  }

  fun agree() {
    if (state != State.CONSENT) return
    host.agree(consent)
    begin()
  }

  fun answered(allowed: Boolean) {
    if (state != State.ASKING) return
    enter(if (allowed) State.IDLE else State.REFUSED)
    if (allowed) begin()
  }

  fun download() {
    recognisers[using].download(missing ?: return)
    missing = null
    requested = true
    enter(if (state == State.NOT_DOWNLOADED) State.DOWNLOADING else state)
  }

  // The person changed the text. The recogniser sends all its words each time,
  // often with the earlier ones changed, so after an edit inside them nobody can
  // say which are new: listening pauses, and the text stays as edited.
  fun type(next: String) {
    box.type(next)
    if (!active || box.heard == null) dismiss()
  }

  fun pause(wait: Long = LAST_WORDS) {
    if (state == State.STARTING) return end(State.IDLE)
    if (state != State.LISTENING) return
    enter(State.STOPPING)
    recognisers[using].stop()
    giveUp(wait)
  }

  // Ends the session and then calls `next`, with the last words in the box if
  // they come soon.
  fun finish(next: () -> Unit) {
    if (state == State.STARTING) end(State.IDLE)
    if (!active) return next()
    then = next
    again = false
    if (state == State.LISTENING) return pause(SAVE_WAIT)
    draw()
    giveUp(SAVE_WAIT)
  }

  // The box closes: nothing may record any more.
  fun leave() {
    again = false
    if (active) end(if (state == State.STARTING) State.IDLE else State.PAUSED)
  }

  fun release() = recognisers.forEach { it.release() }

  // The person did something else, so the message goes.
  fun dismiss() {
    again = false
    if (active) pause() else if (state != State.IDLE && state != State.ASKING) enter(State.IDLE)
  }

  private fun choose(turn: Int, languages: Languages?) {
    if (languages == null) return listen(turn, host.language)
    val (has, language) = languages.find(host.language)
    when (has) {
      Languages.Has.YES -> {
        missing = languages.better(host.language)
        listen(turn, language)
        if (missing != null) draw()
      }
      Languages.Has.COMING -> end(State.DOWNLOADING)
      Languages.Has.NO -> {
        missing = language
        end(State.NOT_DOWNLOADED)
      }
      Languages.Has.NEVER -> useNext()
    }
  }

  private fun listen(turn: Int, language: String?) {
    aliveAt = now()
    recognisers[using].start(language, hearing(turn))
    watch(turn)
  }

  // Before Android 12 nothing says that the service died.
  private fun watch(turn: Int) {
    if (turn != session || state == State.STOPPING) return
    val left = aliveAt + ALIVE - now()
    if (left > 0) host.after(left) { watch(turn) } else end(State.STOPPED)
  }

  private fun hearing(turn: Int) = object : Hearing {
    override fun alive() {
      if (turn == session) aliveAt = now()
    }

    override fun ready() {
      if (turn == session && state == State.STARTING) enter(State.LISTENING)
    }

    override fun words(text: String) {
      if (turn != session || text.isBlank()) return
      words = text
      if (now() - shownAt < redraw) return
      shownAt = now()
      box.hear(text)
    }

    override fun done(text: String) {
      if (turn != session) return
      if (text.isNotBlank()) words = text
      end(State.PAUSED)
    }

    override fun failed(why: Failure) {
      if (turn != session) return
      // After Pause the person already has what they asked for.
      if (state == State.STOPPING) return end(State.PAUSED)
      when (why) {
        Failure.OFFLINE -> end(State.OFFLINE)
        Failure.SILENT -> end(State.PAUSED)
        Failure.BUSY -> end(State.BUSY)
        Failure.NOT_ALLOWED -> end(if (host.allowed()) State.BLOCKED else State.REFUSED)
        Failure.LANGUAGE -> useNext()
        Failure.OTHER -> end(State.STOPPED)
      }
    }
  }

  // This recogniser can't do the language. Another one may, after its own question.
  private fun useNext() {
    if (using + 1 >= recognisers.size) return end(State.STOPPED)
    end(State.IDLE)
    using++
    begin()
  }

  private fun giveUp(wait: Long) {
    val turn = session
    host.after(wait) { if (turn == session) end(State.PAUSED) }
  }

  // Every session ends here, and keeps the words that were on the screen.
  private fun end(next: State) {
    session++
    recognisers[using].close()
    box.hear(words)
    val last = if (next == State.PAUSED && words.isBlank()) State.SILENT else next
    box.settle(last == State.PAUSED)
    val more = again
    again = false
    if (more && box.takesText) {
      // Not drawn: a screen reader would say it into the microphone.
      state = last
      return begin()
    }
    enter(last)
    then?.let {
      then = null
      it()
    }
  }

  private fun enter(next: State) {
    state = next
    if (next == State.IDLE || next == State.STARTING) {
      missing = null
      requested = false
    }
    draw()
  }

  private companion object {
    const val CHECK = 2000L
    const val ALIVE = 10_000L
    const val LAST_WORDS = 3000L
    const val SAVE_WAIT = 1000L
  }
}
