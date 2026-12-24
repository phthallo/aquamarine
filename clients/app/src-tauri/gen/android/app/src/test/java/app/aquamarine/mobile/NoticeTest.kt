package app.aquamarine.mobile

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NoticeTest {
  private val id = "0f8fad5b-d9cb-469f-a165-70867728950e"
  private val account = "7c9e6679-7425-40de-944b-e07fc1f90ae7"

  private fun sent(vararg over: Pair<String, Any?>): String {
    val json = JSONObject().put("id", id).put("title", "Call the dentist").put("body", "Starts at 20:00").put("path", "/$account/tasks/$id")
    for ((key, value) in over) json.put(key, value ?: JSONObject.NULL)
    return json.toString()
  }

  @Test
  fun keepsTheServersPathsAndPicksTheirChannel() {
    val channels = mapOf(
      "/$account/tasks/$id" to "reminders",
      "/$account/today" to "reminders",
      "/$account/settings/ai?workflow=$id" to "reviews",
      "/$account/settings/ai?workflow=$id&run=$account" to "reviews",
      "/$account/activity" to "reviews"
    )
    for ((path, channel) in channels) {
      val notice = Notice.parse(sent("path" to path))!!
      assertEquals(path, notice.path)
      assertEquals(account, notice.account)
      assertEquals(channel, notice.channel)
    }
  }

  @Test
  fun showsADigestWhichHasNoPath() {
    val notice = Notice.parse(sent("path" to null))!!
    assertNull(notice.path)
    assertNull(notice.account)
    assertEquals("reviews", notice.channel)
  }

  @Test
  fun dropsAPathThatIsNotTheApps() {
    val hostile = listOf(
      "https://example.com", "//example.com", "javascript:alert(1)", "intent://x#Intent;end", "/$account/settings", "/$account/tasks/../settings",
      "/$account/tasks/$id?x=1", "/$account/tasks/$id\n", "/$account/tasks/$id/", "/other/today", " /$account/today", 7, JSONObject()
    )
    for (path in hostile) assertNull(path.toString(), Notice.parse(sent("path" to path))!!.path)
  }

  @Test
  fun refusesWhatIsNotANotification() {
    val refused = listOf(
      "", "hello", "[]", "null", "{", "{}", sent("id" to null), sent("id" to "x"), sent("id" to 5), sent("title" to null), sent("title" to " \u0000 "), sent("title" to JSONObject())
    )
    for (json in refused) assertNull(json, Notice.parse(json))
  }

  @Test
  fun keepsTextPlainAndShort() {
    val notice = Notice.parse(sent("title" to "<b>Call</b>\nnow\u0007", "body" to "a\u0000\nb" + "x".repeat(5000)))!!
    assertEquals("<b>Call</b> now", notice.title)
    assertEquals("a\nb" + "x".repeat(997), notice.body)
    assertEquals(200, Notice.parse(sent("title" to "y".repeat(5000)))!!.title.length)
  }
}
