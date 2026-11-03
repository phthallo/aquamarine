package app.aquatic.android

import android.content.Intent
import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

// Asks for the server address once, then hands over to the web app.
class SetupActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Server.get(this)?.let {
            startMain()
            return
        }
        setContentView(R.layout.activity_setup)
        val server = findViewById<EditText>(R.id.server)
        val status = findViewById<TextView>(R.id.status)
        findViewById<Button>(R.id.continue_button).setOnClickListener {
            val value = server.text.toString().trim()
            if (!value.startsWith("http://") && !value.startsWith("https://")) {
                status.text = getString(R.string.setup_invalid)
                return@setOnClickListener
            }
            Server.set(this, value)
            startMain()
        }
    }

    private fun startMain() {
        startActivity(Intent(this, MainActivity::class.java))
        finish()
    }
}
