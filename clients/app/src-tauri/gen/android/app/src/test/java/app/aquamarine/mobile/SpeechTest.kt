package app.aquamarine.mobile

import app.aquamarine.mobile.Speech.State
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

// Speaking into the capture box, with a recogniser that the test speaks for.
class SpeechTest {
  @get:Rule val folder = TemporaryFolder()

  private var clock = 1_700_000_000_000L
  private val delayed = mutableListOf<Pair<Long, () -> Unit>>()
  // Work of the store that waits for `settle`, while `slow`.
  private var slow = false
  private val waiting = ArrayDeque<() -> Unit>()

  private inner class Work : CaptureWork {
    override fun <T> run(task: () -> T, then: (T) -> Unit) {
      if (slow) waiting += { then(task()) } else then(task())
    }
  }

  private class Phone(override val local: Boolean, override val id: String = "") : Recogniser {
    override val name = "Speech by $id"
    var languages: Languages? = null
    // Never answers what languages it has.
    var silent = false
    var hearing: Hearing? = null
    var language: String? = null
    var started = 0
    var recording = false
    var downloaded: String? = null

    override fun languages(then: (Languages?) -> Unit) {
      if (!silent) then(languages)
    }
    override fun download(language: String) {
      downloaded = language
    }
    override fun start(language: String?, hearing: Hearing) {
      this.language = language
      this.hearing = hearing
      started++
      recording = true
    }
    override fun stop() {
      recording = false
    }
    override fun close() {
      recording = false
    }
    override fun release() = close()
  }

  private val host = object : SpeechHost {
    override val language = "en-AU"
    override var quiet = 0L
    var access = true
    var asked = 0
    val answers = mutableSetOf<String>()

    override fun allowed() = access
    override fun askAccess() {
      asked++
    }
    override fun agreed(answer: String) = answer in answers
    override fun agree(answer: String) {
      answers += answer
    }
    override fun after(time: Long, task: () -> Unit) {
      delayed += clock + time to task
    }
  }

  private val phone = Phone(local = true)
  private val online = Phone(local = false, id = "online")
  private val store by lazy { CaptureStore(folder.root, { it }, { it }) { clock } }
  private lateinit var box: CaptureBox

  @Before
  fun signIn() = signIn("user-1")

  private fun signIn(user: String, account: String = "acc-1") {
    store.answer(JSONObject(mapOf("do" to "target", "server" to "https://a.example", "account" to account, "user" to user)))
    box = box(store)
  }

  private fun box(store: CaptureStore) = CaptureBoxes(store, { clock }, Work(), Work(), { _, _ -> }, {}, {}).current().apply { open {} }

  private fun speech(vararg recognisers: Recogniser, redraw: Long = 0) =
    Speech(box, recognisers.toList(), host, { clock }, redraw) {}

  private fun listening(with: Phone = phone, redraw: Long = 0) = speech(with, redraw = redraw).apply {
    begin()
    with.hearing!!.ready()
    assertEquals(State.LISTENING, state)
  }

  private fun pass(time: Long) {
    clock += time
    val due = delayed.filter { it.first <= clock }
    delayed -= due.toSet()
    due.forEach { it.second() }
  }

  private fun saved(): List<String> {
    val entries = store.answer(JSONObject(mapOf("do" to "take", "server" to "https://a.example", "account" to "acc-1", "user" to "user-1")))!!.getJSONArray("entries")
    return (0 until entries.length()).map { entries.getJSONObject(it).getString("text") }
  }

  @Test
  fun recordsNothingUntilThePersonAcceptsTheService() {
    val speech = speech(online)
    speech.begin()
    assertEquals(State.CONSENT, speech.state)
    assertEquals("Speech by online", speech.service)

    // Not now is no answer: the next tap asks again.
    speech.dismiss()
    speech.begin()
    assertEquals(State.CONSENT, speech.state)
    assertEquals(0, online.started)

    speech.agree()
    assertEquals(1, online.started)
    speech.leave()
    speech.begin()
    assertEquals(2, online.started)
  }

