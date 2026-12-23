package app.aquamarine.mobile

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.content.ContextCompat

// What this phone can turn speech into text with, best first. Nothing here is
// logged, and no audio reaches the app.
fun recognisers(context: Context, level: (Float) -> Unit = {}): List<Recogniser> {
  val local = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
  return listOfNotNull(
    if (local) PhoneRecogniser(context, null, "", level) else null,
    chosenService(context)?.let { (service, name) -> PhoneRecogniser(context, service, name, level) }
  )
}

// The service that Android itself uses, so that the question before the first
// recording names the one that gets the audio.
private fun chosenService(context: Context): Pair<ComponentName, String>? {
  val packages = context.packageManager
  val services = packages.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), 0).map { it.serviceInfo }
  // Settings.Secure.VOICE_RECOGNITION_SERVICE, which SpeechRecognizer reads too.
  val chosen = Settings.Secure.getString(context.contentResolver, "voice_recognition_service")?.let(ComponentName::unflattenFromString)
  val service = services.find { ComponentName(it.packageName, it.name) == chosen } ?: services.firstOrNull() ?: return null
  return ComponentName(service.packageName, service.name) to service.applicationInfo.loadLabel(packages).toString()
}

// Without a `service` it is the recogniser that keeps the audio on the phone.
private class PhoneRecogniser(
  private val context: Context,
  private val service: ComponentName?,
  override val name: String,
  private val level: (Float) -> Unit
) : Recogniser {
  override val local get() = service == null
  override val id get() = service?.packageName.orEmpty()

  // One for each session, so that a late result can't reach the next one.
  private var current: SpeechRecognizer? = null
  // Android binds to the service after the call, so this one is kept until the box closes.
  private var helper: SpeechRecognizer? = null

  private fun create(): SpeechRecognizer =
    if (service == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
    else SpeechRecognizer.createSpeechRecognizer(context, service)

  private fun intent(language: String?) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
    putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
    if (language != null) putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY)
      putExtra(RecognizerIntent.EXTRA_MASK_OFFENSIVE_WORDS, false)
    }
  }

  override fun languages(then: (Languages?) -> Unit) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return then(null)
    val recogniser = helper ?: create().also { helper = it }
    recogniser.checkRecognitionSupport(intent(null), ContextCompat.getMainExecutor(context), object : RecognitionSupportCallback {
      override fun onSupportResult(support: RecognitionSupport) =
        then(Languages(support.installedOnDeviceLanguages, support.pendingOnDeviceLanguages, support.supportedOnDeviceLanguages))

      override fun onError(error: Int) = then(null)
    })
  }

  override fun download(language: String) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) helper?.triggerModelDownload(intent(language))
  }

  override fun start(language: String?, hearing: Hearing) {
    current = create().apply {
      setRecognitionListener(Listener(hearing, level))
      startListening(intent(language))
    }
  }

  override fun stop() {
    current?.stopListening()
  }

  override fun close() {
    current?.destroy()
    current = null
  }

  override fun release() {
    close()
    helper?.destroy()
    helper = null
  }
}

private class Listener(private val hearing: Hearing, private val level: (Float) -> Unit) : RecognitionListener {
  override fun onReadyForSpeech(params: Bundle?) {
    hearing.alive()
    hearing.ready()
  }

  override fun onRmsChanged(rmsdB: Float) {
    hearing.alive()
    level(rmsdB)
  }

  override fun onPartialResults(partialResults: Bundle?) {
    hearing.alive()
    hearing.words(best(partialResults))
  }

  override fun onResults(results: Bundle?) = hearing.done(best(results))

  override fun onError(error: Int) = hearing.failed(when (error) {
    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> Failure.OFFLINE
    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> Failure.SILENT
    SpeechRecognizer.ERROR_RECOGNIZER_BUSY, SpeechRecognizer.ERROR_TOO_MANY_REQUESTS -> Failure.BUSY
    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> Failure.NOT_ALLOWED
    SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> Failure.LANGUAGE
    else -> Failure.OTHER
  })

  override fun onBeginningOfSpeech() = hearing.alive()
  override fun onBufferReceived(buffer: ByteArray?) = hearing.alive()
  override fun onEndOfSpeech() = hearing.alive()
  override fun onEvent(eventType: Int, params: Bundle?) = hearing.alive()

  private fun best(results: Bundle?) = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
}
