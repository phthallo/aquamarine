package app.aquamarine.mobile

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.net.ConnectivityManager
import android.os.Build
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject

// What the Needs you widget keeps, and its requests: the one widget that
// reaches the server itself. The sign-in is stored only while such a widget
// is placed, sealed by KeyFiles, and is opened for one round of requests at a
// time. Exceptions here are dropped unlogged, because one from the
// connection can quote a header.
object NeedsStore {
  private const val PREFS = "needs_widget"
  private const val IV = "iv"
  private const val SEALED = "sealed"
  private const val STATE = "state"

  private const val EVERY = 1
  private const val NOW = 2
  private const val PERIOD = 15 * 60_000L
  // The app's return asks again only when the rows are older than this.
  private const val FRESH = 60_000L
  // A tap that has not been sent by then is not sent at all.
  private const val TAP_MAX = 2 * 60_000L
  private const val TIMEOUT = 20_000
  private const val ANSWER_MAX = 4 * 1024 * 1024

  // Changes when the sign-in does. An answer to an earlier one is dropped.
  private var turn = 0
  private var syncing = false
  private var again = false

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun placed(context: Context): Boolean =
    AppWidgetManager.getInstance(context)?.getAppWidgetIds(ComponentName(context, NeedsWidget::class.java))?.isNotEmpty() == true

  // Null when no sign-in is stored. {rows, count, running, updated} of the
  // last answers, `taps` being sent, `failed` ones, and whether the last
  // round is still `refreshing` or was `unreachable`.
  @Synchronized
  fun state(context: Context): JSONObject? {
    val prefs = prefs(context)
    if (!prefs.contains(SEALED)) return null
    return prefs.getString(STATE, null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: JSONObject()
  }

  private fun JSONObject.child(key: String): JSONObject = optJSONObject(key) ?: JSONObject().also { put(key, it) }

  private fun change(context: Context, edit: JSONObject.() -> Unit) {
    val state = state(context) ?: return
    state.edit()
    prefs(context).edit().putString(STATE, state.toString()).commit()
    NeedsWidget.redraw(context)
  }

  fun rows(state: JSONObject): List<NeedsRow> =
    state.optJSONArray("rows")?.let { rows -> (0 until rows.length()).map { NeedsRow(rows.getJSONObject(it)) } }.orEmpty()

  fun sending(state: JSONObject, id: String): Boolean {
    val tap = state.optJSONObject("taps")?.optJSONObject(id) ?: return false
    return tap.optBoolean("sent") || System.currentTimeMillis() - tap.optLong("at") < TAP_MAX
  }

  fun failed(state: JSONObject, id: String): Boolean =
    state.optJSONObject("failed")?.has(id) == true || (state.optJSONObject("taps")?.has(id) == true && !sending(state, id))

  // Sign-in ---------------------------------------------------------------

  // src/android_needs.ts: {server, token, account}, or {} once signed out or
  // in another workspace.
  fun signIn(context: Context, message: String) {
    val sent = runCatching { JSONObject(message) }.getOrNull() ?: JSONObject()
    val server = sent.optString("server").trimEnd('/')
    val complete = server.startsWith("https://") && sent.optString("token").isNotEmpty() && NeedsRows.isId(sent.optString("account"))
    if (!complete || !placed(context)) return erase(context)
    val session = JSONObject().put("server", server).put("token", sent.optString("token")).put("account", sent.optString("account"))
    val asked = synchronized(this) { turn }
    // Making the first key can take seconds.
    thread { keep(context, session.toString(), asked) }
  }

  private fun keep(context: Context, session: String, asked: Int) {
    val same = session(context)?.toString() == session
    val sealed = if (same) null else try { KeyFiles.seal(session.toByteArray()) } catch (e: Exception) { return }
    synchronized(this) {
      if (turn != asked) return
      if (!placed(context)) return erase(context)
      if (sealed != null) {
        turn++
        prefs(context).edit().clear()
          .putString(IV, Base64.encodeToString(sealed[0], Base64.NO_WRAP))
          .putString(SEALED, Base64.encodeToString(sealed[1], Base64.NO_WRAP)).commit()
        NeedsWidget.redraw(context)
      }
      resume(context)
    }
  }

  private fun session(context: Context): JSONObject? {
    val prefs = prefs(context)
    val part = { key: String -> Base64.decode(prefs.getString(key, null).orEmpty(), Base64.NO_WRAP) }
    if (!prefs.contains(SEALED)) return null
    return try { JSONObject(String(KeyFiles.open(part(IV), part(SEALED)))) } catch (e: Exception) { null }
  }

  // Signed out, another workspace, a 401, or no such widget left.
  @Synchronized
  fun erase(context: Context) {
    turn++
    prefs(context).edit().clear().commit()
    jobs(context).apply {
      cancel(EVERY)
      cancel(NOW)
    }
    NeedsWidget.redraw(context)
  }

  // Taps ------------------------------------------------------------------

  // A tick (`accept`), or the answer to a set of changes. A second tap on a
  // row being sent, or on one that has changed since it was drawn, does nothing.
  @Synchronized
  fun decide(context: Context, id: String, version: String, accept: Boolean) {
    val state = state(context)
    val row = state?.let { rows(it) }?.find { it.id == id && it.version == version && it.kind != NeedsRow.OPEN }
    if (row == null || sending(state, id)) return NeedsWidget.redraw(context)
    val tap = JSONObject().put("at", System.currentTimeMillis()).put("kind", row.kind).put("accept", accept).put("actions", JSONArray(row.actions))
    change(context) {
      child("failed").remove(id)
      child("taps").put(id, tap)
    }
    if (!online(context) || !ask(context)) change(context) { fail(id) }
  }

  @Synchronized
  fun refresh(context: Context) {
    val asked = online(context) && ask(context)
    change(context) { put("refreshing", asked).put("unreachable", !asked) }
  }

  // After a restart too, which drops the jobs.
  @Synchronized
  fun resume(context: Context) {
    val state = state(context) ?: return
    val every = JobInfo.Builder(EVERY, ComponentName(context, NeedsJob::class.java))
      .setPeriodic(PERIOD).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).build()
    // Scheduling it again would start its 15 minutes again.
    if (jobs(context).getPendingJob(EVERY) == null) jobs(context).schedule(every)
    if (System.currentTimeMillis() - state.optLong("updated") > FRESH) ask(context)
  }

