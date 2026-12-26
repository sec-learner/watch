package com.equzex.watch

import com.equzex.watch.call.callVolume
import com.equzex.watch.call.quality
import com.equzex.watch.call.quickStart
import com.equzex.watch.call.screenSize
import com.equzex.watch.net.AppJson
import com.equzex.watch.net.Playback
import com.equzex.watch.net.RoomState
import com.equzex.watch.net.ChatLine
import com.equzex.watch.net.ServerInfo
import com.equzex.watch.net.EMOJI
import com.equzex.watch.net.clock
import com.equzex.watch.net.emojiIn
import com.equzex.watch.net.newer
import com.equzex.watch.net.inviteCode
import com.equzex.watch.net.linkIn
import com.equzex.watch.net.roomCode
import com.equzex.watch.net.seconds
import com.equzex.watch.play.Sync
import com.equzex.watch.play.soundNames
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
		assertEquals("fam-1", roomCode("https://watch.equzex.in/r/fam-1#i=Ab_9-x"))
		assertEquals("Ab_9-x", inviteCode("Come: https://watch.equzex.in/r/fam-1#i=Ab_9-x"))
		assertNull(inviteCode("https://watch.equzex.in/r/fam-1"))
		assertEquals("1:02:03", clock(3723.0))
	}

	@Test fun readsAServerMessage() {
		val json = """{"id":"r","title":"T","visibility":"unlisted","locked":false,"permanent":false,"mode":"queue","autoSkip":true,
			"perms":{"chat":0},"current":null,"play":{"playing":false,"pos":0,"at":1766400000000,"rate":1},
			"queue":[{"id":"1","kind":"youtube","ref":"x","title":"S","by":"A","votes":[],"new":1}],"skipVotes":[],"skipNeeded":1}"""
		assertEquals("S", AppJson.decodeFromString<RoomState>(json).queue[0].title)
	}

	@Test fun callPictures() {
		assertEquals(864 to 1920, screenSize(1080, 2400))
		assertEquals(1280 to 720, screenSize(1280, 720))
		assertEquals(2_500_000, quality(0, false).bitrate)
		assertEquals(2.0, quality(9, false).shrink, 0.0)
	}

	@Test fun picturesStartWell() = assertEquals(
		"a=rtpmap:111 opus/48000/2\r\na=rtpmap:96 VP8/90000\r\na=fmtp:96 x-google-start-bitrate=1500\r\na=x\r\n",
		quickStart("a=rtpmap:111 opus/48000/2\r\na=rtpmap:96 VP8/90000\r\na=x\r\n"),
	)

	@Test fun callIsAsLoudAsMedia() {
		assertEquals(7, callVolume(15, 15, 7))
		assertEquals(4, callVolume(8, 15, 7))
		assertEquals(0, callVolume(0, 15, 7))
	}

	@Test fun versions() {
		assertEquals(listOf(true, true, false, false, true), listOf("1.10.0" to "1.9.2", "2.0" to "1.9.9", "1.1.0" to "1.1.0", "1.0.9" to "1.1.0", "1.1.0.1" to "1.1").map { (a, b) -> newer(a, b) })
	}

	@Test fun languageNames() {
		assertEquals(
			listOf("Hindi", "English", "English 2", "Director", "Audio 5"),
			soundNames(listOf("hin" to "x", "en" to null, "eng" to null, "und" to "Director", null to null)),
		)
	}

	@Test fun readsWhatIsNewInTheProtocol() {
		val line = AppJson.decodeFromString<ChatLine>("""{"id":"1","at":5,"uid":"u","name":"A","text":"yes","reply":{"name":"B","text":"ok?"}}""")
		assertEquals("ok?", line.reply?.text)
		val old = AppJson.decodeFromString<ServerInfo>("""{"search":true,"mail":false,"uploadBase":"","maxUpload":5,"chunk":5}""")
		assertNull(old.app)
	}

	@Test fun timesAndLinks() {
		assertEquals(90.0, seconds(" 1:30 ")!!, 0.0)
		assertEquals(3723.0, seconds("1:02:03")!!, 0.0)
		assertEquals(0.0, seconds("")!!, 0.0)
		assertNull(seconds("1:99"))
		assertNull(seconds("soon"))
		assertEquals("https://youtu.be/x?t=3", linkIn("look https://youtu.be/x?t=3 now"))
		assertNull(linkIn("no link"))
	}

	@Test fun notesAreAudibleAndFade() {
		val n = notes(listOf(660.0, 880.0), 1f)
		assert(n.max() in 10_000..32_767)
		assert(n.takeLast(200).all { it in -1500..1500 })
	}

	@Test fun findsEmoji() {
		assertEquals(listOf("❤️", "👍🏽", "👨‍👩‍👧", "🇮🇳", "🏴󠁧󠁢󠁥󠁮󠁧󠁿"), emojiIn("a❤️ 👍🏽1👨‍👩‍👧🇮🇳,🏴󠁧󠁢󠁥󠁮󠁧󠁿 ❤️"))
		assertEquals(EMOJI.take(8), emojiIn(EMOJI.joinToString("")))
		EMOJI.forEach { assertEquals(listOf(it), emojiIn(it)) }
		assertEquals(emptyList<String>(), emojiIn("hello 123 ‍️"))
	}
}
