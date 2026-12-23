package app.aquamarine.mobile

import java.io.File
import java.io.IOException
import javax.crypto.AEADBadTagException
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

// The capture box and its store together: what the person does in the box, and
// what the page then gets (test/android_capture.test.ts has the page's side).
class CaptureTest {
  @get:Rule val folder = TemporaryFolder()

  private var clock = 1_700_000_000_000L
  private var full = false
  private var locked = false

  // Stands in for the Keystore, whose cipher rejects a file that was changed.
  private fun seal(plain: ByteArray): ByteArray {
    if (full) throw IOException("no space left")
    return "sealed:".toByteArray() + plain.map { (it.toInt() xor 0x55).toByte() }
  }

  private fun unseal(bytes: ByteArray): ByteArray {
    if (locked) throw IOException("the Keystore is not ready")
    if (!String(bytes).startsWith("sealed:")) throw AEADBadTagException()
    return bytes.drop(7).map { (it.toInt() xor 0x55).toByte() }.toByteArray()
  }

  private fun store() = CaptureStore(folder.root, ::seal, ::unseal) { clock }

  private object Now : CaptureWork {
    override fun <T> run(task: () -> T, then: (T) -> Unit) = then(task())
  }

  private val home = mapOf("server" to "https://a.example", "account" to "acc-1", "user" to "user-1")
  private val work = home + ("account" to "acc-2")
  private val other = home + ("user" to "user-2")
  private val elsewhere = home + ("server" to "https://b.example")

  private fun ask(what: String, who: Map<String, String>, vararg more: Pair<String, Any>) =
    store().answer(JSONObject(who + more.toMap() + ("do" to what)))

  private fun signIn(who: Map<String, String>) = ask("target", who)

  private fun box() = CaptureBox(store(), { clock }, Now) {}.apply { open() }

  private fun capture(text: String) = box().apply {
    type(text)
    save()
  }

  private fun taken(who: Map<String, String>): List<String> {
    val entries = ask("take", who)!!.getJSONArray("entries")
    return (0 until entries.length()).map { entries.getJSONObject(it).getString("text") }
  }

  private fun files(kind: String) = folder.root.listFiles().orEmpty().filter { it.name.startsWith(kind) }

  @Test
  fun givesACaptureOnlyToTheWorkspaceItWasWrittenFor() {
    signIn(home)
    capture("Call the bank")
    signIn(work)
    capture("Order the badges")

    for (stranger in listOf(other, elsewhere)) assertEquals(emptyList<String>(), taken(stranger))
    assertEquals(listOf("Order the badges"), taken(work))
    assertEquals(listOf("Call the bank"), taken(home))
  }

  @Test
  fun keepsACaptureUntilThePageHasItInANote() {
    signIn(home)
    capture("first")
    clock += 60_000
    capture("second")
    assertEquals(2, store().waiting())

    val entries = ask("take", home)!!.getJSONArray("entries")
    val first = entries.getJSONObject(0)
    assertEquals("first", first.getString("text"))
    assertEquals(clock - 60_000, first.getLong("written_at"))
    assertFalse(first.getBoolean("again"))
    ask("taken", emptyMap(), "id" to first.getString("id"))
    assertEquals(1, store().waiting())

    val left = ask("take", home)!!.getJSONArray("entries")
    assertEquals(1, left.length())
    assertEquals("second", left.getJSONObject(0).getString("text"))
    assertTrue(left.getJSONObject(0).getBoolean("again"))
  }

  @Test
  fun dropsADamagedFileAndKeepsOneItCannotOpenYet() {
    signIn(home)
    capture("lost")
    files("note").single().writeText("damaged")
    capture("kept")

    locked = true
    assertEquals(0, ask("take", home)!!.getJSONArray("entries").length())
    locked = false
    val answer = ask("take", home)!!
    assertEquals("kept", answer.getJSONArray("entries").getJSONObject(0).getString("text"))
    assertEquals(1, store().waiting())
  }

  @Test
  fun saysHowManyCapturesWereDamaged() {
    signIn(home)
    capture("lost")
    files("note").single().writeText("damaged")
    assertEquals(1, ask("take", home)!!.getInt("lost"))
    assertEquals(0, ask("take", home)!!.getInt("lost"))
  }

  @Test
  fun dropsWhatBelongsToWorkspacesThePersonLeft() {
    for (who in listOf(home, work, other)) {
      signIn(who)
      capture("note for ${who["account"]}")
      box().apply { type("draft"); keep() }
    }
    val counts = ask("drop", home, "accounts" to JSONArray(listOf("acc-1")))!!
    assertEquals("""{"acc-2":1}""", counts.toString())
    signIn(work)
    assertEquals("", box().text)
    assertEquals(1, taken(home).size)
    assertEquals(1, taken(other).size)

    ask("forget", home)
    assertEquals(emptyList<File>(), folder.root.listFiles().orEmpty().filter { "acc-1" in it.name })
  }

