package app.aquamarine.mobile

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

// Where a request goes and who it is from.
class Session(val server: String, val token: String, val account: String)

// `body` is null unless the server did what was asked and said so in JSON.
class Answer(val status: Int, val body: JSONObject?)

// The requests that the app's own Kotlin code makes, with no page open.
object Server {
  private const val TIMEOUT = 20_000
  private const val ANSWER_MAX = 4 * 1024 * 1024

  fun online(context: Context) =
    (context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).activeNetwork != null

  // Unlike `online`, false for a network without internet access, such as one
  // that still asks the person to sign in.
  fun connected(context: Context): Boolean {
    val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    return manager.getNetworkCapabilities(manager.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
  }

  // A POST with `body`, else a GET. Null when the server could not be
  // reached, after `unsent` if none of `body` can have left. Exceptions are
  // dropped unlogged, because one from the connection can quote a header. Not
  // on the main thread.
  fun call(session: Session, path: String, body: JSONObject?, unsent: () -> Unit = {}): Answer? {
    var sending = false
    return try {
      // The cast refuses any address that is not https.
      val connection = URL(session.server + "/api/v1" + path).openConnection() as HttpsURLConnection
      try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = TIMEOUT
        connection.readTimeout = TIMEOUT
        connection.useCaches = false
        connection.setRequestProperty("Accept", "application/json")
        connection.setRequestProperty("Authorization", "Bearer ${session.token}")
        connection.setRequestProperty("X-Aquamarine-Account", session.account)
        connection.setRequestProperty("X-Aquamarine-Client", "android")
        if (body != null) {
          val bytes = body.toString().toByteArray()
          connection.requestMethod = "POST"
          connection.doOutput = true
          connection.setRequestProperty("Content-Type", "application/json")
          // A body of fixed length is never sent twice by the connection itself.
          connection.setFixedLengthStreamingMode(bytes.size)
          connection.outputStream.use {
            sending = true
            it.write(bytes)
          }
        }
        val status = connection.responseCode
        Answer(status, if (status in 200..201) runCatching { JSONObject(connection.inputStream.use(::read)) }.getOrNull() else null)
      } finally {
        connection.disconnect()
      }
    } catch (_: Exception) {
      if (!sending) unsent()
      null
    }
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
