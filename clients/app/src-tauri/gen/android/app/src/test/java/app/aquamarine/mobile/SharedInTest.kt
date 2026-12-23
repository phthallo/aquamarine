package app.aquamarine.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class SharedInTest {
  @Test
  fun putsAPagesTitleOverItsAddressUnlessTheTextHasIt() {
    assertEquals("Soup\nhttps://a.example/soup", sharedText("https://a.example/soup", "Soup"))
    assertEquals("Soup: https://a.example/soup", sharedText("Soup: https://a.example/soup", "Soup"))
    assertEquals("a thought", sharedText(" a thought ", ""))
    assertEquals("Soup", sharedText("", "Soup"))
  }

  @Test
  fun opensNoFileOfThisAppForAnotherOne() {
    val own = "app.aquamarine.mobile"
    val may = listOf("content" to "com.example.photos", "content" to "10@media", "content" to "${own}er.files")
    val mayNot = listOf("content" to "$own.fileprovider", "content" to "10@$own.fileprovider", "content" to own, "file" to "", "content" to null)
    assertEquals(may, (may + mayNot).filter { (scheme, authority) ->
      runCatching { open(Theirs(scheme, authority, "image/png", "a.png"), null, own, endings) }.isSuccess
    })
  }

  @Test
  fun takesTheShareTypeOnlyWhenTheAppGivesNone() {
    val type = { given: String?, shared: String? -> open(Theirs("content", "photos", given, "a"), shared, "own", endings).type }
    assertEquals("image/png", type("image/png", "image/jpeg"))
    assertEquals("image/jpeg", type(null, "image/jpeg"))
    assertEquals("application/octet-stream", type(null, "image/*"))
  }

  @Test
  fun givesAFileANameWithTheEndingOfItsType() {
    val long = "a".repeat(300)
    val rows = listOf(
      Triple("lease.jpg", "image/jpeg", "lease.jpg"),
      Triple("$long.jpg", "image/jpeg", "a".repeat(196) + ".jpg"),
      Triple("a".repeat(195) + "\uD83D\uDCF7 and more.jpg", "image/jpeg", "a".repeat(195) + ".jpg"),
      Triple("IMG_2041", "image/jpeg", "IMG_2041.jpg"),
      Triple("Plan v1.2", "image/jpeg", "Plan v1.2.jpg"),
      Triple("LEASE.JPG", "image/jpeg", "LEASE.JPG"),
      Triple("notes", "application/octet-stream", "notes"),
      Triple("../a\nb.jpg", "image/jpeg", ".. a b.jpg"),
      Triple("", "image/jpeg", "photo.jpg"),
      Triple(" ", "application/octet-stream", "file")
    )
    for ((said, type, name) in rows) assertEquals(name, fileName(said, type, endings))
  }

  private val endings = object : Endings {
    override fun of(type: String) = mapOf("image/jpeg" to "jpg", "image/png" to "png", "application/octet-stream" to "bin")[type]
    override fun known(ending: String) = ending in setOf("jpg", "png")
  }

  private class Theirs(override val scheme: String?, override val authority: String?, private val type: String?, private val name: String) : TheirFile {
    override fun type() = type
    override fun name() = name
    override fun bytes() = "bytes".byteInputStream()
  }
}
