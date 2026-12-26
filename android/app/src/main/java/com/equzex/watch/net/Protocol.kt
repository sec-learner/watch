package com.equzex.watch.net

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

// The Kotlin copy of shared/protocol.ts. Keep both in step.

val AppJson = Json {
	ignoreUnknownKeys = true
	explicitNulls = false
	encodeDefaults = true
}

val ROLE_NAMES = listOf("Guest", "Member", "Trusted", "Moderator", "Owner")
val REACTIONS = listOf("😂", "❤️", "😮", "😢", "🔥", "👏")
const val MAX_REACTIONS = 8
/** What the picker offers. Any other emoji can be typed. */
val EMOJI = "😂 ❤️ 😮 😢 🔥 👏 😍 🥰 😘 😊 😎 🤣 😭 😡 😱 🤯 🥳 🤩 😴 🙄 🤔 🤗 🤭 😏 😈 💀 👻 🤡 👍 👎 🙏 👌 💪 🙌 👀 💯 🎉 ✨ 💔 💕 💖 🌹 🍿 🎬 🎵 ⚡ 😋 🤮".split(" ")

/** The different emoji in a text. By hand, because the regular expressions of older phones do not know emoji. */
fun emojiIn(text: String): List<String> {
	val cps = text.codePoints().toArray()
	val found = LinkedHashSet<String>()
	var i = 0
	fun at(n: Int) = cps.getOrElse(n) { 0 }
	fun picture(c: Int) = c in 0x1F000..0x1FAFF && c !in 0x1F1E6..0x1F1FF && c !in 0x1F3FB..0x1F3FF || c in 0x2600..0x27BF || c in 0x2B05..0x2B55 || c in 0x231A..0x23FA
	while (i < cps.size) {
		val from = i
		if (at(i) in 0x1F1E6..0x1F1FF && at(i + 1) in 0x1F1E6..0x1F1FF) i += 2
		else if (picture(at(i))) {
			while (true) {
				i++
				if (at(i) == 0xFE0F || at(i) in 0x1F3FB..0x1F3FF) i++
				if (at(i) != 0x200D || !picture(at(i + 1))) break
				i++
			}
			// The flags of England, Scotland and Wales.
			while (at(i) in 0xE0020..0xE007F) i++
		} else {
			i++
			continue
		}
		found += String(cps, from, i - from)
	}
	return found.take(MAX_REACTIONS)
}
val FATAL_ERRORS = setOf("auth", "no_room", "password", "kicked", "full")

interface MediaLike {
	val kind: String
	val ref: String
	val title: String
	val thumb: String?
	val duration: Double?
}

@Serializable
data class Media(
	override val kind: String,
	override val ref: String,
	override val title: String,
	override val thumb: String? = null,
	override val duration: Double? = null,
	/** Where it begins, in seconds, for example from a link with ?t=90. */
	val start: Double? = null,
) : MediaLike

@Serializable
data class QueueItem(
	val id: String,
	override val kind: String,
	override val ref: String,
	override val title: String,
	override val thumb: String? = null,
	override val duration: Double? = null,
	val subs: String? = null,
	val start: Double? = null,
	val by: String = "",
	val votes: List<String> = emptyList(),
) : MediaLike

@Serializable
data class Playback(
	val playing: Boolean,
	val pos: Double,
	val at: Double,
	val rate: Double,
	/** Stopped because the video is still being converted. The server continues by itself. */
	val wait: Boolean = false,
) {
	/** Where playback is at server time [now] (ms), in seconds. */
	fun positionAt(now: Double): Double = if (playing) maxOf(0.0, pos + (now - at) / 1000 * rate) else pos
}

@Serializable
data class RoomState(
	val id: String,
	val title: String,
	val visibility: String,
	val locked: Boolean,
	val permanent: Boolean,
	val mode: String,
	val autoSkip: Boolean,
	val perms: Map<String, Int>,
	val current: QueueItem? = null,
	val play: Playback,
	val queue: List<QueueItem>,
	val skipVotes: List<String>,
	val skipNeeded: Int,
	/** Set while the room waits for everyone to say that they are ready. */
	val ready: ReadyCheck? = null,
	/** Which parts of YouTube videos are skipped. Missing on older servers. */
	val skipKinds: List<String>? = null,
	/** What the room is about, in the words of its owner. */
	val about: String? = null,
)

