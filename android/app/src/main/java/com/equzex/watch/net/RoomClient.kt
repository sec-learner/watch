package com.equzex.watch.net

import android.os.SystemClock
import android.util.Log
import kotlin.math.min
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

data class Closed(val code: String, val message: String)
data class Floating(val id: Long, val emoji: String, val name: String, val x: Float)

sealed interface CallEvent {
	/** The connection was renewed, and with it every connection id. */
	data object Reset : CallEvent
	data class Peers(val ids: List<String>) : CallEvent
	data class Signal(val from: String, val data: JsonObject) : CallEvent
}

/** Live connection to one room. Everything here runs on the main thread. */
class RoomClient(private val api: Api, private val scope: CoroutineScope) {
	val room = MutableStateFlow<RoomState?>(null)
	val members = MutableStateFlow<List<Member>>(emptyList())
	val chat = MutableStateFlow<List<ChatLine>>(emptyList())
	/** Names of the people who are typing, by identity. */
	val typing = MutableStateFlow<Map<String, String>>(emptyMap())
	private val typists = mutableMapOf<String, Job>()
	val online = MutableStateFlow(false)
	val closed = MutableStateFlow<Closed?>(null)
	val floats = MutableStateFlow<List<Floating>>(emptyList())
	/** The room is private and somebody inside has to let us in. */
	val waiting = MutableStateFlow(false)
	/** Only there for people who may let others in. */
	val door = MutableStateFlow<Door?>(null)
	/** Whether this room is on our own list of saved rooms. */
	val saved = MutableStateFlow(false)
	private var gotInvite: ((String) -> Unit)? = null
	val notices = MutableSharedFlow<String>(extraBufferCapacity = 8)
	var onCall: ((CallEvent) -> Unit)? = null
	/** Somebody wrote (false) or wants to come in (true). */
	var onNews: ((Boolean) -> Unit)? = null
	var cid = ""
		private set
	var uid = ""
		private set

	val self: Member? get() = members.value.find { it.cid == cid }
	fun can(action: String): Boolean = (self?.role ?: 0) >= (room.value?.perms?.get(action) ?: 9)
	/** Exactly one client acts for the whole room, for example to skip a sponsor. */
	val isLeader: Boolean get() = members.value.find { it.role >= (room.value?.perms?.get("playback") ?: 9) }?.cid == cid

	// Counted from boot, so that changing the phone's clock does not disturb the sync.
	private fun local() = SystemClock.elapsedRealtime().toDouble()
	private var offset = 0.0
	private var bestTrip = Double.MAX_VALUE
	fun serverNow(): Double = local() + offset

	private var target: Pair<String, String?>? = null
	val password: String? get() = target?.second
	private var invite: String? = null
	private var ws: WebSocket? = null
	private var retry: Job? = null
	private var pinger: Job? = null
	private var tries = 0
	private var floatId = 0L

	fun send(type: String, f: JsonObjectBuilder.() -> Unit = {}) {
		ws?.send(buildJsonObject { put("t", type); f() }.toString())
	}

	fun enter(id: String, password: String? = null, invite: String? = null) {
		leave()
		target = id to password
		this.invite = invite
		open()
	}

	/** Enters with the invite this room was opened with, now also with a password. */
	fun unlock(id: String, password: String) = enter(id, password, invite)

	/** Makes an invite that works for one person. */
	fun newInvite(done: (String) -> Unit) {
		gotInvite = done
		send("invite")
	}

	fun leave() {
		target = null
		retry?.cancel()
		pinger?.cancel()
		ws?.close(1000, null)
		ws = null
		tries = 0
		online.value = false
		room.value = null
		members.value = emptyList()
		chat.value = emptyList()
		typing.value = emptyMap()
		closed.value = null
		waiting.value = false
		door.value = null
		saved.value = false
		gotInvite = null
	}

	/** Called when the app returns to the front: do not sit out a long retry delay. */
	fun wake() {
		if (target != null && !online.value && closed.value == null) {
			ws?.cancel()
			open()
		}
	}

