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
)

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
data class ChatLine(val id: String, val at: Double, val uid: String? = null, val name: String? = null, val text: String)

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
)

@Serializable
data class Upload(val id: String, val name: String, val size: Long, val url: String, val created: Double, val expires: Double? = null)

@Serializable
data class ServerInfo(val search: Boolean, val mail: Boolean, val uploadBase: String, val maxUpload: Long, val chunk: Int)

@Serializable
data class IceServer(val urls: List<String>, val username: String? = null, val credential: String? = null)

@Serializable
data class IceConfig(val iceServers: List<IceServer>)

fun clock(seconds: Double): String {
	val t = maxOf(0L, seconds.toLong())
	val (h, m, s) = Triple(t / 3600, t / 60 % 60, t % 60)
	return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
}

/** Accepts a full room link or just its code. Returns null when it is neither. */
fun roomCode(text: String): String? {
	val t = text.trim()
	val code = Regex("/r/([\\w-]+)").find(t)?.groupValues?.get(1) ?: t
	return code.lowercase().takeIf { it.matches(Regex("[a-z0-9][a-z0-9_-]{2,31}")) }
}