  @Test
  fun asksEachPersonInEachWorkspaceBeforeAServiceGetsTheirVoice() {
    speech(online).apply {
      begin()
      agree()
      leave()
    }
    for ((user, account) in listOf("user-2" to "acc-1", "user-1" to "acc-2")) {
      signIn(user, account)
      speech(online).apply {
        begin()
        assertEquals(State.CONSENT, state)
      }
    }
    assertEquals(1, online.started)

    signIn("user-1")
    speech(online).begin()
    assertEquals(2, online.started)
  }

  @Test
  fun asksForTheMicrophoneFirst() {
    host.access = false
    val speech = speech(phone)
    speech.begin()
    speech.answered(false)
    assertEquals(State.REFUSED, speech.state)
    assertEquals(0, phone.started)

    speech.begin()
    assertEquals(2, host.asked)
    host.access = true
    speech.answered(true)
    assertEquals(1, phone.started)
  }

  @Test
  fun saysListeningOnlyOnceTheRecogniserIsReady() {
    val speech = speech(phone)
    speech.begin()
    assertEquals(State.STARTING, speech.state)
    val late = phone.hearing!!
    speech.pause()
    assertEquals(State.IDLE, speech.state)
    assertFalse(phone.recording)

    late.ready()
    late.words("too late")
    assertEquals(State.IDLE, speech.state)
    assertEquals("", box.text)
  }

  @Test
  fun writesTheWordsAsTheyCome() {
    box.type("Before")
    val speech = listening()
    phone.hearing!!.words("call the")
    assertEquals("Before call the", box.text)
    assertTrue(box.heard != null)
    phone.hearing!!.words("call the bank")
    speech.pause()
    assertEquals(State.STOPPING, speech.state)
    phone.hearing!!.done("Call the bank.")
    assertEquals("Before Call the bank.", box.text)
    assertEquals(State.PAUSED, speech.state)
    assertNull(box.heard)
    assertEquals(CaptureBox.Offer.CLEAR, box.offer)

    speech.begin()
    phone.hearing!!.words("Today")
    assertEquals("Before Call the bank. Today", box.text)
  }

  @Test
  fun keepsTheWordsThroughEveryEnding() {
    val endings = mapOf<Failure, State>(
      Failure.OFFLINE to State.OFFLINE,
      Failure.SILENT to State.PAUSED,
      Failure.BUSY to State.BUSY,
      Failure.NOT_ALLOWED to State.BLOCKED,
      Failure.OTHER to State.STOPPED
    )
    for ((failure, state) in endings) {
      box.clear()
      val speech = listening()
      phone.hearing!!.words("call the bank")
      phone.hearing!!.failed(failure)
      assertEquals(state, speech.state)
      assertEquals("call the bank", box.text)
    }

    // The last words never come.
    box.clear()
    val speech = listening()
    phone.hearing!!.words("call the bank")
    speech.pause()
    val late = phone.hearing!!
    pass(3000)
    assertEquals(State.PAUSED, speech.state)
    late.done("something else")
    assertEquals("call the bank", box.text)
  }

  @Test
  fun saysWhenNothingWasHeard() {
    val speech = listening()
    phone.hearing!!.failed(Failure.SILENT)
    assertEquals(State.SILENT, speech.state)
    assertEquals("", box.text)
  }

  @Test
  fun neverWritesOverAnEdit() {
    val edits = listOf(
      "Longer note call" to "Longer note call sam",
      "Note call, now" to "Note call sam, now",
      "Note call now" to "Note call sam now"
    )
    for ((edited, after) in edits) {
      box.clear()
      box.type("Note")
      val speech = listening()
      phone.hearing!!.words("call")
      assertEquals("Note call", box.text)
      speech.type(edited)
      phone.hearing!!.words("call sam")
      assertEquals(after, box.text)
      assertEquals(State.LISTENING, speech.state)
      speech.leave()
    }
  }

