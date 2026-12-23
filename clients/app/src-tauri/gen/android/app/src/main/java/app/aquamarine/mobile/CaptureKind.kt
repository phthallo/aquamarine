package app.aquamarine.mobile

import java.util.Locale

// CaptureKindTest.kt checks these and the limits in CaptureBox against
// capture_kinds.fixture.json, which the other capture boxes share.
enum class CaptureKind(private val family: String, private val extensions: Set<String>) {
  PHOTO("image/", setOf("avif", "bmp", "gif", "heic", "heif", "jpeg", "jpg", "png", "svg", "webp")),
  VIDEO("video/", setOf("3gp", "avi", "m4v", "mkv", "mov", "mp4", "webm")),
  SOUND("audio/", setOf("aac", "amr", "flac", "m4a", "mp3", "oga", "ogg", "opus", "wav")),
  FILE("", emptySet());

  companion object {
    fun of(type: String, name: String): CaptureKind {
      val said = type.lowercase(Locale.ROOT)
      // Apps send the second one for any file they don't know.
      if (said.isNotEmpty() && said != "application/octet-stream") return entries.first { said.startsWith(it.family) }
      val extension = name.substringAfterLast('.', "").lowercase(Locale.ROOT)
      return entries.firstOrNull { extension in it.extensions } ?: FILE
    }
  }
}

// How long a video or sound is, such as 1:48.
fun lengthText(milliseconds: Long): String {
  val seconds = milliseconds / 1000
  val rest = "%02d".format(seconds % 60)
  return if (seconds < 3600) "${seconds / 60}:$rest" else "${seconds / 3600}:${"%02d".format(seconds / 60 % 60)}:$rest"
}
