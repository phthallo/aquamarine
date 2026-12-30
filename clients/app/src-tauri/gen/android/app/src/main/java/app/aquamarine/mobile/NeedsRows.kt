package app.aquamarine.mobile

import java.text.ParseException
import java.text.SimpleDateFormat
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

// A line of the Needs you widget, as kept in NeedsStore's state.
class NeedsRow(val json: JSONObject) {
  // The run, task, question or workflow it is about.
  val id: String = json.optString("id")
  // Changes with the proposed changes in it, so that a tap decides only what the row showed.
  val version: String = json.optString("version")
  val title: String = json.optString("title")
  // How many changes when the title is only their number, and their tool.
  val count = json.optInt("count")
  val tool: String = json.optString("tool")
  val note: String = json.optString("note")
  // A key of NeedsWidget.LABELS, or empty.
  val label: String = json.optString("label")
  val at = json.optLong("at")
  // SET has Accept and Dismiss, TASK a tick, and OPEN neither.
  val kind: String = json.optString("kind")
  val actions: List<String> = json.optJSONArray("actions")?.let { ids -> (0 until ids.length()).map { ids.getString(it) } }.orEmpty()
  // The route a tap on the row opens; empty for the start page.
  val open: String = json.optString("open")

  companion object {
    const val SET = "set"
    const val TASK = "task"
    const val OPEN = "open"
  }
}

// Turns the server's answers into the widget's lines.
object NeedsRows {
  private const val ROWS_MAX = 30
  private const val TEXT_MAX = 120
  private val ID = Regex("[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
  private val QUOTED = Regex("“([^”]+)”")

  // The proposed changes the widget may accept. They reach nobody but the
  // member and need no key. Any tool that is not here opens the app: notes
  // and events may be end-to-end encrypted, and the others can publish, send,
  // hand on work or change what an agent may do.
  private val DECIDED = setOf(
    "tasks_create", "tasks_update", "tasks_complete", "tasks_reopen", "tasks_pause", "tasks_resume", "tasks_unschedule",
    "projects_create", "projects_update"
  )
  private val UPDATES = setOf("tasks_update", "projects_update")
  // The fields of an update whose new values fit in the row's title.
  private val SHOWN = setOf("id", "title", "due_on", "scheduled_on")
  // A day in the server's words, in any of its date formats.
  private const val DAY = "[A-Z][a-z]{2} [^“”,]*[0-9][^“”,]*"

  fun isId(text: String) = ID.matches(text)

  // Null for JSON's null, which optString reads as "null".
  private fun JSONObject.text(key: String): String? = if (isNull(key)) null else optString(key).trim().ifEmpty { null }

  private fun JSONObject.list(key: String): List<JSONObject> = optJSONArray(key)?.let { all -> (0 until all.length()).mapNotNull { all.optJSONObject(it) } }.orEmpty()

  private fun cut(text: String) = if (text.length > TEXT_MAX) text.take(TEXT_MAX - 1).trimEnd() + "…" else text

  // The server's times end in "Z" or an offset. 0 when it is not one.
  fun time(text: String?): Long = try {
    SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US).parse(text.orEmpty().replace(Regex("\\.\\d+"), ""))?.time ?: 0
  } catch (e: ParseException) {
    0
  }

  // Whether `title`, the server's words for an update, has all of its new
  // values: a value it can't word is there as the field's name only.
  private fun tellsAll(title: String?, sent: JSONObject): Boolean {
    val keys = sent.keys().asSequence().filter { it != "id" }.toList().sorted()
    if (title == null || keys.isEmpty() || !SHOWN.containsAll(keys)) return false
    if (keys == listOf("due_on") && Regex("Move .*” to $DAY").matches(title)) return true
    val values = keys.map { key ->
      val name = if (key == "due_on") "due" else "scheduled"
      when {
        key == "title" -> Regex.escape("title to “${sent.text("title") ?: return false}”")
        sent.isNull(key) -> "no $name date"
        else -> "$name $DAY"
      }
    }
    return Regex(".*”: ${values.joinToString(", ")}").matches(title)
  }

  private fun present(action: JSONObject, key: String) = !action.isNull(key) && action.opt(key) != false

  // Whether the widget may accept or dismiss these changes as one.
  private fun decided(actions: List<JSONObject>, count: Int): Boolean {
    val ids = actions.map { it.optString("id") }
    val tool = actions.firstOrNull()?.optString("tool")
    if (count != actions.size || tool !in DECIDED || !ids.all(::isId)) return false
    return actions.all { action ->
      val sent = action.optJSONObject("arguments") ?: return false
      val needs = if (action.isNull("depends_on")) JSONArray() else action.optJSONArray("depends_on") ?: return false
      action.optString("tool") == tool && action.optString("status") == "proposed" && !action.optString("summary").contains("“unknown ") &&
        // `read_updated_at` marks a change made after reading encrypted records.
        listOf("remote", "booking", "review", "read_updated_at").none { present(action, it) } &&
        // Naming another member tells them.
        !sent.has("assignee") && !sent.has("assignee_id") &&
        (0 until needs.length()).all { needs.optString(it) in ids }
    }
  }

  private fun row(id: String, kind: String, title: String, fill: JSONObject.() -> Unit = {}): JSONObject =
    JSONObject().put("id", id).put("kind", kind).put("title", cut(title)).apply(fill)

