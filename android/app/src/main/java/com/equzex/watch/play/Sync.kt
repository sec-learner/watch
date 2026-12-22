package com.equzex.watch.play

import com.equzex.watch.net.Playback
import kotlin.math.abs

/** What the player should do right now to match the room. */
data class Step(val play: Boolean? = null, val seekTo: Double? = null, val rate: Double)

/** The sync rules, kept free of Android so they can be tested. Same numbers as the web app. */
class Sync(private val smooth: Boolean) {
	private var lastSeek = Long.MIN_VALUE / 2
	private var pause = 0L
	private var playAt = 0.0

	fun step(p: Playback, serverNow: Double, time: Double, duration: Double, paused: Boolean, nowMs: Long): Step {
		val want = p.positionAt(serverNow)
		val live = duration.isInfinite()
		val over = duration > 0 && want >= duration - 0.3
		val play = when {
			p.playing && !over && paused -> true
			!p.playing && !paused -> false
			else -> null
		}
		val drift = time - want
		var seek: Double? = null
		if (!live && !over && duration > 0) {
			val limit = if (!p.playing) 0.3 else if (smooth) 1.0 else 1.5
			// Someone moved the video, or we are in step: the next jump may come at once.
			if (p.at != playAt || abs(drift) <= limit) pause = 0
			playAt = p.at
			if (abs(drift) > limit && nowMs - lastSeek > pause) {
				lastSeek = nowMs
				// On a slow connection every jump starts loading again, so wait longer each time.
				pause = (pause * 2).coerceIn(if (smooth) 1200L else 3000L, 24_000L)
				seek = want
			}
		}
		var rate = p.rate
		if (smooth && !live && p.playing && abs(drift) > 0.12) rate *= if (drift > 0) 0.95 else 1.05
		return Step(play, seek, rate)
	}
}