  private fun JSONObject.fail(id: String) {
    child("taps").remove(id)
    child("failed").put(id, System.currentTimeMillis())
  }

  private fun jobs(context: Context) = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler

  private fun online(context: Context) =
    (context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).activeNetwork != null

  // Scheduling a job that runs would stop it, so a round under way is
  // followed by another instead.
  private fun ask(context: Context): Boolean {
    if (syncing) {
      again = true
      return true
    }
    val job = { JobInfo.Builder(NOW, ComponentName(context, NeedsJob::class.java)).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY) }
    // Refused once the app has used up its share of expedited jobs.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && jobs(context).schedule(job().setExpedited(true).build()) == JobScheduler.RESULT_SUCCESS) return true
    return jobs(context).schedule(job().setMinimumLatency(0).build()) == JobScheduler.RESULT_SUCCESS
  }

  // Requests --------------------------------------------------------------

  // Sends the waiting taps and reads the rows again. Not on the main thread.
  fun sync(context: Context) {
    synchronized(this) {
      if (syncing) {
        again = true
        return
      }
      syncing = true
    }
    try {
      while (true) {
        synchronized(this) { again = false }
        round(context)
        synchronized(this) {
          if (!again) {
            syncing = false
            return
          }
        }
      }
    } catch (e: Exception) {
      synchronized(this) { syncing = false }
    }
  }

  // Runs `edit` unless the sign-in has changed since `asked`.
  @Synchronized
  private fun after(context: Context, asked: Int, edit: JSONObject.() -> Unit): Boolean {
    if (turn != asked) return false
    change(context, edit)
    return true
  }

  private fun round(context: Context) {
    val asked = synchronized(this) { turn }
    val session = session(context)
    if (session == null || !placed(context)) {
      synchronized(this) { if (turn == asked) erase(context) }
      return
    }
    val started = System.currentTimeMillis()
    val taps = mutableMapOf<String, JSONObject>()
    if (!after(context, asked) {
      val waiting = child("taps")
      for (id in waiting.keys().asSequence().toList()) {
        val tap = waiting.getJSONObject(id)
        // One marked as sent was cut off with its answer unread. It is never
        // sent again: the rows read below show what became of it.
        if (tap.optBoolean("sent") || started - tap.optLong("at") >= TAP_MAX) fail(id) else taps[id] = tap.put("sent", true)
      }
    }) return

    for ((id, tap) in taps) {
      if (synchronized(this) { turn != asked }) return
      val answer = if (tap.optString("kind") == NeedsRow.TASK) complete(session, id) else answer(session, tap)
      if (answer?.status == 401) return refused(context, asked)
      if (!after(context, asked) {
        if (answer?.done == true) {
          child("taps").remove(id)
          put("rows", JSONArray(rows(this).filter { it.id != id }.map { it.json }))
          put("count", maxOf(0, optInt("count") - 1))
        } else fail(id)
      }) return
    }

    val answers = mutableListOf<JSONObject>()
    for (path in listOf("/needs?limit=20", "/follow_ups", "/stuck_tasks", "/today", "/working?limit=20")) {
      if (synchronized(this) { turn != asked }) return
      val answer = call(session, path, null)
      if (answer?.status == 401) return refused(context, asked)
      answers += answer?.takeIf { it.done }?.body ?: break
    }
    after(context, asked) {
      put("refreshing", false)
      // The rows change together or not at all.
      put("unreachable", answers.size < 5)
      if (answers.size < 5) return@after
      val waiting = NeedsRows.waiting(answers[0], answers[1], answers[2], answers[3])
      put("rows", waiting.getJSONArray("rows"))
      put("count", waiting.getInt("count"))
      put("running", NeedsRows.running(answers[4]))
      put("updated", System.currentTimeMillis())
      // Another tap can start a round at once, so a failure shows for a while.
      val failed = child("failed")
      for (id in failed.keys().asSequence().toList()) if (started - failed.optLong(id) > FRESH) failed.remove(id)
    }
  }

  @Synchronized
  private fun refused(context: Context, asked: Int) {
    if (turn == asked) erase(context)
  }

  private class Answer(val status: Int, val body: JSONObject?, val done: Boolean = status == 200 && body != null)

  // Without the app's `anyway`: the widget has not asked about open
  // blockers, so the server refuses a task that has any.
  private fun complete(session: JSONObject, id: String) =
    if (NeedsRows.isId(id)) call(session, "/tasks/$id/complete", JSONObject()) else null

  // As src/api.ts `decideAiActions` sends it. The answer is 200 with a
  // status for each change, 409 for one that conflicts or is already decided.
  private fun answer(session: JSONObject, tap: JSONObject): Answer? {
    val ids = tap.getJSONArray("actions")
    val body = JSONObject().put("ids", ids).put("decision", if (tap.optBoolean("accept")) "accept" else "skip").put("together", true)
    val answer = call(session, "/ai/actions/batch", body) ?: return null
    val results = answer.body?.optJSONArray("results")
    val all = results != null && results.length() == ids.length() && (0 until results.length()).all { results.optJSONObject(it)?.optInt("status") == 200 }
    return Answer(answer.status, answer.body, answer.done && all)
  }

  // Null when the server could not be reached.
  private fun call(session: JSONObject, path: String, body: JSONObject?): Answer? = try {
    // The cast refuses any address that is not https.
    val connection = URL(session.getString("server") + "/api/v1" + path).openConnection() as HttpsURLConnection
    try {
      connection.instanceFollowRedirects = false
      connection.connectTimeout = TIMEOUT
      connection.readTimeout = TIMEOUT
      connection.useCaches = false
      connection.setRequestProperty("Accept", "application/json")
      connection.setRequestProperty("Authorization", "Bearer ${session.getString("token")}")
      connection.setRequestProperty("X-Aquamarine-Account", session.getString("account"))
      connection.setRequestProperty("X-Aquamarine-Client", "android")
      if (body != null) {
        val bytes = body.toString().toByteArray()
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        // A body of fixed length is never sent twice by the connection itself.
        connection.setFixedLengthStreamingMode(bytes.size)
        connection.outputStream.use { it.write(bytes) }
      }
      val status = connection.responseCode
      Answer(status, if (status == 200) runCatching { JSONObject(connection.inputStream.use(::read)) }.getOrNull() else null)
    } finally {
      connection.disconnect()
    }
  } catch (e: Exception) {
    null
  }

  private fun read(stream: InputStream): String {
    val out = ByteArrayOutputStream()
    val part = ByteArray(16 * 1024)
    while (true) {
      val n = stream.read(part)
      if (n < 0) return out.toString("UTF-8")
      out.write(part, 0, n)
      check(out.size() <= ANSWER_MAX)
    }
  }
}

// Reads and sends for the widget: every 15 minutes, and after a tap.
class NeedsJob : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    thread {
      NeedsStore.sync(applicationContext)
      jobFinished(params, false)
    }
    return true
  }

  // Started again later. A tap it had sent is not sent again (`round`).
  override fun onStopJob(params: JobParameters) = true
}
