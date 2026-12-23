package app.aquamarine.mobile

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.Rect
import android.media.MediaDataSource
import android.media.MediaMetadataRetriever
import android.os.Build
import android.text.format.Formatter
import android.util.AttributeSet
import android.view.LayoutInflater
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.doOnLayout
import androidx.core.view.isVisible
import com.google.android.material.color.MaterialColors
import java.nio.ByteBuffer

// The photos and files in the capture box, in one row that scrolls sideways.
class FilesView(context: Context, attributes: AttributeSet) : HorizontalScrollView(context, attributes) {
  var onRemove: (BoxFile) -> Unit = {}
  // Reads a file's sealed copy, off the main thread.
  var read: (BoxFile) -> ByteArray? = { null }
  // Takes the focus when the last piece is removed.
  var after: View? = null

  private val row = LinearLayout(context)
  private val pieces = LinkedHashMap<BoxFile, Piece>()

  init {
    isHorizontalScrollBarEnabled = false
    addView(row, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
  }

  fun show(files: List<BoxFile>) {
    val wasEmpty = pieces.isEmpty()
    for (gone in pieces.keys - files.toSet()) drop(gone)
    var added: View? = null
    var missing: View? = null
    files.forEachIndexed { at, file ->
      val piece = pieces.getOrPut(file) { Piece(file).also { row.addView(it.view, at); if (!wasEmpty) added = it.view } }
      val was = piece.missing
      piece.update()
      if (piece.missing && !was) missing = piece.view
    }
    isVisible = files.isNotEmpty()
    val next = missing ?: added ?: return
    // A reason or a name can make the piece wider.
    doOnLayout { post { next.requestRectangleOnScreen(Rect(0, 0, next.width, next.height), true) } }
  }

  private fun drop(file: BoxFile) {
    val piece = pieces.remove(file) ?: return
    val at = row.indexOfChild(piece.view)
    val next = (row.getChildAt(at + 1) ?: row.getChildAt(at - 1))?.findViewById<View>(R.id.capture_remove) ?: after
    val focused = piece.remove.isFocused
    val read = piece.remove.isAccessibilityFocused
    row.removeViewAt(at)
    if (focused) next?.requestFocus()
    if (read) next?.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
  }

  // What is read out of a photo, video or sound to show it.
  private class Look(val picture: Bitmap?, val length: Long?)

  private inner class Piece(private val file: BoxFile) {
    val view: View = LayoutInflater.from(context).inflate(R.layout.capture_piece, row, false)
    val remove: View = view.findViewById(R.id.capture_remove)
    private val thumbnail = view.findViewById<View>(R.id.capture_thumbnail)
    private val picture = view.findViewById<ImageView>(R.id.capture_picture)
    private val length = view.findViewById<TextView>(R.id.capture_length)
    private val named = view.findViewById<View>(R.id.capture_named)
    private val note = view.findViewById<TextView>(R.id.capture_file_note)
    private var kind = CaptureKind.FILE
    private var name = ""
    private var asked = false
    private var look: Look? = null
    // As last drawn.
    var missing = false
      private set

    init {
      thumbnail.clipToOutline = true
      remove.setOnClickListener { onRemove(file) }
    }

    // The file's name and type are known once the other app has opened it.
    private fun label() {
      val next = file.name.ifEmpty { context.getString(R.string.capture_file) }
      val nextKind = CaptureKind.of(file.type, file.name)
      if (next == name && nextKind == kind) return
      name = next
      kind = nextKind
      view.findViewById<TextView>(R.id.capture_file_name).text = name
      view.findViewById<ImageView>(R.id.capture_glyph).setImageResource(if (kind == CaptureKind.SOUND) R.drawable.capture_sound else R.drawable.capture_file)
      remove.contentDescription = context.getString(R.string.capture_file_remove, name)
    }

    fun update() {
      label()
      missing = file.missing
      if (file.state == FileState.READY && kind != CaptureKind.FILE && !asked) {
        asked = true
        val size = dp(THUMBNAIL)
        val kind = kind
        // A picture too large for the memory throws an Error.
        Captures.Looks.run({ runCatching { read(file)?.let { lookAt(it, kind, size) } }.getOrNull() ?: Look(null, null) }) {
          look = it
          update()
        }
      }
      // A photo or video that can't be shown gets its name, like any file.
      val pictured = (kind == CaptureKind.PHOTO || kind == CaptureKind.VIDEO) && !missing && look.let { it == null || it.picture != null }
      val time = look?.length?.let(::lengthText)
      thumbnail.isVisible = pictured
      named.isVisible = !pictured
      if (pictured) {
        picture.setImageBitmap(look?.picture)
        length.isVisible = time != null
        length.text = time
        val adding = context.getString(R.string.capture_file_adding).takeIf { file.state == FileState.COPYING }
        thumbnail.contentDescription = listOfNotNull(name, time, adding).joinToString(", ")
        return
      }
      note.text = when (file.state) {
        FileState.COPYING -> context.getString(R.string.capture_file_adding)
        FileState.READY -> time ?: sizeText(file.stored?.size ?: 0)
        FileState.TOO_LARGE -> context.getString(R.string.capture_file_too_large)
        FileState.NO_ROOM -> context.getString(R.string.capture_file_no_room)
        FileState.PHONE_FULL -> context.getString(R.string.capture_file_phone_full)
        FileState.FAILED -> context.getString(R.string.capture_file_failed)
      }
      note.setTextColor(MaterialColors.getColor(note, if (missing) R.attr.captureProblem else R.attr.captureInk3))
    }
  }

  // The box's limits count 1024 KB to a MB. Android's own text does so only
  // before version 8.
  private fun sizeText(size: Long): String {
    val shown = when {
      Build.VERSION.SDK_INT < Build.VERSION_CODES.O -> size
      size >= 1L shl 20 -> size * 1_000_000 shr 20
      size >= 1L shl 10 -> size * 1000 shr 10
      else -> size
    }
    return Formatter.formatShortFileSize(context, shown)
  }

  private fun lookAt(bytes: ByteArray, kind: CaptureKind, size: Int): Look {
    if (kind == CaptureKind.PHOTO) return Look(decode(bytes, size), null)
    val media = MediaMetadataRetriever()
    try {
      media.setDataSource(Bytes(bytes))
      val length = media.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
      if (kind == CaptureKind.SOUND) return Look(null, length)
      // The frame fits inside the size asked for, and the thumbnail crops it.
      val frame =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) media.getScaledFrameAtTime(-1, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 2 * size, 2 * size)
        else media.frameAtTime
      return Look(frame, length)
    } finally {
      media.release()
    }
  }

  private class Bytes(private val bytes: ByteArray) : MediaDataSource() {
    override fun getSize() = bytes.size.toLong()

    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
      if (position >= bytes.size) return -1
      val count = minOf(size.toLong(), bytes.size - position).toInt()
      bytes.copyInto(buffer, offset, position.toInt(), position.toInt() + count)
      return count
    }

    override fun close() {}
  }

  private fun decode(bytes: ByteArray, size: Int): Bitmap? {
    // Turns the photo as its camera says, which BitmapFactory doesn't.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      return ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(bytes))) { decoder, info, _ ->
        decoder.setTargetSampleSize(sample(info.size.width, info.size.height, size))
      }
    }
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    options.inSampleSize = sample(options.outWidth, options.outHeight, size)
    options.inJustDecodeBounds = false
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
  }

  // Keeps the short side at least `size` long.
  private fun sample(width: Int, height: Int, size: Int) = maxOf(1, minOf(width, height) / size)

  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

  private companion object {
    const val THUMBNAIL = 56
  }
}
