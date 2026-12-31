package app.aquamarine.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class NeedsRowsTest {
  private fun row(tool: String, summary: String, title: String?, sent: JSONObject = JSONObject()): JSONObject {
    val action = JSONObject().put("id", "0f8fad5b-d9cb-469f-a165-70867728950e").put("tool", tool)
      .put("status", "proposed").put("summary", summary).put("arguments", sent)
    val item = JSONObject().put("id", "run").put("kind", "changes").put("count", 1).put("title", title).put("actions", JSONArray(listOf(action)))
    val none = JSONObject()
    return NeedsRows.waiting(JSONObject().put("items", JSONArray(listOf(item))), none, none, none).getJSONArray("rows").getJSONObject(0)
  }

  @Test
  fun namesAChangeAsTheServerDoes() {
    assertEquals("Add to “18 Dec 2020”", row("notes_append", "Add to “2020-12-18”", "Add to “18 Dec 2020”").getString("title"))
    assertEquals("Add to “2020-12-18”", row("notes_append", "Add to “2020-12-18”", null).getString("title"))
  }

  @Test
  fun decidesAnUpdateOnlyWhenItsTitleHasEveryNewValue() {
    val due = JSONObject().put("due_on", "2026-12-21")
    val summary = "Change task “Pay rent”: due on"
    val named = { title: String -> JSONObject().put("title", title) }
    val cases = listOf(
      row("tasks_update", summary, "Move “Pay rent” to Mon 21 Dec", due) to NeedsRow.SET,
      row("tasks_update", summary, summary, due) to NeedsRow.OPEN,
      row("tasks_update", summary, null, due) to NeedsRow.OPEN,
      row("tasks_update", "$summary, priority", "Change task “Pay rent”: due Mon 21 Dec, priority", JSONObject().put("due_on", "2026-12-21").put("priority", 3)) to NeedsRow.OPEN,
      row("tasks_update", "Change task “Rent”: title to “Pay: rent”", "Change task “Rent”: title to “Pay: rent”", named("Pay: rent")) to NeedsRow.SET,
      row("tasks_update", "Change task “Rent”: title to “Pay...”", "Change task “Rent”: title to “Pay...”", named("Pay rent")) to NeedsRow.OPEN,
      row("tasks_update", "Change task “2026-12-18”: due on", "Change task “18 Dec”: due on", JSONObject().put("due_on", "")) to NeedsRow.OPEN,
      row("tasks_update", summary, "Change task “Pay rent”: no due date", JSONObject().put("due_on", JSONObject.NULL)) to NeedsRow.SET,
      row("tasks_update", "Change task “Rent”: due on, scheduled on", "Change task “Rent”: due Mon 21 Dec, scheduled on", JSONObject().put("due_on", "2026-12-21").put("scheduled_on", "")) to NeedsRow.OPEN,
      row("projects_update", "Change project “Rent”: due on, title to “Pay: rent”", "Change project “Rent”: due Mon 2026-12-21, title to “Pay: rent”", named("Pay: rent").put("due_on", "2026-12-21")) to NeedsRow.SET
    )
    for ((row, kind) in cases) assertEquals(row.getString("title"), kind, row.getString("kind"))
  }

  @Test
  fun neverAcceptsAChangeToAnotherService() {
    val action = JSONObject().put("id", "0f8fad5b-d9cb-469f-a165-70867728950e").put("tool", "tasks_create")
      .put("status", "proposed").put("summary", "Add task “Rake”").put("arguments", JSONObject().put("title", "Rake"))
    val kindOf = { fill: JSONObject ->
      val sent = JSONObject(action.toString())
      for (key in fill.keys()) sent.put(key, fill.get(key))
      val item = JSONObject().put("id", "run").put("kind", "changes").put("count", 1).put("title", "Add task “Rake”").put("actions", JSONArray(listOf(sent)))
      val none = JSONObject()
      NeedsRows.waiting(JSONObject().put("items", JSONArray(listOf(item))), none, none, none).getJSONArray("rows").getJSONObject(0).getString("kind")
    }
    assertEquals(NeedsRow.SET, kindOf(JSONObject().put("remote", false).put("server", JSONObject.NULL)))
    for (fill in listOf(
      JSONObject().put("remote", true),
      JSONObject().put("server", "Linear"),
      JSONObject().put("reply", JSONObject().put("service", "Slack")),
      JSONObject().put("tool", "0b6f0c55-0000-4000-8000-000000000000__tasks_create")
    )) assertEquals(fill.toString(), NeedsRow.OPEN, kindOf(fill))
  }
}
