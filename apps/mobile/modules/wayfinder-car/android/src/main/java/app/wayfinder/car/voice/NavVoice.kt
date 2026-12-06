package app.wayfinder.car.voice

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

/**
 * Spoken directions as navigation audio: the car (or phone) dips music while they play and
 * brings it back after. Nothing is said while audio focus is refused (a phone call), each
 * direction is queued behind the one being said rather than cutting it off, and every direction
 * asked for before the engine was ready is said once it is.
 */
class NavVoice(
  context: Context,
  createTts: (Context, TextToSpeech.OnInitListener) -> TextToSpeech = { c, listener -> TextToSpeech(c, listener) },
  /**
   * Each direction as it is said, or not said and why, in the log: a test PC with no sound card
   * gets nothing out of the head unit, so `pnpm device logs` is how voice is checked (H10).
   */
  private val log: (String) -> Unit = { android.util.Log.i(app.wayfinder.car.CarVisibility.TAG, it) },
  /** Plays the chime's samples, calling back once they have played. */
  private val playTone: (ShortArray, () -> Unit) -> Unit = ::playOnAudioTrack,
) : TextToSpeech.OnInitListener {
  private val audio = context.getSystemService(AudioManager::class.java)
  private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(ATTRIBUTES).build()
  internal val tts = createTts(context.applicationContext, this)

  // The engine reports ready on the main thread while JavaScript speaks from its own, so these are
  // only touched with `lock` held.
  private val lock = Any()
  private var ready = false
  private val queued = ArrayList<String>()
  private var count = 0

  /** The utterance whose end brings the music back; a late callback from a flushed one is ignored. */
  internal var current: String? = null
    private set

  /** The voice in use: Australian English where the phone has it, else British, else the engine's own. */
  internal var locale: Locale? = null
    private set

  override fun onInit(status: Int) {
    if (status != TextToSpeech.SUCCESS) return
    synchronized(lock) {
      locale = VOICES.firstOrNull { usable(tts.setLanguage(it)) }
      tts.setAudioAttributes(ATTRIBUTES)
      tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}
        override fun onDone(utteranceId: String?) { finished(utteranceId) }
        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) { finished(utteranceId) }
      })
      ready = true
      queued.forEach { speakNow(it) }
      queued.clear()
    }
  }

  private fun usable(result: Int) = result != TextToSpeech.LANG_MISSING_DATA && result != TextToSpeech.LANG_NOT_SUPPORTED

  fun speak(text: String) {
    synchronized(lock) {
      if (!ready) {
        queued += text
        return
      }
      speakNow(text)
    }
  }

  fun stop() {
    synchronized(lock) {
      queued.clear()
      current = null
      if (ready) tts.stop()
      audio.abandonAudioFocusRequest(focus)
    }
  }

  /** Chimes playing, which hold the audio focus as speech does. */
  private var chiming = 0

  /**
   * A short two-beep chime for going over the limit, as navigation audio: music dips for it, and it
   * isn't played over a phone call.
   */
  fun chime() {
    synchronized(lock) {
      if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
        log(NOT_CHIMED)
        return
      }
      log(CHIMED)
      chiming++
    }
    playTone(chimeSamples()) {
      synchronized(lock) {
        chiming--
        // Speech that started meanwhile gives the music back when it's done.
        if (chiming == 0 && current == null) audio.abandonAudioFocusRequest(focus)
      }
    }
  }

  /** Stop, and let the speech engine go. */
  fun shutdown() {
    synchronized(lock) {
      stop()
      tts.shutdown()
    }
  }

  private fun speakNow(text: String) {
    // Refused (a phone call, or another app holding the audio): talking over it is worse than silence.
    if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
      log("$NOT_SAID$text")
      return
    }
    log("$SAID$text")
    val id = "wayfinder-directions-${++count}"
    current = id
    if (tts.speak(text, TextToSpeech.QUEUE_ADD, null, id) != TextToSpeech.SUCCESS) {
      current = null
      audio.abandonAudioFocusRequest(focus)
    }
  }

  private fun finished(utteranceId: String?) {
    synchronized(lock) {
      if (utteranceId != current) return
      current = null
      if (chiming == 0) audio.abandonAudioFocusRequest(focus)
    }
  }

  companion object {
    internal val VOICES = listOf(Locale("en", "AU"), Locale.UK, Locale.ENGLISH)
    const val SAID = "said: "
    const val NOT_SAID = "not said (another app has the audio): "
    const val CHIMED = "chimed: over the limit"
    const val NOT_CHIMED = "not chimed (another app has the audio)"

    const val CHIME_RATE = 22_050
    private const val BEEP_MS = 110
    private const val GAP_MS = 70
    private const val FADE_MS = 8

    /** Two short beeps, the second higher, faded in and out so they don't click. */
    fun chimeSamples(rate: Int = CHIME_RATE): ShortArray {
      val beep = rate * BEEP_MS / 1000
      val gap = rate * GAP_MS / 1000
      val fade = rate * FADE_MS / 1000
      val out = ShortArray(beep * 2 + gap)
      for ((start, hz) in listOf(0 to 880.0, beep + gap to 1175.0)) {
        for (i in 0 until beep) {
          val envelope = minOf(1.0, i.toDouble() / fade, (beep - 1 - i).toDouble() / fade)
          out[start + i] = (Math.sin(2 * Math.PI * hz * i / rate) * envelope * 0.6 * Short.MAX_VALUE).toInt().toShort()
        }
      }
      return out
    }

    val CHIME_ATTRIBUTES: AudioAttributes = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()

    private fun playOnAudioTrack(samples: ShortArray, done: () -> Unit) {
      val track = AudioTrack.Builder()
        .setAudioAttributes(CHIME_ATTRIBUTES)
        .setAudioFormat(
          AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(CHIME_RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build(),
        )
        .setBufferSizeInBytes(samples.size * 2)
        .setTransferMode(AudioTrack.MODE_STATIC)
        .build()
      track.write(samples, 0, samples.size)
      track.notificationMarkerPosition = samples.size
      track.setPlaybackPositionUpdateListener(
        object : AudioTrack.OnPlaybackPositionUpdateListener {
          override fun onMarkerReached(t: AudioTrack) {
            t.release()
            done()
          }
          override fun onPeriodicNotification(t: AudioTrack) {}
        },
        Handler(Looper.getMainLooper()),
      )
      track.play()
    }

    val ATTRIBUTES: AudioAttributes = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
      .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
      .build()
  }
}
