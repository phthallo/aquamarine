package app.aquatic.android

import android.content.Context

// The only thing the app stores itself. Everything else lives on the server.
object Server {
    private const val PREFS = "aquatic"
    private const val KEY = "server"

    fun get(context: Context): String? =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)

    fun set(context: Context, url: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, url.trimEnd('/')).apply()
    }
}
