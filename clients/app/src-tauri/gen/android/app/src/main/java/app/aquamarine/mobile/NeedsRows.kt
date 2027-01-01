package app.aquamarine.mobile

import java.text.ParseException
import java.text.SimpleDateFormat
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

// A line of the Needs you widget, as kept in NeedsStore's state.
class NeedsRow(val json: JSONObject) {
  // Its key: the set of changes, the task, or the kind and the id of what else it is about.
  val id: String = json.optString("id")
  // Changes with the proposed changes in it, so that a tap decides only what the row showed.
  val version: String = json.optString("version")
  val title: String = json.optString("title")
  // How many changes, plans or tasks when the title is only their number, and what they are: a key of NeedsWidget.COUNTED.
  val count = json.optInt("count")
  val tool: String = json.optString("tool")
  val note: String = json.optString("note")
  // A key of NeedsWidget.LABELS, or empty.
  val label: String = json.optString("label")
  val at = json.optLong("at")
  val project: String = json.optString("project")
  // What it comes from: "Slack", "Priya" and "#studio". Empty where the title says it.
  val service: String = json.optString("service")
  val person: String = json.optString("person")
  val place: String = json.optString("place")
  // How many of the app's cards it stands for. A task of today is none.
  val cards = json.optInt("cards", 1)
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
        // Any of the first three marks a change to another service.
        listOf("remote", "server", "reply", "booking", "review", "read_updated_at").none { present(action, it) } &&
        // Naming another member tells them.
        !sent.has("assignee") && !sent.has("assignee_id") &&
        (0 until needs.length()).all { needs.optString(it) in ids }
    }
  }

  // Whether `text` has `name` as whole words.
  private fun says(text: String, name: String) =
    Regex("(?<![\\p{L}\\p{N}])${Regex.escape(name)}(?![\\p{L}\\p{N}])", RegexOption.IGNORE_CASE).containsMatchIn(text)

  // Adds the project, and the service and person as the app's line of a task's source has them, without a name that the row has already.
  private fun JSONObject.about(project: String?, source: JSONObject?, service: String? = null): JSONObject {
    val row = this
    fun name(key: String, name: String?) {
      if (name != null && listOf("title", "note", "project", "service", "person").none { says(row.optString(it), name) }) row.put(key, cut(name))
    }
    name("project", project)
    // An extension's record is from no service.
    val from = source?.takeIf { it.text("extension") == null }
    name("service", service ?: from?.text("name"))
    name("person", from?.text("person"))
    name("place", from?.text("place")?.takeIf { it.startsWith("#") })
    return row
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
    val project = item.optJSONObject("project")?.text("name")
    if (actions.size == 1 && item.optInt("count") == 1) {
      // The title the app gives it. A server from before it sent one leaves the summary.
      val named = item.text("title")
      val line = named ?: summary
      val told = tool !in UPDATES || tellsAll(named, first?.optJSONObject("arguments") ?: JSONObject())
      val fits = told && line.isNotEmpty() && line.length <= TEXT_MAX && decided(actions, 1)
      return row(id, if (fits) NeedsRow.SET else NeedsRow.OPEN, line) {
        put("note", cut(source))
        if (line.isEmpty()) put("count", 1)
        if (fits) put("actions", JSONArray(ids)).put("version", ids[0])
        // The task's sheet has the reply and its Send.
        replyTask(item)?.let { put("open", open(it)) }
      }.about(project, item.optJSONObject("source") ?: first?.optJSONObject("source"), first?.text("server"))
    }
    val names = actions.map { QUOTED.find(it.optString("summary"))?.groupValues?.get(1) }
    val named = "$source: ${names.joinToString(", ")}"
    val fits = tool !in UPDATES && names.all { it != null } && named.length <= TEXT_MAX && decided(actions, item.optInt("count"))
    return row(id, if (fits) NeedsRow.SET else NeedsRow.OPEN, "") {
      put("count", item.optInt("count"))
      put("note", if (fits) named else cut(source))
      if (fits) put("tool", tool).put("actions", JSONArray(ids)).put("version", ids.joinToString().hashCode().toString())
    }.about(project, null, actions.map { it.text("server") }.distinct().singleOrNull())
  }

  // The task that a set's one change is the reply of.
  private fun replyTask(item: JSONObject): String? = item.list("actions").singleOrNull()?.optJSONObject("reply")?.text("task_id")

  private fun need(item: JSONObject): JSONObject {
    val kind = item.optString("kind")
    if (kind == "changes") return changes(item)
    val id = item.optString("id")
    // A channel's plans and its finished work have one id, and so have a run's question and its changes.
    fun opens(label: String, title: String?, fill: JSONObject.() -> Unit = {}) = row("$kind:$id", NeedsRow.OPEN, title.orEmpty()) { put("label", label).fill() }
    val question = item.optJSONObject("question")?.text("text")
    val workflow = item.text("workflow_name")
    val row = when (kind) {
      "question" -> opens("question", question)
      "sheet" -> opens("question", item.text("title"))
      "moment" -> opens("question", item.optJSONObject("card")?.text("title"))
      // It opens at the question in its thread.
      "channel_question" -> opens("question", question) {
        val asked = item.optJSONObject("channel_question")
        put("open", channel(asked?.text("channel"), asked?.text("thread") ?: id))
      }
      // Never decided here: a row can't show all that would be approved.
      "channel_plans" -> opens("plans", null) { put("count", maxOf(1, item.list("plans").size)).put("tool", "plans").put("open", channel(item.text("channel"), null)) }
      "channel_check" -> {
        val checks = item.list("checks")
        val one = checks.singleOrNull()
        opens("check", one?.text("title")) {
          if (one == null) put("count", maxOf(1, checks.size)).put("tool", "checks")
          put("open", channel(item.text("channel"), one?.text("task_id")))
        }
      }
      "paused" -> opens("paused", workflow)
      "capped" -> opens("limit", workflow)
      "to_start" -> opens("start", workflow)
      "browser" -> opens("browser", item.optJSONObject("browser")?.text("title"))
      // One that this version doesn't know.
      else -> opens("", null)
    }
    return row.about(item.optJSONObject("project")?.text("name"), null)
  }

  // The channel, or the thread in it.
  private fun channel(channel: String?, thread: String?) = when {
    channel == null || (channel != "general" && !isId(channel)) || (thread != null && !isId(thread)) -> ""
    thread == null -> "channels/$channel"
    else -> "channels/$channel/thread/$thread"
  }

  private fun open(task: String) = if (isId(task)) "task/$task" else ""

  // What waits, from GET /needs, /follow_ups, /stuck_tasks and /today, as {rows, count, all}:
  // `count` is the number beside Today in the app, and `all` has today's tasks too.
  fun waiting(needs: JSONObject, followUps: JSONObject, stuck: JSONObject, today: JSONObject): JSONObject {
    val items = needs.list("items")
    val ticks = listOf("overdue", "due", "scheduled").flatMap { list -> today.list(list).map { it to list } }
      .filter { (task, _) -> task.optString("status") !in setOf("done", "wont_do") && isId(task.optString("id")) }
      .distinctBy { (task, _) -> task.optString("id") }
    val listed = ticks.map { (task, _) -> task.optString("id") }.toSet()
    // A reply or a stuck task whose task is listed is that task's row.
    val replies = items.mapNotNull(::replyTask).filter { it in listed }
    val stuckTasks = stuck.list("stuck")
    val rows = items.filter { replyTask(it) !in replies }.map(::need).toMutableList()
    // A drafted reply goes to another person, so it only opens its task.
    for (draft in followUps.list("follow_ups")) {
      rows += row(draft.optString("id"), NeedsRow.OPEN, draft.text("title").orEmpty()) { put("label", "follow_up").put("open", open(draft.optString("task_id"))) }
    }
    for (task in stuckTasks.filter { it.optString("task_id") !in listed }) {
      rows += row(task.optString("task_id"), NeedsRow.OPEN, task.text("title").orEmpty()) { put("label", "stuck").put("open", open(task.optString("task_id"))) }
    }
    for ((task, list) in ticks) {
      val id = task.optString("id")
      // The app asks before it completes a task that waits for others.
      val blocked = (task.optJSONArray("blocked_by")?.length() ?: 0) > 0
      // Completing it would drop the reply unsent.
      val replied = id in replies
      rows += row(id, if (blocked || replied) NeedsRow.OPEN else NeedsRow.TASK, task.text("title").orEmpty()) {
        put("label", if (replied) "follow_up" else if (blocked) "blocked" else if (list == "overdue") "overdue" else "today").put("open", open(id))
        if (list == "scheduled" && !blocked && !replied) put("at", time(task.text("scheduled_at")))
        put("cards", (if (replied) 1 else 0) + stuckTasks.count { it.optString("task_id") == id })
      }.about(null, task.optJSONObject("source"))
    }
    val more = maxOf(0, needs.optInt("count") - items.size)
    return JSONObject().put("rows", JSONArray(rows.take(ROWS_MAX))).put("all", rows.size + more)
      .put("count", items.size + more + followUps.list("follow_ups").size + stuckTasks.size)
  }

  // What runs now, from GET /working. A session waiting for its next run does not.
  fun running(working: JSONObject): JSONArray = JSONArray(working.list("items").filter { it.optString("kind") != "waiting" }.map {
    JSONObject().put("title", cut(it.text("title") ?: it.optJSONObject("writer")?.text("name") ?: "AI")).put("at", time(it.text("at")))
  })
}
