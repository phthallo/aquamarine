package app.aquamarine.mobile

import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.webkit.JavaScriptReplyProxy
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.UnifiedPush
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage
import org.unifiedpush.android.connector.data.ResolvedDistributor

// Web push on Android, through the person's UnifiedPush app or Google Play
// services. src/android_push.ts asks for it and sends the endpoint to the
// server. Never log an endpoint, a key or a message.
object DevicePush {
  private const val PREFS = "push"
  private const val ACCOUNT = "account"
  // tauri-plugin-notification makes this one at every start.
  private const val PLUGIN_CHANNEL = "default"

  private val main = Handler(Looper.getMainLooper())
  // The connector's database and key store calls, in the order they were asked for.
  private val work = Executors.newSingleThreadExecutor()
  // Main thread only.
  private var page: JavaScriptReplyProxy? = null

  // One message of src/android_push.ts `Message`, on the main thread.
  fun take(activity: MainActivity, json: String, reply: JavaScriptReplyProxy) {
    page = reply
    val message = try {
      JSONObject(json)
    } catch (_: JSONException) {
      return
    }
    val context = activity.applicationContext
    when (message.optString("do")) {
      "register" -> register(activity, message.optString("key"), message.optString("account"), message.optBoolean("ask"))
      "unregister" -> {
        forget(context)
        // An exception on the executor would end the app.
        work.execute { runCatching { UnifiedPush.unregister(context) } }
      }
      "clear" -> forget(context)
      "read" -> close(context, message.optJSONArray("ids") ?: JSONArray())
      "show" -> Notice.parse(json)?.let { show(context, it) }
    }
  }

  // Only `ask` may open the chooser between several UnifiedPush apps.
  private fun register(activity: MainActivity, key: String, account: String, ask: Boolean) {
    val context = activity.applicationContext
    save(context, account)
    val chosen = { found: Boolean ->
      work.execute {
        // Signed out or switched while the chooser was open.
        if (!found || account(context) != account) tell(null)
        else try {
          UnifiedPush.register(context, vapid = key)
        } catch (_: Exception) {
          tell(null)
        }
      }
    }
    work.execute {
      if (ask) main.post { UnifiedPush.tryUseCurrentOrDefaultDistributor(activity, chosen) }
      else chosen(runCatching { UnifiedPush.getSavedDistributor(context) != null || useOnly(context) }.getOrDefault(false))
    }
  }

  private fun useOnly(context: Context): Boolean {
    val only = UnifiedPush.resolveDefaultDistributor(context) as? ResolvedDistributor.Found ?: return false
    UnifiedPush.saveDistributor(context, only.packageName)
    return true
  }

  // The endpoint for the server, or null when this phone has none.
  fun tell(endpoint: PushEndpoint?) {
    val keys = endpoint?.pubKeySet
    val json = JSONObject()
    if (endpoint != null && keys != null) {
      json.put("endpoint", endpoint.url).put("keys", JSONObject().put("p256dh", keys.pubKey).put("auth", keys.auth))
    }
    main.post { page?.postMessage(json.toString()) }
  }

  // A push shows only for the workspace that this phone is registered for.
  @Synchronized
  fun received(context: Context, json: String) {
    val account = account(context) ?: return
    val notice = Notice.parse(json) ?: return
    if (notice.account == null || notice.account == account) show(context, notice)
  }

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun account(context: Context) = prefs(context).getString(ACCOUNT, null)

  @Synchronized
  private fun save(context: Context, account: String) = prefs(context).edit().putString(ACCOUNT, account).apply()

  @Synchronized
  private fun forget(context: Context) {
    prefs(context).edit().remove(ACCOUNT).apply()
    NotificationManagerCompat.from(context).cancelAll()
  }

  private fun close(context: Context, ids: JSONArray) {
    channels(context)
    val shown = NotificationManagerCompat.from(context)
    for (i in 0 until ids.length()) shown.cancel(ids.optString(i), 0)
  }

  private fun channels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(NotificationManager::class.java)
    manager.createNotificationChannels(listOf(
      NotificationChannel(Notice.REMINDERS, context.getString(R.string.channel_reminders), NotificationManager.IMPORTANCE_HIGH),
      NotificationChannel(Notice.REVIEWS, context.getString(R.string.channel_reviews), NotificationManager.IMPORTANCE_DEFAULT)
    ))
    manager.deleteNotificationChannel(PLUGIN_CHANNEL)
  }

  // The id is the tag, so one that a sync and a push both bring shows once.
  // A workflow's notice that gets another title comes with a new body, and
  // alerts again.
  @SuppressLint("MissingPermission")
  private fun show(context: Context, notice: Notice) {
    val manager = NotificationManagerCompat.from(context)
    if (!manager.areNotificationsEnabled()) return
    channels(context)
    val open = notice.path?.let { MainActivity.openIntent(context, it) }
      ?: context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
    val tap = PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val reminder = notice.channel == Notice.REMINDERS
    val shown = manager.activeNotifications.find { it.tag == notice.id }
      ?.notification?.extras?.getCharSequence(NotificationCompat.EXTRA_TEXT)?.toString()
    manager.notify(notice.id, 0, NotificationCompat.Builder(context, notice.channel)
      .setSmallIcon(R.drawable.notification)
      .setContentTitle(notice.title)
      .setContentText(notice.body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(notice.body))
      .setCategory(if (reminder) NotificationCompat.CATEGORY_REMINDER else NotificationCompat.CATEGORY_STATUS)
      .setPriority(if (reminder) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
      .setContentIntent(tap)
      .setAutoCancel(true)
      .setOnlyAlertOnce(shown == notice.body)
      .build())
  }
}

// Bound by the connector for each push, with no activity and no web view.
class DevicePushService : PushService() {
  override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) = DevicePush.tell(endpoint)

  // The connector also hands over what it could not decrypt, which anyone who
  // has the endpoint can send.
  override fun onMessage(message: PushMessage, instance: String) {
    if (message.decrypted) DevicePush.received(applicationContext, message.content.toString(Charsets.UTF_8))
  }

  override fun onRegistrationFailed(reason: FailedReason, instance: String) = DevicePush.tell(null)

  override fun onUnregistered(instance: String) = DevicePush.tell(null)
}
