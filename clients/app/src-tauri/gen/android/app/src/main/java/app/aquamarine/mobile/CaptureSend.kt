package app.aquamarine.mobile

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Build
import kotlin.concurrent.thread

// Sends captures to the server while the app is closed. A restart of the phone
// drops the job, and what waits then goes with the next capture or the app.
object CaptureSend {
  // Not one of NeedsStore's jobs.
  private const val JOB = 3
  private val round = Any()

  // Replaces a job that waits or runs. A round that is cut off keeps its
  // request, and the next one starts after it.
  fun ask(context: Context, delay: Long) {
    if (!Captures.store(context).sends()) return
    val jobs = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler
    val job = { JobInfo.Builder(JOB, ComponentName(context, CaptureJob::class.java)).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY) }
    // Refused once the app has used up its share of expedited jobs.
    if (delay == 0L && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && jobs.schedule(job().setExpedited(true).build()) == JobScheduler.RESULT_SUCCESS) return
    jobs.schedule(job().setMinimumLatency(delay).build())
  }

  // Answers whether to try again later. Not on the main thread.
  fun send(context: Context): Boolean {
    val store = Captures.store(context)
    val again = synchronized(round) {
      store.expire()
      sendAll(store) { Server.call(it.session, it.path, it.body) { store.unsent(it) } }
    }
    WriteWidget.redraw(context)
    return again
  }

  // Oldest first, each once.
  fun sendAll(store: CaptureStore, post: (Unsent) -> Answer?): Boolean {
    val round = SendRound()
    while (true) {
      val sent = store.next(round) ?: return round.again || store.holding()
      val answer = post(sent)
      if (sent.id == null) {
        val reads = answer?.body?.opt("reads") as? Boolean
        // Asked only once: the captures stay for the app after any other answer.
        if (reads == true) round.agreed[sent.key] = sent.body.toString() else round.full += sent.key
        when {
          reads != null -> Unit
          answer == null -> return true
          answer.status == 401 || answer.status == 403 -> store.refused(sent)
          later(answer) -> round.again = true
        }
        continue
      }
      round.tried += sent.id
      val written = answer?.body?.opt("written") as? Boolean
      when {
        written != null -> store.answered(sent, written, answer.body.optBoolean("reading"))
        answer == null -> return true
        // Too many entries this hour, which the server counts for each workspace.
        answer.status == 429 -> {
          round.full += sent.key
          round.again = true
        }
        answer.status == 401 || answer.status == 403 -> store.refused(sent)
        later(answer) -> round.again = true
        // Any other refusal is final here, and the app writes the entry.
      }
    }
  }

  // Whether the same request can succeed in a later round.
  private fun later(answer: Answer) = answer.status < 400 || answer.status == 408 || answer.status == 429 || answer.status >= 500
}

class CaptureJob : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    thread {
      val again = try {
        CaptureSend.send(applicationContext)
      } catch (_: Exception) {
        true
      }
      jobFinished(params, again)
    }
    return true
  }

  override fun onStopJob(params: JobParameters) = true
}
