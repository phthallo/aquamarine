package app.aquamarine.android

import android.content.Intent
import android.provider.OpenableColumns
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

// Hands text shared from another app, or a Markdown file opened with the
// app, to Dart. Dart opens shared text in Capture and a file as a new page.
class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "app.aquamarine/share").setMethodCallHandler { call, result ->
            when (call.method) {
                "sharedText" -> {
                    val text = if (intent?.action == Intent.ACTION_SEND) intent.getStringExtra(Intent.EXTRA_TEXT) else null
                    intent?.removeExtra(Intent.EXTRA_TEXT)
                    result.success(text)
                }
                "openedNote" -> result.success(openedNote())
                else -> result.notImplemented()
            }
        }
    }

    private fun openedNote(): Map<String, String>? {
        if (intent?.action != Intent.ACTION_VIEW) return null
        val uri = intent.data ?: return null
        intent.data = null
        val text = try {
            contentResolver.openInputStream(uri)?.use { stream ->
                stream.readBytes().take(2 * 1024 * 1024).toByteArray().toString(Charsets.UTF_8)
            } ?: return null
        } catch (e: Exception) {
            return null
        }
        var name = uri.lastPathSegment ?: "Note"
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) name = cursor.getString(0) ?: name
        }
        return mapOf("name" to name.removeSuffix(".md").removeSuffix(".markdown"), "text" to text)
    }
}