	private fun open() {
		val (id, password) = target ?: return
		retry?.cancel()
		val req = Request.Builder().url("${api.server}/ws").build()
		lateinit var mine: WebSocket
		fun onMain(f: () -> Unit) = scope.launch { if (ws === mine) f() }
		mine = api.http.newWebSocket(req, object : WebSocketListener() {
			override fun onOpen(webSocket: WebSocket, response: Response) {
				onMain {
					send("hello") {
						put("token", api.token)
						put("room", id)
						put("knock", true)
						if (password != null) put("password", password)
						invite?.let { put("invite", it) }
					}
				}
			}
			override fun onMessage(webSocket: WebSocket, text: String) {
				val m = runCatching { AppJson.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
				onMain {
					try {
						receive(m)
					} catch (e: RuntimeException) {
						// A server newer than this app may send something unknown.
						Log.w("room", "message ignored: ${e.message}")
					}
				}
			}
			override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
				webSocket.close(1000, null)
				onMain { lost() }
			}
			override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
				onMain { lost() }
			}
		})
		ws = mine
	}

	private fun lost() {
		online.value = false
		pinger?.cancel()
		ws = null
		if (closed.value != null || target == null) return
		val wait = min(1000L shl min(tries++, 5), 15_000L)
		retry = scope.launch {
			delay((wait * Random.nextDouble(0.7, 1.3)).toLong())
			open()
		}
	}

	private inline fun <reified T> JsonObject.field(key: String): T = AppJson.decodeFromJsonElement(getValue(key))
	private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

	private fun receive(m: JsonObject) {
		when (m.text("t")) {
			"welcome" -> {
				tries = 0
				cid = m.text("cid")
				uid = m.text("uid")
				offset = m.getValue("now").jsonPrimitive.double - local()
				bestTrip = Double.MAX_VALUE
				members.value = m.field("members")
				chat.value = m.field("chat")
				room.value = m.field("room")
				saved.value = m["saved"]?.jsonPrimitive?.booleanOrNull == true
				waiting.value = false
				online.value = true
				pinger?.cancel()
				pinger = scope.launch {
					repeat(4) { ping(); delay(250) }
					while (true) { delay(20_000); ping() }
				}
				onCall?.invoke(CallEvent.Reset)
			}
			"pong" -> {
				// The quickest round trip gives the most accurate clock.
				val trip = local() - m.getValue("c").jsonPrimitive.double
				if (trip <= bestTrip) {
					bestTrip = trip
					offset = m.getValue("now").jsonPrimitive.double + trip / 2 - local()
				}
				bestTrip += 5
			}
			"room" -> room.value = m.field("room")
			"members" -> members.value = m.field("members")
			"chat" -> {
				val line = m.field<ChatLine>("line")
				chat.update { (it + line).takeLast(200) }
				line.uid?.let(::stopsTyping)
				if (line.uid != null && line.uid != uid) onNews?.invoke(false)
			}
			"typing" -> {
				val who = m.text("uid")
				stopsTyping(who)
				typing.update { it + (who to m.text("name")) }
				typists[who] = scope.launch {
					delay(4000)
					typing.update { it - who }
				}
			}
			"react" -> {
				val f = Floating(++floatId, m.text("emoji"), m.text("name"), Random.nextFloat())
				floats.update { (it + f).takeLast(30) }
				scope.launch {
					delay(3000)
					floats.update { l -> l.filter { it.id != f.id } }
				}
			}
			"waiting" -> {
				tries = 0
				waiting.value = true
			}
			"door" -> {
				val d = AppJson.decodeFromJsonElement<Door>(m)
				if (d.waiting.size > (door.value?.waiting?.size ?: 0)) onNews?.invoke(true)
				door.value = d
			}
			"invite" -> {
				gotInvite?.invoke(m.text("code"))
				gotInvite = null
			}
			"callPeers" -> onCall?.invoke(CallEvent.Peers(m.field("peers")))
			"signal" -> (m["data"] as? JsonObject)?.let { onCall?.invoke(CallEvent.Signal(m.text("from"), it)) }
			"error" -> failed(m.text("code"), m.text("message"))
		}
	}

	private fun stopsTyping(who: String) {
		typists.remove(who)?.cancel()
		typing.update { it - who }
	}

	private fun ping() = send("ping") { put("c", local()) }

	private fun failed(code: String, message: String) {
		if (code !in FATAL_ERRORS) {
			notices.tryEmit(message)
			return
		}
		closed.value = Closed(code, message)
		val (id, password) = target ?: return
		if (code == "auth") scope.launch {
			// Expired guest: get a new identity and come back.
			runCatching { api.ensureSession() }.onSuccess { if (target?.first == id) enter(id, password, invite) }
		}
	}

	fun signal(to: String, data: JsonElement) = send("signal") { put("to", to); put("data", data) }
}
