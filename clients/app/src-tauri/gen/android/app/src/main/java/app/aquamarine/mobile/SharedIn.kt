package app.aquamarine.mobile

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.core.content.IntentCompat
import java.io.File
import java.io.FileNotFoundException
import java.io.InputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

// What another app shares, or null when the intent is no share. Any app can
// send any intent here, so nothing in it is trusted.
fun sharedFrom(context: Context, intent: Intent): Shared? {
  val several = intent.action == Intent.ACTION_SEND_MULTIPLE
  if (!several && intent.action != Intent.ACTION_SEND) return null
  return try {
    val files =
      if (several) IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
      else listOf(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
    val texts = if (several) intent.getCharSequenceArrayListExtra(Intent.EXTRA_TEXT) else null
    val text = texts?.joinToString("\n") ?: intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
    val shared = files.filterNotNull().map { theirs(context, it, intent.type) }
    Shared(sharedText(text, if (shared.isEmpty()) intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty() else ""), shared)
  } catch (_: RuntimeException) {
    // Its extras can't be read.
    null
  }
}

// What the person chose in the phone's photo or file picker.
fun picked(context: Context, files: List<Uri>) = Shared("", files.map { theirs(context, it, null) })

// The camera app writes here.
fun cameraFile(context: Context) = File(context.cacheDir, "capture-photo.jpg")

// Opens the photo now, so that its file can go before the next one is taken.
fun taken(photo: File): Shared {
  val name = "Photo ${SimpleDateFormat("yyyy-MM-dd HHmmss", Locale.ROOT).format(Date())}.jpg"
  val bytes = runCatching { photo.inputStream() }
  photo.delete()
  return Shared("", listOf(SharedUri(PHOTO_TYPE) { Opened(name, PHOTO_TYPE, bytes.getOrThrow()) }))
}

private fun theirs(context: Context, uri: Uri, type: String?) =
  SharedUri(type.orEmpty()) { open(AndroidFile(context.contentResolver, uri), type, context.packageName, PhoneEndings) }

// A browser sends a page's title as the subject and its address as the text.
fun sharedText(text: String, subject: String): String {
  val said = text.trim()
  val title = subject.trim()
  return if (title.isEmpty() || title in said) said else "$title\n$said".trim()
}

// Whether a file may be opened for the app that shared it. The app's own
// provider would open this app's files for anyone who knows their address.
fun mayOpen(scheme: String?, authority: String?, own: String): Boolean {
  // "10@authority" is the same provider for another user of the phone.
  val name = authority?.substringAfterLast('@') ?: return false
  return scheme == "content" && name != own && !name.startsWith("$own.")
}

// What the app that has a file answers about it. Each answer may take long.
interface TheirFile {
  val scheme: String?
  val authority: String?
  fun type(): String?
  fun name(): String?
  fun bytes(): InputStream?
}

// `shared` is the type that the share gives, `own` this app's package.
fun open(file: TheirFile, shared: String?, own: String, endings: Endings): Opened {
  if (!mayOpen(file.scheme, file.authority, own)) throw SecurityException()
  val type = file.type() ?: shared?.takeIf { '*' !in it } ?: ANY_TYPE
  val name = fileName(runCatching { file.name() }.getOrNull().orEmpty(), type, endings)
  return Opened(name, type, file.bytes() ?: throw FileNotFoundException())
}

// The endings of file names that the phone knows.
interface Endings {
  fun of(type: String): String?
  fun known(ending: String): Boolean
}

// The note shows a photo as one only if its name has the right ending, so a
// long name is cut before its ending, and a missing one is added.
fun fileName(said: String, type: String, endings: Endings): String {
  val name = said.replace(Regex("[\\p{Cntrl}/\\\\]"), " ").trim()
  val dot = name.lastIndexOf('.')
  val has = dot > 0 && endings.known(name.substring(dot + 1).lowercase(Locale.ROOT))
  val ending = if (has) name.substring(dot) else if (type == ANY_TYPE) "" else endings.of(type)?.let { ".$it" }.orEmpty()
  // Without a name the note's link would have no words.
  val stem = (if (has) name.substring(0, dot) else name).ifEmpty { CaptureKind.of(type, "").name.lowercase(Locale.ROOT) }
  return stem.take(NAME_MAX - ending.length).dropLastWhile { it.isHighSurrogate() } + ending
}

private class AndroidFile(private val resolver: ContentResolver, private val uri: Uri) : TheirFile {
  override val scheme get() = uri.scheme
  override val authority get() = uri.authority
  override fun type() = resolver.getType(uri)
  override fun name(): String? = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
  override fun bytes() = resolver.openInputStream(uri)
}

private object PhoneEndings : Endings {
  private val map = MimeTypeMap.getSingleton()
  override fun of(type: String) = map.getExtensionFromMimeType(type)
  override fun known(ending: String) = map.hasExtension(ending)
}

private const val PHOTO_TYPE = "image/jpeg"
private const val ANY_TYPE = "application/octet-stream"
private const val NAME_MAX = 200