  @Test
  fun pausesOnAnEditInsideTheWordsHeard() {
    box.type("Note")
    val speech = listening()
    phone.hearing!!.words("call")
    speech.type("Note CALL")
    assertEquals(State.STOPPING, speech.state)
    assertFalse(phone.recording)
    phone.hearing!!.done("call sam")
    assertEquals(State.PAUSED, speech.state)
    assertEquals("Note CALL", box.text)

    speech.toggle()
    phone.hearing!!.words("sam")
    assertEquals("Note CALL sam", box.text)
  }

  @Test
  fun startsAgainAfterATapDuringThePause() {
    val speech = listening()
    phone.hearing!!.words("call the")
    speech.toggle()
    speech.toggle()
    assertEquals(1, phone.started)
    phone.hearing!!.done("Call the bank.")
    assertEquals(State.STARTING, speech.state)
    assertEquals(2, phone.started)
    phone.hearing!!.words("Today")
    assertEquals("Call the bank. Today", box.text)

    // A second tap takes the first one back.
    phone.hearing!!.ready()
    repeat(3) { speech.toggle() }
    phone.hearing!!.done("Today")
    assertEquals(State.PAUSED, speech.state)

    // And nothing records once the box saves or closes.
    for (end in listOf({ speech.finish {} }, { speech.leave() })) {
      speech.toggle()
      phone.hearing!!.ready()
      repeat(2) { speech.toggle() }
      end()
      pass(3000)
      assertFalse(phone.recording)
      assertFalse(speech.active)
    }
  }

  @Test
  fun stopsWhenTheServiceSendsNothing() {
    val speech = listening()
    phone.hearing!!.words("call the bank")
    pass(9000)
    // The level alone says that the service is there.
    phone.hearing!!.alive()
    pass(9000)
    assertEquals(State.LISTENING, speech.state)
    pass(1000)
    assertEquals(State.STOPPED, speech.state)
    assertFalse(phone.recording)
    assertEquals("call the bank", box.text)
  }

  @Test
  fun waitsForTheScreenReaderBeforeItRecords() {
    host.quiet = 1500
    val speech = speech(phone)
    speech.begin()
    pass(1400)
    assertEquals(0, phone.started)
    pass(100)
    assertEquals(1, phone.started)
    speech.leave()

    speech.toggle()
    speech.toggle()
    pass(1500)
    assertEquals(State.IDLE, speech.state)
    assertEquals(1, phone.started)
  }

  @Test
  fun saysThatThePhoneHasNoSpeechService() {
    val speech = speech()
    speech.begin()
    assertEquals(State.NO_SERVICE, speech.state)
    speech.type("call the bank")
    assertEquals(State.IDLE, speech.state)
  }

  @Test
  fun savesTheLastWordsIfTheyComeInTime() {
    val speech = listening()
    phone.hearing!!.words("call the")
    speech.finish { box.save() }
    assertEquals(emptyList<String>(), saved())
    phone.hearing!!.done("call the bank")
    assertEquals(listOf("call the bank"), saved())

    box.open {}
    listening().finish { box.save() }
    val late = phone.hearing!!
    late.words("buy milk")
    pass(1000)
    late.done("buy milk and eggs")
    assertEquals(listOf("call the bank", "buy milk"), saved())
  }

  @Test
  fun stopsRecordingAndStillSavesWhenTheBoxCloses() {
    val speech = listening()
    phone.hearing!!.words("call the bank")
    speech.finish { box.save() }
    speech.leave()
    assertFalse(phone.recording)
    assertEquals(listOf("call the bank"), saved())
  }

