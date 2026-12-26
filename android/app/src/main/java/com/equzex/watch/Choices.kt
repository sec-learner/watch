package com.equzex.watch

import android.content.SharedPreferences
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.util.Log
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import com.equzex.watch.net.REACTIONS
import com.equzex.watch.net.emojiIn
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.min
import kotlin.math.sin

/** Choices of one person, kept on this phone. Mirrors web/src/prefs.ts. */
class Choices(private val prefs: SharedPreferences) {
	private inner class Kept<T>(private val key: String, first: T, private val save: SharedPreferences.Editor.(String, T) -> Unit) {
		private val state: MutableState<T> = mutableStateOf(first)
		operator fun getValue(o: Any?, p: Any?): T = state.value
		operator fun setValue(o: Any?, p: Any?, v: T) {
			state.value = v
			prefs.edit { save(key, v) }
		}
	}
	private fun flag(key: String, first: Boolean) = Kept(key, prefs.getBoolean(key, first)) { k, v -> putBoolean(k, v) }
	private fun number(key: String, first: Float) = Kept(key, prefs.getFloat(key, first)) { k, v -> putFloat(k, v) }

	var chatOver by flag("chatOver", true)
	var sounds by flag("sounds", true)
	var soundVolume by number("soundVolume", .5f)
	/** 1 is the sound as it is, 3 is three times as loud. */
	var boost by number("boost", 1f)
	var captions by flag("captions", false)
	/** The emoji under the video, one after another. Empty means the usual ones. */
	private var ownReactions by Kept("reactions", prefs.getString("reactions", "")!!) { k, v -> putString(k, v) }
	var reactions: List<String>
		get() = emojiIn(ownReactions).ifEmpty { REACTIONS }
		set(v) { ownReactions = v.joinToString(" ") }
	var accent by Kept("accent", prefs.getString("accent", "violet")!!) { k, v -> putString(k, v) }

	/** Two short notes: rising for a message, falling when somebody wants to come in. Silent when the phone is. */
	fun ding(knock: Boolean = false) {
		if (!sounds) return
		try {
			val pcm = notes(if (knock) listOf(784.0, 523.0) else listOf(660.0, 880.0), soundVolume)
			val track = AudioTrack.Builder()
				.setAudioAttributes(
					AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION)
						.setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build(),
				)
				.setAudioFormat(
					AudioFormat.Builder().setSampleRate(RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
						.setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build(),
				)
				.setTransferMode(AudioTrack.MODE_STATIC).setBufferSizeInBytes(pcm.size * 2).build()
			track.write(pcm, 0, pcm.size)
			track.notificationMarkerPosition = pcm.size - 1
			track.setPlaybackPositionUpdateListener(object : AudioTrack.OnPlaybackPositionUpdateListener {
				override fun onMarkerReached(t: AudioTrack) = t.release()
				override fun onPeriodicNotification(t: AudioTrack) = Unit
			})
			track.play()
		} catch (e: RuntimeException) {
			Log.w("ding", "no sound: ${e.message}")
		}
	}
}

private const val RATE = 22_050

/** Each note starts 90 ms after the one before and fades away. */
fun notes(hz: List<Double>, volume: Float): ShortArray {
	val out = DoubleArray(RATE * (90 * hz.size + 200) / 1000)
	hz.forEachIndexed { i, f ->
		val from = RATE * 90 * i / 1000
		for (n in from until out.size) {
			val t = (n - from).toDouble() / RATE
			out[n] += sin(2 * PI * f * t) * min(1.0, t / .01) * exp(-t * 18)
		}
	}
	return ShortArray(out.size) { (out[it].coerceIn(-1.0, 1.0) * volume * .6 * Short.MAX_VALUE).toInt().toShort() }
}
