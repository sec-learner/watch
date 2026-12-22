package com.equzex.watch

import com.equzex.watch.net.AppJson
import com.equzex.watch.net.Playback
import com.equzex.watch.net.RoomState
import com.equzex.watch.net.clock
import com.equzex.watch.net.roomCode
import com.equzex.watch.play.Sync
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LogicTest {
	private val playing = Playback(playing = true, pos = 10.0, at = 1000.0, rate = 1.0)

	@Test fun position() {
		assertEquals(12.0, playing.positionAt(3000.0), 1e-9)
		assertEquals(10.0, playing.copy(playing = false).positionAt(3000.0), 1e-9)
	}

	@Test fun largeDriftJumpsButNotAgainAtOnce() {
		val s = Sync(smooth = true)
		assertEquals(12.0, s.step(playing, 3000.0, 5.0, 100.0, false, 0).seekTo!!, 1e-9)
		assertNull(s.step(playing, 3000.0, 5.0, 100.0, false, 500).seekTo)
	}

	@Test fun slowConnectionsGetMoreTimeAfterEachJump() {
		val s = Sync(smooth = false)
		fun jumps(ms: Long, p: Playback = playing) = s.step(p, 3000.0, 5.0, 100.0, false, ms).seekTo != null
		assertEquals(listOf(true, false, true, false, true), listOf(0L, 2900, 3100, 9000, 9200).map { jumps(it) })
		// A new position from the room is followed at once.
		assertEquals(true, jumps(9300, playing.copy(at = playing.at + 1)))
	}

	@Test fun smallDriftOnlyChangesSpeed() {
		val r = Sync(smooth = true).step(playing, 3000.0, 12.5, 100.0, false, 0)
		assertNull(r.seekTo)
		assertEquals(0.95, r.rate, 1e-9)
		assertEquals(1.0, Sync(smooth = false).step(playing, 3000.0, 12.5, 100.0, false, 0).rate, 1e-9)
	}

	@Test fun startsAndStops() {
		assertEquals(true, Sync(true).step(playing, 1000.0, 10.0, 100.0, true, 0).play)
		assertEquals(false, Sync(true).step(playing.copy(playing = false), 1000.0, 10.0, 100.0, false, 0).play)
		// Nothing is restarted once the video is over.
		assertNull(Sync(true).step(playing, 1000.0, 10.0, 10.0, true, 0).play)
	}

	@Test fun links() {
		assertEquals("friday-movies", roomCode("https://watch.equzex.in/r/Friday-Movies?x=1"))
		assertEquals("abc123", roomCode(" ABC123 "))
		assertNull(roomCode("hello there"))
		assertEquals("1:02:03", clock(3723.0))
	}

	@Test fun readsAServerMessage() {
		val json = """{"id":"r","title":"T","visibility":"unlisted","locked":false,"permanent":false,"mode":"queue","autoSkip":true,
			"perms":{"chat":0},"current":null,"play":{"playing":false,"pos":0,"at":1766400000000,"rate":1},
			"queue":[{"id":"1","kind":"youtube","ref":"x","title":"S","by":"A","votes":[],"new":1}],"skipVotes":[],"skipNeeded":1}"""
		assertEquals("S", AppJson.decodeFromString<RoomState>(json).queue[0].title)
	}
}
