package app.aquamarine.mobile

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import androidx.webkit.JavaScriptReplyProxy
import java.io.File
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import javax.crypto.AEADBadTagException
import org.json.JSONException
import org.json.JSONObject

// The one CaptureStore, shared by the box, the widgets and the page. Never
// log a capture.
object Captures : CaptureWork {
  private val main = Handler(Looper.getMainLooper())
  // Sealing asks the Keystore, which can take seconds the first time.
  private val worker = Executors.newSingleThreadExecutor()
  private var store: CaptureStore? = null

  // Main thread only.
  private var page: JavaScriptReplyProxy? = null
  private var boxes: CaptureBoxes? = null

  // `context` is the application's.
  fun boxes(context: Context) = boxes ?: CaptureBoxes(
    store(context), System::currentTimeMillis, this, Copies, { time, task -> main.postDelayed(task, time) },
    { CaptureSend.ask(context, it) }, { WriteWidget.redraw(context) }
  ).also { boxes = it }

  @Synchronized
  fun store(context: Context): CaptureStore = store
    ?: CaptureStore(File(context.noBackupFilesDir, "captures"), ::seal, ::open, System::currentTimeMillis).also { store = it }

  override fun <T> run(task: () -> T, then: (T) -> Unit) = worker.run(task, then)

  // Reading another app's file can wait for its download, or for ever.
  private object Copies : CaptureWork {
    private val workers = Executors.newCachedThreadPool()
    override fun <T> run(task: () -> T, then: (T) -> Unit) = workers.run(task, then)
  }

  // Thumbnails. One at a time, because each holds a whole file in memory.
  object Looks : CaptureWork {
    private val worker = Executors.newSingleThreadExecutor()
    override fun <T> run(task: () -> T, then: (T) -> Unit) = worker.run(task, then)
  }

  private fun <T> Executor.run(task: () -> T, then: (T) -> Unit) = execute {
    val result = task()
    main.post { then(result) }
  }

  // One message of src/android_capture.ts, on the main thread.
  fun take(context: Context, json: String, reply: JavaScriptReplyProxy) {
    page = reply
    val message = try {
      JSONObject(json)
    } catch (_: JSONException) {
      return
    }
    run({
      try {
        store(context).answer(message)
      } catch (_: Exception) {
        // An exception on the worker would end the app.
        null
      }
    }) { answer ->
      if (message.optString("do") != "file") WriteWidget.redraw(context)
      answer?.optJSONArray("entries")?.let { entries ->
        boxes(context).taken((0 until entries.length()).map { entries.getJSONObject(it).getString("id") }.toSet())
      }
      // Android ignores it when the app isn't in front. The next box has it then.
      if (message.optString("do") == "target") boxes(context).claim { context.startActivity(writeIntent(context).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
      if (message.has("ask")) reply.postMessage(JSONObject().put("ask", message.get("ask")).put("answer", answer ?: JSONObject()).toString())
    }
  }

  // The app came to the front: the page asks for what waits, and for what was
  // sent while it was closed.
  fun look(context: Context) {
    if (store(context).holds()) page?.postMessage(JSONObject().put("look", true).toString())
  }

  // The length of the IV, the IV, then the ciphertext.
  private fun seal(plain: ByteArray): ByteArray {
    val (iv, sealed) = KeyFiles.seal(plain)
    return byteArrayOf(iv.size.toByte()) + iv + sealed
  }

  private fun open(bytes: ByteArray): ByteArray {
    val end = 1 + (bytes.firstOrNull()?.toInt() ?: 0)
    if (end !in 2 until bytes.size) throw AEADBadTagException()
    return KeyFiles.open(bytes.copyOfRange(1, end), bytes.copyOfRange(end, bytes.size))
  }
}
