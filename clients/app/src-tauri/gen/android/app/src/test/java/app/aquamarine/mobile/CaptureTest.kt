package app.aquamarine.mobile

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.security.UnrecoverableKeyException
import javax.crypto.AEADBadTagException
import kotlin.io.encoding.Base64
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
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
  private var keyless = false
  private var unsure = false

  // Stands in for the Keystore, whose cipher rejects a file that was changed.
  private fun seal(plain: ByteArray): ByteArray {
    if (full) throw IOException("no space left")
    return "sealed:".toByteArray() + plain.map { (it.toInt() xor 0x55).toByte() }
  }

  private fun unseal(bytes: ByteArray): ByteArray {
    if (locked) throw IOException("the Keystore is not ready")
    if (keyless) throw KeyLost()
    if (unsure) throw UnrecoverableKeyException()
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

  // Runs what it is given when the test says so.
  private class Later : CaptureWork {
    private val tasks = ArrayDeque<() -> Unit>()
    override fun <T> run(task: () -> T, then: (T) -> Unit) { tasks += { then(task()) } }
    fun finish() { while (tasks.isNotEmpty()) tasks.removeFirst()() }
  }

  // Runs all but the task with this number, which never answers.
  private class Stuck(private val at: Int) : CaptureWork {
    private var next = 0
    override fun <T> run(task: () -> T, then: (T) -> Unit) { if (next++ != at) then(task()) }
  }

  private val delayed = mutableListOf<Pair<Long, () -> Unit>>()
  private fun pass(time: Long) {
    clock += time
    val due = delayed.filter { it.first <= clock }
    delayed -= due.toSet()
    due.forEach { it.second() }
  }

  // The boxes of a new process.
  private var counted = 0
  private val sends = mutableListOf<Long>()
  private fun boxes(copies: CaptureWork = Now, tasks: CaptureWork = Now, store: CaptureStore = store()) =
    CaptureBoxes(store, { clock }, tasks, copies, { time, task -> delayed += clock + time to task }, { sends += it }, { counted++ })

  private val window = {}
  private fun CaptureBoxes.show() = current().apply { open(window) }
  private fun box(copies: CaptureWork = Now) = boxes(copies).show()

  private fun capture(text: String, vararg files: SharedUri) = box().apply {
    share(Shared("", files.toList()))
    type(text)
    save()
  }

  private fun file(name: String, bytes: ByteArray = name.toByteArray()) = file(name, bytes.inputStream())
  private fun file(name: String, bytes: InputStream) = SharedUri("image/*") { Opened(name, "image/jpeg", bytes) }
  private val unreadable = SharedUri("image/*") { throw IOException("the other app is gone") }
  private fun zeros(size: Long) = object : InputStream() {
    private var left = size
    override fun read() = throw UnsupportedOperationException()
    override fun read(b: ByteArray, off: Int, len: Int): Int = if (left == 0L) -1 else minOf(left, len.toLong()).toInt().also { left -= it }
  }
  private fun names(box: CaptureBox) = box.files.map { it.name }
  private fun states(box: CaptureBox) = box.files.map { it.state }

  // The bytes of the first file of the only capture as the page reads them,
  // or null when it is told that it can't have them.
  private fun shared(): ByteArray? {
    val entry = ask("take", home)!!.getJSONArray("entries").getJSONObject(0)
    val file = entry.getJSONArray("files").getJSONObject(0).getString("id")
    val out = ByteArrayOutputStream()
    var at = 0
    while (true) {
      val piece = ask("file", home, "id" to entry.getString("id"), "file" to file, "at" to at++)!!
      if (piece.optBoolean("gone")) return null
      out.write(Base64.decode(piece.getString("data")))
      if (piece.getBoolean("last")) return out.toByteArray()
    }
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
  fun saysWhatALostKeyCostAndThenNothingWaits() {
    signIn(home)
    allow(home)
    capture("Call the bank")
    capture("Buy milk")
    box().apply { share(Shared("half a thought", listOf(file("lease.jpg")))); keep() }
    keyless = true
    assertEquals(emptyList<String>(), sent(written))
    assertEquals("""{"entries":{"acc-1":2},"drafts":[]}""", waiting())
    val answer = ask("take", home)!!
    assertEquals(0, answer.getJSONArray("entries").length())
    assertEquals(2, answer.getInt("lost"))
    assertFalse(answer.getBoolean("token"))
    assertEquals("""{"entries":{},"drafts":[]}""", waiting())
    assertEquals("", box().text)
  }

  @Test
  fun keepsEverythingWhileTheKeyMayComeBackAndSaysWhatItCannotOpen() {
    signIn(home)
    allow(home)
    capture("Call the bank", file("lease.jpg"))
    box().apply { share(Shared("half a thought", listOf(file("plan.jpg")))); keep() }
    unsure = true
    clock += 2 * 24 * 60 * 60 * 1000L
    store().expire()
    val answer = ask("take", home)!!
    assertEquals(0, answer.getInt("lost"))
    val unread = answer.getJSONArray("unread")
    val waiting = ask("waiting", home + ("account" to ""))!!
    assertEquals(0, waiting.getJSONArray("drafts").length())
    assertEquals(ids(waiting.getJSONObject("entries").getJSONArray("acc-1")), ids(unread))
    assertEquals("", box().text)

    unsure = false
    assertEquals("half a thought", box().text)
    assertEquals("""{"entries":{"acc-1":1},"drafts":["acc-1"]}""", waiting())
    assertEquals(0, ask("take", home)!!.getJSONArray("unread").length())
    assertArrayEquals("lease.jpg".toByteArray(), shared())
  }

  @Test
  fun aMissingKeyIsLostOnlyWhereTheKeystoreSaysSo() {
    for (sdk in 24..30) assertFalse(KeyFiles.noKey(sdk) is KeyLost)
    assertTrue(KeyFiles.noKey(31) is KeyLost)
  }

  @Test
  fun dropsWhatBelongsToWorkspacesThePersonLeft() {
    for (who in listOf(home, work, other)) {
      signIn(who)
      capture("note for ${who["account"]}", file("lease.jpg"))
      box().apply { type("draft"); keep() }
    }
    val counts = ask("drop", home, "accounts" to JSONArray(listOf("acc-1")))!!
    assertEquals("""{"acc-2":1}""", counts.toString())
    signIn(work)
    assertEquals("", box().text)
    assertEquals(1, taken(home).size)
    assertEquals(1, taken(other).size)

    ask("forget", home)
    assertEquals(emptyList<File>(), folder.root.listFiles().orEmpty().filter { "acc-1_user-1" in it.name })
    assertEquals(1, taken(other).size)
  }

  @Test
  fun saysWhatWaitsForEachWorkspaceOfOnePerson() {
    for (who in listOf(home, work, other, elsewhere)) {
      signIn(who)
      capture("note for ${who["account"]}", file("lease.jpg"))
    }
    signIn(home)
    capture("another")
    box().apply { type("only words"); keep() }
    signIn(work)
    box().apply { share(Shared("", listOf(file("plan.jpg")))); keep() }
    assertEquals("""{"entries":{"acc-1":2,"acc-2":1},"drafts":["acc-2"]}""", waiting())

    // Taken by the page, but not in a note yet.
    val entries = ask("take", home)!!.getJSONArray("entries")
    assertEquals("""{"entries":{"acc-1":2,"acc-2":1},"drafts":["acc-2"]}""", waiting())
    for (i in 0 until entries.length()) ask("taken", home, "id" to entries.getJSONObject(i).getString("id"))
    assertEquals("""{"entries":{"acc-2":1},"drafts":["acc-2"]}""", waiting())

    ask("forget", home)
    locked = true
    assertThrows(IOException::class.java) { waiting() }
    assertEquals("only that workspace's box is opened", """{"entries":{},"drafts":[]}""", waiting("acc-1"))
  }

  @Test
  fun countsADraftWhoseFileIsStillBeingCopied() {
    signIn(home)
    val copies = Later()
    box(copies).apply { share(Shared("", listOf(file("plan.jpg")))); keep() }
    assertEquals("""{"entries":{},"drafts":["acc-1"]}""", waiting())
  }

  // How many captures wait in each workspace, and the workspaces with unsaved files.
  private fun waiting(account: String = "") = ask("waiting", home + ("account" to account))!!.let { """{"entries":${sorted(it.getJSONObject("entries"))},"drafts":${it.getJSONArray("drafts")}}""" }
  private fun ids(list: JSONArray) = (0 until list.length()).map(list::getString).toSet()
  private fun sorted(ids: JSONObject) = ids.keys().asSequence().sorted().joinToString(",", "{", "}") { "\"$it\":${ids.getJSONArray(it).length()}" }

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
    val slow = Later()
    val box = boxes(tasks = slow).show()
    slow.finish()
    box.type("Call the bank")
    full = true
    box.save()
    assertFalse(box.takesText)
    box.type("Call the bank today")
    slow.finish()
    assertTrue(box.takesText)
    assertEquals("Call the bank", box.text)

    full = false
    box.save()
    slow.finish()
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

  @Test
  fun keepsAShareUntilAWorkspaceIsOpen() {
    signIn(home)
    box().apply { type("half a thought"); keep() }
    signIn(emptyMap())
    val copies = Later()
    val boxes = boxes(copies)
    val box = boxes.show().apply { share(Shared("signed today", listOf(file("lease.jpg")))) }
    assertFalse(box.isEmpty)
    box.close(window)

    var shown = 0
    boxes.claim { shown++ }
    signIn(home)
    boxes.claim { shown++ }
    assertEquals("the file is still being copied", 0, shown)
    copies.finish()
    pass(2000)
    assertEquals(1, shown)
    val signedIn = boxes.show()
    assertEquals("half a thought\n\nsigned today", signedIn.text)
    signedIn.save()
    assertEquals("lease.jpg", String(shared()!!))
    boxes.claim { shown++ }
    assertEquals(1, shown)
  }

  @Test
  fun takesWhatFitsOfWhatWasSharedWithNoWorkspaceOpen() {
    signIn(home)
    box().apply { share(Shared("", List(8) { file("$it.jpg") })) }
    signIn(emptyMap())
    box().apply { share(Shared("", List(3) { file("${it + 8}.jpg") })) }
    signIn(home)
    val box = box()
    assertEquals(List(10) { "$it.jpg" }, names(box))
    assertTrue(box.tooMany)
    assertTrue(box.adopted != null)
    assertEquals(10, files("file").size)
    var shown = 0
    boxes().claim { shown++ }
    assertEquals(0, shown)
  }

  @Test
  fun takesAShareInOnceWhenTheProcessEndsMeanwhile() {
    signIn(home)
    box().apply { type("half a thought"); keep() }
    signIn(emptyMap())
    box().apply { share(Shared("signed today", listOf(file("lease.jpg")))) }
    val draft = files("draft_${CaptureStore.NOBODY}").single()
    val copy = files("file").single()
    val stored = draft.readBytes()

    signIn(home)
    full = true
    assertEquals("half a thought", box().text)
    full = false
    assertEquals("half a thought\n\nsigned today", box().text)

    // As it is when only the first step was done.
    files("file").single().renameTo(copy)
    draft.writeBytes(stored)
    draft.setLastModified(clock)
    val again = box()
    assertEquals("half a thought\n\nsigned today", again.text)
    again.save()
    assertEquals("lease.jpg", String(shared()!!))
  }

  @Test
  fun dropsAShareWithNoWorkspaceOpenWhenClearedOrAfterADay() {
    signIn(emptyMap())
    val day = 24 * 60 * 60 * 1000L
    box().apply { share(Shared("signed today", listOf(file("lease.jpg")))) }
    clock += day - 1000
    assertFalse(box().isEmpty)
    clock += 1000
    assertTrue(box().isEmpty)
    assertEquals(emptyList<File>(), files("file"))

    val box = box().apply { share(Shared("signed today", emptyList())); clear() }
    box.undoClear()
    assertEquals("signed today", box().text)
    box.clear()
    signIn(home)
    assertTrue(box().isEmpty)
  }

  @Test
  fun stopsAskingForAShareThatCannotBeStored() {
    signIn(emptyMap())
    full = true
    val boxes = boxes()
    boxes.show().share(Shared("signed today", emptyList()))
    signIn(home)
    var shown = 0
    boxes.claim { shown++ }
    repeat(100) { pass(2000) }
    assertTrue(delayed.isEmpty())
    full = false
    boxes.claim { shown++ }
    assertEquals(1, shown)
  }

  @Test
  fun saysThatAShareWithNoWorkspaceOpenCouldNotBeStored() {
    full = true
    assertTrue(box().apply { share(Shared("signed today", emptyList())) }.failed)
  }

  @Test
  fun savesNothingForAWorkspaceThatIsGone() {
    signIn(home)
    val store = store()
    val box = boxes(store = store).show().apply { type("Call the bank") }
    store.answer(JSONObject(home + ("do" to "forget")))
    box.save()
    box.keep()
    assertTrue(box.failed)
    assertEquals(emptyList<File>(), folder.root.listFiles().orEmpty().filter { "acc-1" in it.name })
  }

  @Test
  fun givesThePageASharedFileWithoutItsKeyUntilItIsInANote() {
    signIn(home)
    val photo = ByteArray(2 * SealedFile.BLOCK + 10) { (it % 251).toByte() }
    capture("signed today", file("lease.jpg", photo))
    val entry = ask("take", home)!!.getJSONArray("entries").getJSONObject(0)
    assertEquals("signed today", entry.getString("text"))
    val listed = entry.getJSONArray("files").getJSONObject(0)
    assertEquals(setOf("id", "name", "type", "size"), listed.keys().asSequence().toSet())
    assertEquals("lease.jpg", listed.getString("name"))
    assertArrayEquals(photo, shared())

    ask("taken", emptyMap(), "id" to entry.getString("id"))
    assertEquals(emptyList<File>(), files("file"))
  }

  @Test
  fun givesNoFileThatIsNotAsItWasStored() {
    signIn(home)
    val block = SealedFile.BLOCK + 16
    capture("signed today", file("lease.jpg", ByteArray(2 * SealedFile.BLOCK) { it.toByte() }))
    val copy = files("file").single()
    val stored = copy.readBytes()
    val damaged = mapOf(
      "changed" to stored.clone().also { it[block + 3] = (it[block + 3] + 1).toByte() },
      "cut off" to stored.copyOf(block),
      "in another order" to stored.copyOfRange(block, 2 * block) + stored.copyOf(block)
    )
    for ((how, bytes) in damaged) {
      copy.writeBytes(bytes)
      assertNull(how, shared())
    }
    copy.delete()
    assertNull(shared())
  }

  @Test
  fun leavesOutAFileThatIsTooLargeOrCannotBeRead() {
    signIn(home)
    val box = box().apply { share(Shared("", listOf(file("film.mp4", zeros(Long.MAX_VALUE)), unreadable))) }
    assertEquals(listOf(FileState.TOO_LARGE, FileState.FAILED), states(box))
    assertEquals(2, box.notAdded)
    assertFalse(box.canSave)
    assertEquals(emptyList<File>(), files("file"))

    box.share(Shared("", listOf(file("lease.jpg"))))
    box.save()
    assertEquals("lease.jpg", String(shared()!!))
  }

  @Test
  fun saysWhenItIsTheOtherFilesOrThePhoneThatLeaveNoRoom() {
    signIn(home)
    val large = CaptureBox.FILE_MAX
    val box = box().apply { share(Shared("", List(4) { file("$it.mp4", zeros(large)) } + file("4.jpg"))) }
    assertEquals(List(4) { FileState.READY } + FileState.NO_ROOM, states(box))
    box.remove(box.files.first())
    box.share(Shared("", listOf(file("5.jpg"))))
    assertEquals(FileState.READY, states(box).last())

    // Undo can bring back a file that was removed while the next ones are copied.
    box.clear()
    val removes = object : InputStream() {
      override fun read(): Int = -1.also { box.remove(box.files.first()) }
      override fun read(b: ByteArray, off: Int, len: Int) = read()
    }
    box.share(Shared("", List(4) { file("$it.mp4", zeros(large)) } + file("4.jpg", removes) + file("5.jpg")))
    box.undoRemove()
    assertEquals(List(4) { FileState.READY }, states(box).take(4))
    assertEquals(FileState.NO_ROOM, states(box).last())

    // Nothing can be written in a folder that is a file.
    val noDisk = CaptureStore(File(folder.newFile("disk"), "captures"), ::seal, ::unseal) { clock }
    val none = boxes(store = noDisk).show().apply { share(Shared("", listOf(file("lease.jpg")))) }
    assertEquals(listOf(FileState.PHONE_FULL), states(none))
    assertEquals(1, none.notAdded)
  }

  @Test
  fun takesTenFiles() {
    signIn(home)
    val box = box().apply { share(Shared("", List(9) { file("$it.jpg") })) }
    assertFalse(box.tooMany)
    assertTrue(box.hasRoom())
    box.share(Shared("", listOf(file("9.jpg"), file("10.jpg"))))
    assertTrue(box.tooMany)
    assertEquals(List(10) { "$it.jpg" }, names(box))
    box.type("Signed")
    assertFalse(box.tooMany)
    assertFalse(box.hasRoom())
    assertTrue(box.tooMany)
  }

  @Test
  fun savesOnceItsFilesAreCopied() {
    signIn(home)
    val copies = Later()
    val box = box(copies).apply { share(Shared("signed today", listOf(file("lease.jpg")))) }
    assertEquals(listOf(FileState.COPYING), states(box))
    box.save()
    assertTrue(box.saving)
    assertEquals(0, store().waiting())
    copies.finish()
    assertTrue(box.saved != null)
    assertEquals("lease.jpg", String(shared()!!))
  }

  @Test
  fun showsWhatIsMissingInsteadOfSavingWithoutIt() {
    signIn(home)
    val copies = Later()
    val box = box(copies).apply { share(Shared("signed today", listOf(unreadable))) }
    box.save()
    copies.finish()
    assertNull(box.saved)
    assertEquals(listOf(FileState.FAILED), states(box))
    box.save()
    assertEquals(listOf("signed today"), taken(home))
  }

  @Test
  fun keepsAShareThatComesWhileASaveWaits() {
    signIn(home)
    val copies = Later()
    val box = box(copies).apply { share(Shared("signed today", listOf(unreadable))); save() }
    box.share(Shared("https://a.example", emptyList()))
    box.share(Shared("https://b.example", emptyList()))
    copies.finish()
    assertEquals("the save failed", "signed today\n\nhttps://a.example\n\nhttps://b.example", box.text)
    assertEquals(1, box.notAdded)
    box.clear()

    box.share(Shared("signed today", listOf(file("lease.jpg"))))
    box.save()
    box.share(Shared("https://a.example", emptyList()))
    assertEquals("the process ended", "signed today\n\nhttps://a.example", box().text)
    copies.finish()
    assertEquals(listOf("signed today"), taken(home))
    assertEquals("https://a.example", box.text)
    assertEquals("https://a.example", box().text)
  }

  @Test
  fun keepsAFileThatWasStillCopiedWhenTheBoxClosed() {
    signIn(home)
    val copies = Later()
    box(copies).apply { share(Shared("signed today", listOf(file("lease.jpg")))) }.close(window)
    copies.finish()
    assertEquals(listOf("lease.jpg"), names(box()))
  }

  @Test
  fun showsWhatIsStillCopiedInTheNextWindow() {
    signIn(home)
    val copies = Later()
    val boxes = boxes(copies)
    boxes.show().apply { share(Shared("signed today", listOf(file("lease.jpg")))) }.close(window)
    val next = boxes.show()
    assertEquals(listOf(FileState.COPYING), states(next))
    next.save()
    copies.finish()
    assertEquals("lease.jpg", String(shared()!!))
  }

  @Test
  fun savesOnceWhenTheWindowClosesDuringTheSave() {
    signIn(home)
    val copies = Later()
    val boxes = boxes(copies)
    boxes.show().apply { share(Shared("signed today", listOf(file("lease.jpg")))); save() }.close(window)
    val next = boxes.show()
    assertTrue(next.saving)
    next.save()
    next.close(window)
    copies.finish()
    assertEquals(1, counted)
    assertEquals(listOf("signed today"), taken(home))
    assertTrue(boxes.show().isEmpty)
  }

  @Test
  fun showsNextTimeWhatWasNotAddedAfterTheWindowClosed() {
    signIn(home)
    val copies = Later()
    box(copies).apply { share(Shared("signed today", listOf(unreadable))) }.close(window)
    // The process ends before the copy does.
    val next = box().apply { assertEquals(1, notAdded) }
    assertEquals(listOf(FileState.FAILED), states(next))
    next.clear()

    val boxes = boxes(copies)
    boxes.show().apply { share(Shared("", listOf(unreadable))) }.close(window)
    copies.finish()
    assertEquals(1, boxes.show().notAdded)
  }

  @Test
  fun givesUpOnAnAppThatNeverAnswers() {
    // It never opens the first file, or never gives its bytes.
    for (task in listOf(0, 2)) {
      signIn(home)
      val box = box(Stuck(task)).apply { share(Shared("", listOf(file("1.jpg"), file("2.jpg")))) }
      assertEquals(FileState.COPYING, states(box).first())
      pass(CaptureBox.PATIENCE)
      assertEquals(listOf(FileState.FAILED, FileState.READY), states(box))
      box.save()
      assertTrue(box.saved != null)
    }
  }

  @Test
  fun putsARemovedFileBackUntilSomethingElseIsDone() {
    signIn(home)
    val box = box().apply { share(Shared("", listOf(file("1.jpg"), file("2.jpg")))) }
    box.remove(box.files.first())
    assertEquals(CaptureBox.Offer.UNDO_REMOVE, box.offer)
    box.undoRemove()
    assertEquals(listOf("1.jpg", "2.jpg"), names(box))

    box.remove(box.files.first())
    box.type("signed today")
    assertEquals(CaptureBox.Offer.NONE, box.offer)
    assertEquals(1, files("file").size)
    assertEquals(listOf("2.jpg"), names(box()))
  }

  @Test
  fun bringsFilesBackWithClearedOrSavedText() {
    signIn(home)
    val box = box().apply { share(Shared("signed today", listOf(file("lease.jpg")))) }
    box.clear()
    assertTrue(box().files.isEmpty())
    box.undoClear()
    assertEquals(listOf("lease.jpg"), names(box()))

    box.save()
    clock += CaptureBox.SETTLE
    box.undo()
    assertEquals(listOf("lease.jpg"), names(box))
    box.save()
    assertEquals("lease.jpg", String(shared()!!))
  }

  @Test
  fun deletesTheFilesOfClearedTextAfterADay() {
    signIn(home)
    capture("kept", file("kept.jpg"))
    box().apply { share(Shared("", listOf(file("lease.jpg")))); clear() }
    clock += 24 * 60 * 60 * 1000L
    signIn(home)
    assertEquals("kept.jpg", String(shared()!!))
    assertEquals(1, files("file").size)
  }

  @Test
  fun addsAShareToTheDraftAndStartsAgainAfterASave() {
    signIn(home)
    box().apply { type("Call the bank"); keep() }
    val box = box().apply { share(Shared("https://a.example", emptyList())) }
    assertEquals("Call the bank\n\nhttps://a.example", box.text)
    box.save()
    box.share(Shared("signed today", listOf(unreadable, file("lease.jpg"))))
    assertNull(box.saved)
    assertEquals("signed today", box.text)
    assertEquals(listOf(FileState.FAILED, FileState.READY), states(box))
    assertEquals(1, box.notAdded)
    assertEquals(1, store().waiting())
  }

  // Sending without the app -------------------------------------------------

  private val written = Answer(201, JSONObject("""{"written":true}"""))
  private val takenByTheApp = Answer(200, JSONObject("""{"written":false}"""))

  private fun allow(who: Map<String, String>, token: String = "tok-1") = ask("token", who, "token" to token)

  // One round, on a phone where no box is open. Answers what was sent.
  private fun sent(answer: Answer?, store: CaptureStore = store()): List<String> {
    val texts = mutableListOf<String>()
    CaptureSend.sendAll(store) {
      texts += it.body.getString("text")
      answer
    }
    return texts
  }

  private fun entry(who: Map<String, String> = home) = ask("take", who)!!.getJSONArray("entries").getJSONObject(0)

  @Test
  fun sendsACaptureOnlyOnceUndoIsOver() {
    signIn(home)
    allow(home)
    val phone = store()
    val box = boxes(store = phone).show()
    box.type("Buy milk")
    box.save()
    assertEquals(emptyList<String>(), sent(written, phone))
    assertTrue("a later round has to send it", CaptureSend.sendAll(phone) { written })
    clock += CaptureBox.SETTLE
    box.undo()
    assertEquals("Buy milk", box.text)
    assertFalse(CaptureSend.sendAll(phone) { written })

    box.save()
    box.open(window)
    assertEquals(listOf("Buy milk"), sent(written, phone))
    box.type("Buy bread")
    box.save()
    box.close(window)
    assertEquals(listOf("Buy bread"), sent(written, phone))
    assertEquals(listOf(CaptureBox.LATEST, CaptureBox.LATEST, 0L, CaptureBox.LATEST, 0L), sends)
  }

  @Test
  fun sendsWhatWasStillBeingSavedWhenUndoEnded() {
    signIn(home)
    allow(home)
    val phone = store()
    val ends = listOf<(CaptureBox) -> Unit>({ it.share(Shared("https://a.example", emptyList())) }, { it.close(window) })
    for (end in ends) {
      val slow = Later()
      val box = boxes(tasks = slow, store = phone).show()
      slow.finish()
      box.type("Buy milk")
      box.save()
      end(box)
      slow.finish()
      assertEquals(listOf("Buy milk"), sent(written, phone))
    }
  }

  @Test
  fun leavesACaptureWithFilesToThePage() {
    signIn(home)
    allow(home)
    val box = capture("signed today", file("lease.jpg"))
    assertFalse(box.sends)
    clock += 1000
    assertTrue(capture("Buy milk").sends)
    assertEquals(listOf("Buy milk"), sent(written))
    assertFalse("nothing is left to send", CaptureSend.sendAll(store()) { written })
    assertFalse(entry().has("sent"))
    assertEquals("lease.jpg", String(shared()!!))
  }

  // The server's limit is in characters (runs.rs `PROMPT_LIMIT`).
  @Test
  fun saysThatTheAiReadsTextWithinTheServersLimit() {
    signIn(home)
    val emoji = "\uD83C\uDF4B"
    assertTrue(capture(emoji.repeat(8000)).read)
    clock += 1000
    assertFalse(capture(emoji.repeat(8001)).read)
  }

  @Test
  fun tellsTheServerWhenAnyOfTheTextWasShared() {
    val link = Shared("https://a.example", emptyList())
    val texts = listOf<Pair<Boolean, () -> CaptureBox>>(
      false to { box().apply { type("Buy milk") } },
      true to { box().apply { share(link); type("Read $text") } },
      // From the stored draft, in a box of a new process.
      true to { box().share(link); box() },
      // Shared before a workspace was open.
      true to { signIn(emptyMap()); box().share(link); signIn(home); allow(home); box() },
      true to { box().apply { share(link); clear(); undoClear() } },
      false to { box().apply { share(link); type(""); type("Buy milk") } }
    )
    signIn(home)
    allow(home)
    for ((i, case) in texts.withIndex()) {
      case.second().save()
      val said = mutableListOf<Boolean>()
      CaptureSend.sendAll(store()) {
        said += it.body.getBoolean("shared")
        written
      }
      assertEquals("case $i", listOf(case.first), said)
    }
  }

  @Test
  fun marksACaptureAsSentBeforeTheRequestLeaves() {
    signIn(home)
    allow(home)
    capture("Call the bank")
    val again = CaptureSend.sendAll(store()) {
      assertEquals("https://a.example", it.session.server)
      assertEquals("tok-1", it.session.token)
      assertEquals("acc-1", it.session.account)
      val body = it.body
      assertEquals("""["Call the bank","2023-11-14T22:13:20.000Z",true]""", JSONArray(listOf(body["text"], body["written_at"], body["read"])).toString())
      // The page asks while the request is under way.
      assertTrue(entry().getBoolean("sent"))
      assertEquals(it.id, entry().getString("id"))
      null
    }
    assertTrue(again)
    assertEquals(1, store().waiting())
    assertEquals(listOf("Call the bank"), sent(written))
  }

  @Test
  fun keepsWhatTheServerWroteUntilThePageHasSeenIt() {
    signIn(home)
    allow(home)
    capture("Call the bank")
    sent(written)
    assertEquals(0, store().waiting())
    assertTrue(store().holds())
    assertEquals(emptyList<String>(), sent(written))
    assertTrue(entry().getBoolean("sent"))
    ask("taken", emptyMap(), "id" to entry().getString("id"))
    assertFalse(store().holds())

    capture("Buy milk")
    sent(written)
    clock += 30 * 24 * 60 * 60 * 1000L
    signIn(home)
    assertFalse(store().holds())
  }

  @Test
  fun neverSendsWhatOnlyThePageWrites() {
    signIn(home)
    allow(home)
    capture("handed over unsent")
    assertFalse(entry().has("sent"))
    assertEquals(emptyList<String>(), sent(written))

    ask("taken", emptyMap(), "id" to entry().getString("id"))
    capture("taken by the app")
    assertEquals(listOf("taken by the app"), sent(takenByTheApp))
    assertEquals(emptyList<String>(), sent(written))
    assertEquals(1, store().waiting())
  }

  @Test
  fun triesTheOthersWhenOneIsRefusedOrDamaged() {
    signIn(home)
    allow(home)
    capture("damaged")
    files("note").single().writeText("damaged")
    for (text in listOf("first", "second")) {
      clock += 1000
      capture(text)
    }
    val both = listOf("first", "second")
    for ((status, again) in listOf(500 to true, 408 to true, 422 to false)) {
      assertEquals(both, sent(Answer(status, null)))
      assertEquals(again, CaptureSend.sendAll(store()) { Answer(status, null) })
    }
    assertEquals(3, store().waiting())
  }

  @Test
  fun sendsTheOtherWorkspacesWhenOneHasHadTooMany() {
    for (who in listOf(home, work)) {
      signIn(who)
      allow(who)
      for (text in listOf("first", "second")) {
        clock += 1000
        capture("$text for ${who["account"]}")
      }
    }
    val texts = mutableListOf<String>()
    val again = CaptureSend.sendAll(store()) {
      texts += it.body.getString("text")
      if (it.session.account == "acc-1") Answer(429, null) else written
    }
    assertTrue(again)
    assertEquals(listOf("first for acc-1", "first for acc-2", "second for acc-2"), texts)
  }

  @Test
  fun triesAgainLaterWhenTheKeystoreIsNotReady() {
    signIn(home)
    allow(home)
    capture("Call the bank")
    locked = true
    assertTrue(CaptureSend.sendAll(store()) { written })
    locked = false
    assertEquals(listOf("Call the bank"), sent(written))
  }

  @Test
  fun keepsTheProvidersNameUntilThePageKnowsIt() {
    ask("target", home, "reader" to "Anthropic")
    signIn(home)
    assertEquals("Anthropic", store().target()!!.reader)
    signIn(work)
    assertEquals("", store().target()!!.reader)
    ask("target", work, "reader" to "Anthropic")
    ask("target", work, "reader" to "")
    assertEquals("", store().target()!!.reader)
  }

  @Test
  fun leavesACaptureToThePageOnlyWhenItSurelyNeverLeft() {
    signIn(home)
    allow(home)
    capture("Call the bank")
    val phone = store()
    val unsent = { during: () -> Unit ->
      CaptureSend.sendAll(phone) {
        during()
        phone.unsent(it)
        null
      }
    }
    val given = { phone.answer(JSONObject(home + ("do" to "take")))!!.getJSONArray("entries").getJSONObject(0) }

    assertTrue(unsent {})
    assertEquals(1, files("note").size)
    unsent { assertTrue(given().getBoolean("sent")) }
    assertTrue("the page may write it", given().getBoolean("sent"))
    unsent {}
    assertTrue("an earlier request may have left", given().getBoolean("sent"))
  }

  @Test
  fun forgetsATokenTheServerRefusesAndKeepsTheCapture() {
    signIn(home)
    capture("Call the bank")
    for (status in listOf(401, 403)) {
      allow(home)
      assertEquals(listOf("Call the bank"), sent(Answer(status, null)))
      assertFalse(ask("take", home)!!.getBoolean("token"))
      assertEquals(1, store().waiting())
    }

    allow(home, "old")
    CaptureSend.sendAll(store()) {
      allow(home, "new")
      Answer(401, null)
    }
    CaptureSend.sendAll(store()) {
      assertEquals("new", it.session.token)
      written
    }
    assertEquals(0, store().waiting())
  }

  @Test
  fun holdsATokenOnlyForAnOpenUnencryptedWorkspace() {
    val ends = mapOf<String, () -> Unit>(
      "signed out" to { signIn(emptyMap()) },
      "encrypted" to { ask("target", home, "encrypted" to true) },
      "forgotten" to { ask("forget", home) },
      "left" to { ask("drop", home, "accounts" to JSONArray(listOf("acc-2"))) }
    )
    for ((name, end) in ends) {
      signIn(home)
      allow(home)
      assertTrue(name, ask("take", home)!!.getBoolean("token"))
      end()
      assertFalse(name, store().sends())
    }
    signIn(work)
    allow(home)
    assertTrue("another workspace is open", store().sends())
    ask("forget", home)

    ask("target", home, "encrypted" to true)
    allow(home)
    val plain = home + ("server" to "http://a.example")
    allow(plain)
    assertFalse(store().sends())
  }

  // An encrypted workspace whose AI provider the person agreed to.
  private val agreed = JSONObject("""{"host":"api.example","terms":3}""")
  private fun signInEncrypted(reads: Any = agreed) = ask("target", home, "encrypted" to true, "reads" to reads)
  private val yes = Answer(200, JSONObject("""{"reads":true}"""))
  private val reading = Answer(201, JSONObject("""{"written":false,"reading":true}"""))

  // One round, with the requests it made.
  private fun round(check: Answer?, answer: Answer? = reading): Pair<List<Unsent>, Boolean> {
    val posts = mutableListOf<Unsent>()
    val again = CaptureSend.sendAll(store()) {
      posts += it
      if (it.path == "/journal/check") check else answer
    }
    return posts to again
  }

  @Test
  fun asksWhoReadsAnEncryptedWorkspacesTextBeforeItSendsAny() {
    signInEncrypted()
    allow(home)
    capture("Call the bank")
    clock += 60_000
    capture("Buy milk")

    val (posts, again) = round(yes)
    assertEquals(listOf("/journal/check", "/journal", "/journal"), posts.map { it.path })
    assertEquals(agreed.toString(), posts[0].body.toString())
    for (post in posts.drop(1)) assertEquals("api.example" to 3, post.body.getString("host") to post.body.getInt("terms"))
    assertFalse(again)

    // The app writes them, once it has asked the server, and they never go again.
    assertEquals(emptyList<Unsent>(), round(yes).first)
    assertEquals(2, store().waiting())
    assertTrue(entry().getBoolean("sent"))
  }

  @Test
  fun keepsAnEncryptedWorkspacesTextOnThePhoneWithoutAYes() {
    val answers = listOf(
      Answer(200, JSONObject("""{"reads":false}""")) to false,
      Answer(404, null) to false,
      Answer(503, null) to true,
      null to true,
      Answer(401, null) to false
    )
    signInEncrypted()
    capture("Call the bank")
    for ((answer, again) in answers) {
      allow(home)
      val (posts, later) = round(answer)
      assertEquals(listOf("/journal/check"), posts.map { it.path })
      assertEquals("${answer?.status}", again, later)
      assertEquals(1, files("note").size)
    }
    assertFalse("the server refused the token", store().sends())
  }

  @Test
  fun leavesTextTooLongForTheAiOfAnEncryptedWorkspaceToTheApp() {
    signInEncrypted()
    allow(home)
    assertFalse(capture("a".repeat(8001)).sends)
    assertEquals(emptyList<Unsent>(), round(yes).first)
    assertEquals(1, files("note").size)
  }

  @Test
  fun asksAgainWhenTheConsentChangesDuringARound() {
    signInEncrypted()
    allow(home)
    capture("Call the bank")
    val hosts = mutableListOf<String>()
    CaptureSend.sendAll(store()) {
      hosts += "${it.path} ${it.body.getString("host")}"
      if (hosts.size == 1) signInEncrypted(JSONObject("""{"host":"other.example","terms":3}"""))
      if (it.id == null) yes else reading
    }
    assertEquals(listOf("/journal/check api.example", "/journal/check other.example", "/journal other.example"), hosts)
  }

  @Test
  fun deletesTheTokenOfAnEncryptedWorkspaceWithItsConsent() {
    val ends = mapOf<String, () -> Unit>(
      "no longer agreed" to { signInEncrypted(JSONObject.NULL) },
      "signed out" to { signIn(emptyMap()) },
      "forgotten" to { ask("forget", home) }
    )
    for ((name, end) in ends) {
      signInEncrypted()
      allow(home)
      // The page doesn't know its settings yet.
      ask("target", home, "encrypted" to true)
      assertEquals(name, 1, files("token").size)
      end()
      assertEquals(name, 0, files("token").size + files("reads").size)
    }

    signInEncrypted()
    allow(home)
    signIn(home)
    assertEquals("decrypted", 1, files("token").size)
    assertEquals(0, files("reads").size)
  }
}