  @Test
  fun keepsTheDraftForItsOwnPerson() {
    signIn(home)
    box().apply { type("half a thought"); keep() }
    signIn(other)
    assertEquals("", box().text)
    signIn(home)
    val again = box()
    assertEquals("half a thought", again.text)
    assertEquals(CaptureBox.Offer.CLEAR, again.offer)
  }

  @Test
  fun offersClearedTextForADayOrUntilTheNextSave() {
    signIn(home)
    val clear = { text: String -> box().apply { type(text); clear() } }
    clear("first")
    assertEquals(CaptureBox.Offer.UNDO_CLEAR, box().offer)
    box().apply { undoClear() }
    assertEquals("first", box().text)

    clear("second")
    clock += 24 * 60 * 60 * 1000L - 1000
    assertEquals(CaptureBox.Offer.UNDO_CLEAR, box().offer)
    clock += 1000
    assertEquals(CaptureBox.Offer.NONE, box().offer)

    clear("third")
    capture("a note")
    assertEquals(CaptureBox.Offer.NONE, box().offer)
  }

  @Test
  fun undoReturnsTheTextUntilThePageHasIt() {
    signIn(home)
    val box = capture("Buy milk")
    assertEquals("", box.text)
    box.undo()
    assertTrue("a second tap on Save must not undo", box.saved != null)
    assertFalse(box.takesTaps)
    clock += CaptureBox.SETTLE
    box.undo()
    assertEquals("Buy milk", box.text)
    assertNull(box.saved)
    assertEquals(0, store().waiting())
    assertEquals("Buy milk", box().text)

    box.save()
    clock += CaptureBox.SETTLE
    assertEquals(listOf("Buy milk"), taken(home))
    box.undo()
    assertFalse(box.canUndo)
    assertTrue(box.saved != null)
    assertEquals("", box().text)
  }

  @Test
  fun keepsTheTextWhenItCannotBeStored() {
    signIn(home)
    val box = box().apply { type("important") }
    full = true
    box.save()
    assertTrue(box.failed)
    assertEquals("important", box.text)
    full = false
    box.save()
    assertEquals(listOf("important"), taken(home))
  }

  @Test
  fun takesNoMoreTextWhileItSaves() {
    signIn(home)
    val later = ArrayDeque<() -> Unit>()
    val slow = object : CaptureWork {
      override fun <T> run(task: () -> T, then: (T) -> Unit) {
        later += { then(task()) }
      }
    }
    val box = CaptureBox(store(), { clock }, slow) {}
    fun finish() { while (later.isNotEmpty()) later.removeFirst()() }
    box.open()
    finish()
    box.type("Call the bank")
    full = true
    box.save()
    assertFalse(box.takesText)
    box.type("Call the bank today")
    finish()
    assertTrue(box.takesText)
    assertEquals("Call the bank", box.text)

    full = false
    box.save()
    finish()
    assertEquals(listOf("Call the bank"), taken(home))
  }

  @Test
  fun writesNothingOverADraftItCannotReadYet() {
    signIn(home)
    box().apply { type("half a thought"); keep() }

    locked = true
    val box = box().apply { type("and more"); keep() }
    assertEquals("and more", box.text)
    locked = false
    box.keep()
    assertEquals("half a thought\nand more", box.text)
    assertEquals("half a thought\nand more", box().text)

    locked = true
    capture("Buy milk")
    locked = false
    assertEquals("half a thought\nand more", box().text)
    assertEquals(listOf("Buy milk"), taken(home))
  }

  @Test
  fun startsAgainOverADraftThatCanNeverBeRead() {
    signIn(home)
    box().apply { type("half a thought"); keep() }
    files("draft").single().writeText("damaged")
    box().apply { type("a new one"); keep() }
    assertEquals("a new one", box().text)
  }

  @Test
  fun writesForNoWorkspaceOnceItsOwnIsGone() {
    val removals = listOf<() -> Unit>(
      { ask("forget", home) },
      { ask("drop", home, "accounts" to JSONArray(listOf("acc-2"))) }
    )
    for (remove in removals) {
      ask("target", home, "eink" to true)
      remove()
      val target = store().target()!!
      assertNull(target.key)
      assertTrue(target.signedIn)
      assertTrue(target.eink)
    }
    signIn(work)
    removals.forEach { it() }
    ask("forget", elsewhere)
    assertTrue(store().target()!!.key != null)
  }

  @Test
  fun takesNoTextWhileSignedOut() {
    assertNull(box().target)
    signIn(emptyMap())
    val box = capture("nobody's")
    assertNull(box.target!!.key)
    assertNull(box.saved)
    assertEquals(0, store().waiting())
  }
}