  private fun changes(item: JSONObject): JSONObject {
    val id = item.optString("id")
    val actions = item.list("actions")
    val first = actions.firstOrNull()
    val source = first?.text("workflow_name") ?: first?.optJSONObject("agent")?.text("name") ?: item.text("workflow_name") ?: first?.text("client") ?: "AI"
    val tool = first?.optString("tool").orEmpty()
    val summary = first?.text("summary").orEmpty()
    val ids = actions.map { it.optString("id") }
    if (actions.size == 1 && item.optInt("count") == 1) {
      // The title the app gives it. A server from before it sent one leaves the summary.
      val named = item.text("title")
      val line = named ?: summary
      val told = tool !in UPDATES || tellsAll(named, first?.optJSONObject("arguments") ?: JSONObject())
      val fits = told && line.isNotEmpty() && line.length <= TEXT_MAX && decided(actions, 1)
      return row(id, if (fits) NeedsRow.SET else NeedsRow.OPEN, line) {
        put("note", cut(source))
        if (fits) put("actions", JSONArray(ids)).put("version", ids[0])
      }
    }
    val names = actions.map { QUOTED.find(it.optString("summary"))?.groupValues?.get(1) }
    val named = "$source: ${names.joinToString(", ")}"
    val fits = tool !in UPDATES && names.all { it != null } && named.length <= TEXT_MAX && decided(actions, item.optInt("count"))
    return row(id, if (fits) NeedsRow.SET else NeedsRow.OPEN, "") {
      put("count", item.optInt("count"))
      put("note", if (fits) named else cut(source))
      if (fits) put("tool", tool).put("actions", JSONArray(ids)).put("version", ids.joinToString().hashCode().toString())
    }
  }

  private fun need(item: JSONObject): JSONObject? {
    val id = item.optString("id")
    val label = { key: String -> row(id, NeedsRow.OPEN, item.text("workflow_name").orEmpty()) { put("label", key) } }
    return when (item.optString("kind")) {
      "changes" -> changes(item)
      "question" -> row(id, NeedsRow.OPEN, item.optJSONObject("question")?.text("text").orEmpty()) { put("label", "question") }
      // It opens at the question in its thread.
      "channel_question" -> row(id, NeedsRow.OPEN, item.optJSONObject("question")?.text("text").orEmpty()) {
        val asked = item.optJSONObject("channel_question")
        put("label", "question").put("open", channel(asked?.text("channel"), asked?.text("thread") ?: id))
      }
      "paused" -> label("paused")
      "capped" -> label("limit")
      else -> null
    }
  }

  private fun channel(channel: String?, thread: String) =
    if (channel != null && (channel == "general" || isId(channel)) && isId(thread)) "channels/$channel/thread/$thread" else ""

  private fun open(task: String) = if (isId(task)) "task/$task" else ""

  // What waits, from GET /needs, /follow_ups, /stuck_tasks and /today, as {rows, count}.
  fun waiting(needs: JSONObject, followUps: JSONObject, stuck: JSONObject, today: JSONObject): JSONObject {
    val items = needs.list("items")
    val rows = items.mapNotNull(::need).toMutableList()
    // A drafted reply goes to another person, so it only opens its task.
    for (draft in followUps.list("follow_ups")) {
      rows += row(draft.optString("id"), NeedsRow.OPEN, draft.text("title").orEmpty()) { put("label", "follow_up").put("open", open(draft.optString("task_id"))) }
    }
    val ticks = listOf("overdue", "due", "scheduled").flatMap { list -> today.list(list).map { it to list } }
      .filter { (task, _) -> task.optString("status") !in setOf("done", "wont_do") && isId(task.optString("id")) }
      .distinctBy { (task, _) -> task.optString("id") }
    val listed = ticks.map { (task, _) -> task.optString("id") }.toSet()
    for (task in stuck.list("stuck").filter { it.optString("task_id") !in listed }) {
      rows += row(task.optString("task_id"), NeedsRow.OPEN, task.text("title").orEmpty()) { put("label", "stuck").put("open", open(task.optString("task_id"))) }
    }
    for ((task, list) in ticks) {
      val id = task.optString("id")
      // The app asks before it completes a task that waits for others.
      val blocked = (task.optJSONArray("blocked_by")?.length() ?: 0) > 0
      rows += row(id, if (blocked) NeedsRow.OPEN else NeedsRow.TASK, task.text("title").orEmpty()) {
        put("label", if (blocked) "blocked" else if (list == "overdue") "overdue" else "today").put("open", open(id))
        if (list == "scheduled" && !blocked) put("at", time(task.text("scheduled_at")))
      }
    }
    val more = maxOf(0, needs.optInt("count") - items.size)
    return JSONObject().put("rows", JSONArray(rows.take(ROWS_MAX))).put("count", rows.size + more)
  }

  // What runs now, from GET /working. A session waiting for its next run does not.
  fun running(working: JSONObject): JSONArray = JSONArray(working.list("items").filter { it.optString("kind") != "waiting" }.map {
    JSONObject().put("title", cut(it.text("title") ?: it.optJSONObject("writer")?.text("name") ?: "AI")).put("at", time(it.text("at")))
  })
}