  @Test
  fun choosesALanguageThePhoneHas() {
    // Another variant is there, so it listens and offers the person's own.
    phone.languages = Languages(listOf("en-US"), emptyList(), listOf("en-AU"))
    val speech = speech(phone, online)
    speech.begin()
    phone.hearing!!.ready()
    assertEquals("en-US", phone.language)
    assertEquals("en-AU", speech.missing)
    speech.download()
    assertEquals("en-AU", phone.downloaded)
    assertNull(speech.missing)
    assertEquals(State.LISTENING, speech.state)
    speech.leave()

    phone.languages = Languages(listOf("en-US"), listOf("en-AU"), emptyList())
    speech.begin()
    assertEquals(2, phone.started)
    assertNull(speech.missing)
    speech.leave()

    phone.started = 0
    phone.downloaded = null
    phone.languages = Languages(emptyList(), emptyList(), listOf("en-GB", "en-AU"))
    speech.begin()
    assertEquals(State.NOT_DOWNLOADED, speech.state)
    assertEquals("en-AU", speech.missing)
    assertEquals(0, phone.started)
    speech.download()
    assertEquals("en-AU", phone.downloaded)
    assertEquals(State.DOWNLOADING, speech.state)

    phone.languages = Languages(emptyList(), listOf("en_AU"), emptyList())
    speech.begin()
    assertEquals(State.DOWNLOADING, speech.state)

    phone.languages = Languages(listOf("en-US"), emptyList(), listOf("fr-FR"))
    speech.begin()
    assertEquals("en-US", phone.language)
    speech.leave()

    // It can't do the language at all, so the other service is asked for.
    phone.languages = Languages(listOf("fr-FR"), emptyList(), listOf("de-DE"))
    speech.begin()
    assertEquals(State.CONSENT, speech.state)
    speech.agree()
    assertEquals(1, online.started)
  }

  @Test
  fun startsWithoutKnowingTheLanguages() {
    phone.silent = true
    val speech = speech(phone, online)
    speech.begin()
    assertEquals(0, phone.started)
    pass(2000)
    assertEquals(1, phone.started)
    assertEquals("en-AU", phone.language)
    assertEquals(State.STARTING, speech.state)

    // The phone turns out not to have it, so the other service is asked for.
    phone.hearing!!.failed(Failure.LANGUAGE)
    assertFalse(phone.recording)
    assertEquals(State.CONSENT, speech.state)
  }

  @Test
  fun putsTheDraftBeforeWordsSpokenWhileItLoads() {
    box.type("half a thought")
    box.keep()
    slow = true
    box.open {}
    listening()
    phone.hearing!!.words("and")
    slow = false
    while (waiting.isNotEmpty()) waiting.removeFirst()()
    phone.hearing!!.words("and more")
    assertEquals("half a thought\nand more", box.text)
  }

  @Test
  fun offersNoClearWhileTheStoredDraftCannotBeRead() {
    var locked = true
    val sealed = CaptureStore(folder.root, { it }, { if (locked) error("locked") else it }) { clock }
    box.type("half a thought")
    box.keep()
    box = box(sealed)
    val speech = listening()
    phone.hearing!!.words("call the bank")
    speech.leave()
    assertEquals(CaptureBox.Offer.NONE, box.offer)
    locked = false
    box.open {}
    assertEquals("half a thought\ncall the bank", box.text)
  }

  @Test
  fun writesNoMoreThanTheBoxHolds() {
    box.type("a".repeat(CaptureBox.TEXT_MAX - 4))
    listening()
    phone.hearing!!.words("call the bank")
    assertEquals(CaptureBox.TEXT_MAX, box.text.length)
  }

  @Test
  fun drawsUnfinishedWordsAtMostOnceForEachInterval() {
    val speech = listening(redraw = 1000)
    phone.hearing!!.words("call")
    clock += 400
    phone.hearing!!.words("call the")
    assertEquals("call", box.text)
    clock += 600
    phone.hearing!!.words("call the bank")
    assertEquals("call the bank", box.text)
    clock += 100
    phone.hearing!!.words("call the bank now")
    speech.leave()
    assertEquals("call the bank now", box.text)
  }
}
