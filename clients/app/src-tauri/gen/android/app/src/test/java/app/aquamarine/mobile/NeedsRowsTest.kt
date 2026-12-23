package app.aquamarine.mobile

import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

class NeedsRowsTest {
  private val phone = Locale.getDefault()

  @After
  fun restoreLocale() = Locale.setDefault(phone)

  private fun title(tool: String, summary: String): String {
    val action = JSONObject().put("id", "0f8fad5b-d9cb-469f-a165-70867728950e").put("tool", tool)
      .put("status", "proposed").put("summary", summary).put("arguments", JSONObject())
    val item = JSONObject().put("id", "run").put("kind", "changes").put("count", 1).put("actions", JSONArray(listOf(action)))
    val none = JSONObject()
    return NeedsRows.waiting(JSONObject().put("items", JSONArray(listOf(item))), none, none, none).getJSONArray("rows").getJSONObject(0).getString("title")
  }

  @Test
  fun namesADailyNoteByItsDate() {
    Locale.setDefault(Locale.US)
    val titles = listOf(
      Triple("notes_append", "Add to “2020-12-18”", "Add to “18 Dec 2020”"),
      Triple("notes_append", "Add to “2020-13-45”", "Add to “2020-13-45”"),
      Triple("notes_append", "Add to “Trip 2020-12-18”", "Add to “Trip 2020-12-18”"),
      Triple("notes_append", "Add 2020-12-18 to “Trips”", "Add 2020-12-18 to “Trips”"),
      Triple("tasks_create", "Add task “2020-12-18”", "Add task “2020-12-18”")
    )
    for ((tool, summary, shown) in titles) assertEquals(shown, title(tool, summary))
  }
}
