package app.aquatic.android

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity

// Receives text shared from other apps and opens the capture screen with it.
class ShareActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val server = Server.get(this)
        val text = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
        if (server == null) {
            Toast.makeText(this, R.string.share_not_set_up, Toast.LENGTH_SHORT).show()
        } else {
            val url = Uri.parse("$server/capture").buildUpon().appendQueryParameter("text", text).build().toString()
            startActivity(Intent(this, MainActivity::class.java).apply {
                putExtra("location", url)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            })
        }
        finish()
    }
}
