package app.aquamarine.mobile

import android.app.Activity
import android.text.InputType
import android.view.View
import android.view.WindowManager
import android.widget.EditText
import android.widget.FrameLayout
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import java.lang.ref.WeakReference
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicBoolean

// Asks for the account key's recovery code in a native dialog, so the page
// never holds it, as the desktop's recovery window does. Called from Rust
// over JNI (src/keys/android_recovery.rs) on a command thread, which waits
// for the answer.
object RecoveryCode {
  @Volatile
  var activity: WeakReference<Activity>? = null

  private val open = AtomicBoolean(false)

  // The code, or null when the dialog was cancelled.
  @JvmStatic
  fun ask(): String? {
    val activity = activity?.get()
    if (activity == null || activity.isFinishing) throw IllegalStateException("the app window is not open")
    if (!open.compareAndSet(false, true)) throw IllegalStateException("the recovery code dialog is already open")
    try {
      return show(activity)
    } finally {
      open.set(false)
    }
  }

  private fun show(activity: Activity): String? {
    val done = CountDownLatch(1)
    var code: String? = null
    activity.runOnUiThread {
      val input = EditText(activity).apply {
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        hint = "XXXX-XXXX-…"
      }
      val pad = (20 * activity.resources.displayMetrics.density).toInt()
      val frame = FrameLayout(activity).apply {
        setPadding(pad, pad / 2, pad, 0)
        addView(input)
      }
      val dialog = MaterialAlertDialogBuilder(activity)
        .setTitle("Recovery code")
        .setView(frame)
        .setPositiveButton("Recover") { _, _ ->
          code = input.text.toString()
          input.text.clear()
        }
        .setNegativeButton("Cancel", null)
        .setOnDismissListener { done.countDown() }
        .create()
      dialog.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE)
      dialog.show()
      input.requestFocus()
    }
    done.await()
    return code?.takeIf { it.isNotBlank() }
  }
}