val DEFAULT_SKIP = listOf("sponsor", "selfpromo", "interaction")

/** Reads 90, 1:30 or 1:02:03 as seconds. Nothing means the beginning, null that it is no time. */
fun seconds(text: String): Double? {
	val t = text.trim()
	if (t.isEmpty()) return 0.0
	if (!t.matches(Regex("\\d{1,5}(:[0-5]?\\d){0,2}"))) return null
	return t.split(':').fold(0.0) { a, x -> a * 60 + x.toInt() }
}

/** The first web address in a text. */
fun linkIn(text: String): String? = Regex("https?://\\S+").find(text)?.value

/** [at] is the server time (ms) at which the video starts, once the countdown runs. */
@Serializable
data class ReadyCheck(val by: String, val uids: List<String>, val at: Double? = null)

@Serializable
data class CallState(val mic: Boolean = false, val cam: Boolean = false, val screen: Boolean = false)

@Serializable
data class Member(
	val cid: String,
	val uid: String,
	val name: String,
	val role: Int,
	val status: String,
	val call: CallState? = null,
)

@Serializable
data class ChatLine(
	val id: String,
	val at: Double,
	val uid: String? = null,
	val name: String? = null,
	val text: String,
	/** The message this one answers. */
	val reply: Quote? = null,
)

@Serializable
data class Quote(val name: String, val text: String)

@Serializable
data class Me(val uid: String, val name: String, val account: Boolean, val email: String? = null)

@Serializable
data class RoomSummary(
	val id: String,
	val title: String,
	val locked: Boolean,
	val permanent: Boolean,
	val users: Int,
	val playing: String? = null,
	val thumb: String? = null,
	val private: Boolean = false,
)

/** Who waits in front of a private room, and who may enter. Only sent to people who may let others in. */
@Serializable
data class Door(val waiting: List<Knock> = emptyList(), val allowed: List<Allowed> = emptyList(), val invites: Int = 0)

@Serializable
data class Knock(val uid: String, val name: String, val account: Boolean = false)

@Serializable
data class Allowed(val uid: String, val name: String)

@Serializable
data class Upload(val id: String, val name: String, val size: Long, val url: String, val created: Double, val expires: Double? = null, val thumb: String? = null)

@Serializable
data class ServerInfo(val search: Boolean, val mail: Boolean, val uploadBase: String, val maxUpload: Long, val chunk: Int, val app: AppRelease? = null)

/** The newest version of this app that can be downloaded. */
@Serializable
data class AppRelease(val version: String, val url: String)

/** Compares versions such as 1.10.0 and 1.9.2 number by number. */
fun newer(there: String, here: String): Boolean {
	fun parts(v: String) = v.split('.').map { it.toIntOrNull() ?: 0 }
	val (a, b) = parts(there) to parts(here)
	for (i in 0 until maxOf(a.size, b.size)) {
		val d = (a.getOrNull(i) ?: 0) - (b.getOrNull(i) ?: 0)
		if (d != 0) return d > 0
	}
	return false
}

@Serializable
data class IceServer(val urls: List<String>, val username: String? = null, val credential: String? = null)

@Serializable
data class IceConfig(val iceServers: List<IceServer>)

fun clock(seconds: Double): String {
	val t = maxOf(0L, seconds.toLong())
	val (h, m, s) = Triple(t / 3600, t / 60 % 60, t % 60)
	return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
}

/** The code of an invite link. It lets one person into a private room. */
fun inviteCode(text: String): String? = Regex("/r/[\\w-]+#i=([\\w-]+)").find(text)?.groupValues?.get(1)

/** Accepts a full room link or just its code. Returns null when it is neither. */
fun roomCode(text: String): String? {
	val t = text.trim()
	val code = Regex("/r/([\\w-]+)").find(t)?.groupValues?.get(1) ?: t
	return code.lowercase().takeIf { it.matches(Regex("[a-z0-9][a-z0-9_-]{2,31}")) }
}
