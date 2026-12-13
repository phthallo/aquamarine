package app.aquamarine.mobile

import android.content.ActivityNotFoundException
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import java.io.FileNotFoundException
import java.lang.ref.WeakReference
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicBoolean

// The workspace folder on Android: a folder the person picked with the
// system folder picker (Storage Access Framework), so other apps can read
// the notes too. Called from Rust over JNI (src/android_folder.rs) on a
// command thread. Paths are relative to the picked tree and use "/".
object WorkspaceFolder {
  private const val EXTERNAL_STORAGE = "com.android.externalstorage.documents"
  private const val ACCESS = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION

  private lateinit var appContext: Context
  private var activity: WeakReference<ComponentActivity>? = null
  private var launcher: ActivityResultLauncher<Uri?>? = null
  private var pending: ((Uri?) -> Unit)? = null
  private val picking = AtomicBoolean(false)
  // Trees picked since the app started; kept ones are in the persisted grants.
  private val picked = mutableSetOf<Uri>()

  fun register(activity: ComponentActivity) {
    appContext = activity.applicationContext
    this.activity = WeakReference(activity)
    launcher = activity.registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
      pending?.invoke(uri)
      pending = null
    }
  }

  private val resolver: ContentResolver get() = appContext.contentResolver

  // The picked tree's URI, or null when the picker was cancelled.
  @JvmStatic
  fun pick(): String? {
    val launcher = launcher ?: throw IllegalStateException("the app window is not open")
    if (!picking.compareAndSet(false, true)) throw IllegalStateException("the folder picker is already open")
    try {
      val done = CountDownLatch(1)
      var tree: Uri? = null
      var noPicker = false
      Handler(Looper.getMainLooper()).post {
        pending = { uri ->
          tree = uri
          done.countDown()
        }
        try {
          launcher.launch(null)
        } catch (_: ActivityNotFoundException) {
          pending = null
          noPicker = true
          done.countDown()
        }
      }
      done.await()
      if (noPicker) throw IllegalStateException("This phone has no folder picker.")
      val uri = tree ?: return null
      synchronized(picked) { picked.add(uri) }
      return uri.toString()
    } finally {
      picking.set(false)
    }
  }

  // Keeps access to the tree after a restart.
  @JvmStatic
  fun keep(tree: String) {
    resolver.takePersistableUriPermission(granted(tree), ACCESS)
  }

  @JvmStatic
  fun read(tree: String, path: String): ByteArray {
    val uri = find(granted(tree), path) ?: throw FileNotFoundException(path)
    return resolver.openInputStream(uri)?.use { it.readBytes() } ?: throw FileNotFoundException(path)
  }

  // Makes the file if it is missing; its folder must exist.
  @JvmStatic
  fun write(tree: String, path: String, bytes: ByteArray) {
    val root = granted(tree)
    val uri = find(root, path) ?: run {
      val (parent, name) = split(path)
      val folder = find(root, parent) ?: throw FileNotFoundException(parent)
      // octet-stream keeps the name as given; a text type may get ".txt" added.
      DocumentsContract.createDocument(resolver, folder, "application/octet-stream", name)
        ?: throw FileNotFoundException(path)
    }
    resolver.openOutputStream(uri, "wt")?.use { it.write(bytes) } ?: throw FileNotFoundException(path)
  }

  // Makes the folder and any missing parents.
  @JvmStatic
  fun mkdir(tree: String, path: String) {
    val root = granted(tree)
    var at = ""
    for (name in segments(path)) {
      val next = if (at.isEmpty()) name else "$at/$name"
      if (find(root, next) == null) {
        val parent = find(root, at) ?: throw FileNotFoundException(at)
        DocumentsContract.createDocument(resolver, parent, Document.MIME_TYPE_DIR, name)
          ?: throw FileNotFoundException(next)
      }
      at = next
    }
  }

  // Each entry as "d/name" for a folder or "f/name" for a file.
  @JvmStatic
  fun list(tree: String, path: String): Array<String> {
    val root = granted(tree)
    val uri = find(root, path) ?: throw FileNotFoundException(path)
    val children = DocumentsContract.buildChildDocumentsUriUsingTree(root, DocumentsContract.getDocumentId(uri))
    val out = mutableListOf<String>()
    resolver.query(children, arrayOf(Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE), null, null, null)?.use { c ->
      while (c.moveToNext()) {
        val kind = if (c.getString(1) == Document.MIME_TYPE_DIR) "d" else "f"
        out.add("$kind/${c.getString(0)}")
      }
    }
    return out.toTypedArray()
  }

  @JvmStatic
  fun remove(tree: String, path: String) {
    val uri = find(granted(tree), path) ?: return
    DocumentsContract.deleteDocument(resolver, uri)
  }

  // Replaces `to` with `from`; both in the same folder. The system has no
  // atomic replace, so an existing `to` is deleted first.
  @JvmStatic
  fun rename(tree: String, from: String, to: String) {
    val root = granted(tree)
    val (fromParent, _) = split(from)
    val (toParent, name) = split(to)
    if (fromParent != toParent) throw IllegalArgumentException("a rename stays in one folder")
    val source = find(root, from) ?: throw FileNotFoundException(from)
    find(root, to)?.let { DocumentsContract.deleteDocument(resolver, it) }
    DocumentsContract.renameDocument(resolver, source, name) ?: throw FileNotFoundException(to)
  }

  // Shows the folder in the phone's file manager.
  @JvmStatic
  fun open(tree: String, path: String) {
    val activity = activity?.get() ?: throw IllegalStateException("the app window is not open")
    val uri = find(granted(tree), path) ?: throw FileNotFoundException(path)
    val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, Document.MIME_TYPE_DIR).addFlags(ACCESS)
    activity.runOnUiThread {
      try {
        activity.startActivity(intent)
      } catch (_: ActivityNotFoundException) {
        // No file manager on this phone opens folders; nothing to show.
      }
    }
  }

  // Only a tree the person picked: kept, or picked since the app started.
  private fun granted(tree: String): Uri {
    val uri = Uri.parse(tree)
    val kept = resolver.persistedUriPermissions.any { it.uri == uri && it.isWritePermission }
    if (!kept && synchronized(picked) { uri !in picked }) throw SecurityException("the workspace folder was not picked")
    return uri
  }

  private fun segments(path: String): List<String> {
    val parts = path.split("/").filter { it.isNotEmpty() }
    if (parts.any { it == "." || it == ".." }) throw IllegalArgumentException("the path leaves the workspace folder")
    return parts
  }

  private fun split(path: String): Pair<String, String> {
    val parts = segments(path)
    if (parts.isEmpty()) throw IllegalArgumentException("no file name")
    return Pair(parts.dropLast(1).joinToString("/"), parts.last())
  }

  // The document at `path` in the tree, or null when there is none.
  private fun find(tree: Uri, path: String): Uri? {
    val parts = segments(path)
    var id = DocumentsContract.getTreeDocumentId(tree)
    if (tree.authority == EXTERNAL_STORAGE) {
      // Its document ids are "volume:path", so a path needs no walk.
      if (parts.isNotEmpty()) id = (if (id.endsWith(":")) id else "$id/") + parts.joinToString("/")
      val uri = DocumentsContract.buildDocumentUriUsingTree(tree, id)
      return if (exists(uri)) uri else null
    }
    for (name in parts) id = child(tree, id, name) ?: return null
    return DocumentsContract.buildDocumentUriUsingTree(tree, id)
  }

  private fun child(tree: Uri, parent: String, name: String): String? {
    val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent)
    resolver.query(children, arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { c ->
      while (c.moveToNext()) if (c.getString(1) == name) return c.getString(0)
    }
    return null
  }

  private fun exists(uri: Uri): Boolean =
    try {
      resolver.query(uri, arrayOf(Document.COLUMN_DOCUMENT_ID), null, null, null)?.use { it.moveToFirst() } ?: false
    } catch (_: FileNotFoundException) {
      false
    } catch (_: IllegalArgumentException) {
      false
    }
}
