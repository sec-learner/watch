package com.equzex.watch.upload

import android.content.Context
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.equzex.watch.net.Api
import com.equzex.watch.net.AppJson
import com.equzex.watch.net.Media
import com.equzex.watch.net.RoomClient
import com.equzex.watch.net.Upload
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put

/**
 * The one upload that may be running. It belongs to the app and not to a screen, so it goes on
 * when the room or the whole app is closed. UploadService keeps the app alive meanwhile.
 */
object Uploads {
	private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
	private var work: Job? = null
	private val paused = MutableStateFlow(false)
	private var app: Context? = null

	data class State(
		val name: String,
		val size: Long,
		/** From 0 to 1. */
		val done: Float = 0f,
		val converting: Boolean = false,
		val paused: Boolean = false,
		val result: Upload? = null,
		/** It is in the queue of the room. */
		val added: Boolean = false,
		val error: String? = null,
	) {
		val running get() = result == null && error == null
		val label
			get() = when {
				error != null -> "Upload failed"
				result != null -> "Uploaded"
				else -> "${if (converting) "Converting" else if (paused) "Paused" else "Uploading"} ${(done * 100).toInt()}%"
			}
	}

	/** The upload that runs or has just ended. */
	var job by mutableStateOf<State?>(null)
		private set
	/** Only one line of it is shown. */
	var small by mutableStateOf(false)

	/** The room that is open in the app, with its connection. Set while the app is there to use it. */
	var open: RoomClient? = null

	private fun set(f: State.() -> State) {
		val before = job ?: return
		job = before.f()
		if (job?.label != before.label && job?.running == true) app?.let(UploadService::update)
	}

	/** Uploads a video and adds it to the queue of [room], if there is one. */
	fun start(app: Context, api: Api, uri: Uri, room: String?, password: String?) {
		if (job?.running == true) return
		this.app = app
		paused.value = false
		small = false
		job = State("", 0)
		UploadService.update(app)
		work = scope.launch {
			var end: String? = null
			try {
				val (name, size) = api.describe(app.contentResolver, uri)
				set { copy(name = name, size = size) }
				val u = api.upload(app.contentResolver, uri, name, size, api.info(), paused) { p, c ->
					scope.launch { if (job?.running == true && work?.isActive == true) set { copy(done = p, converting = c, paused = paused && !c) } }
				}
				val added = room != null && add(api, Media("file", u.url, u.name, u.thumb), room, password)
				end = if (added) "“${u.name}” is in the queue." else "“${u.name}” is ready."
				set { copy(result = u, added = added) }
			} catch (e: CancellationException) {
				job = null
				throw e
			} catch (e: Exception) {
				val why = e.message ?: "Something went wrong."
				end = "Upload failed. $why"
				set { copy(error = why) }
			} finally {
				UploadService.finish(app, end)
			}
		}
	}

	fun pause(on: Boolean) {
		if (job?.running != true || job?.converting == true) return
		paused.value = on
		set { copy(paused = on) }
	}

	fun cancel() {
		work?.cancel()
	}

	/** Puts the finished one away. */
	fun dismiss() {
		if (job?.running != true) job = null
	}

	fun wasAdded() = set { copy(added = true) }

	private suspend fun add(api: Api, m: Media, room: String, password: String?): Boolean {
		fun send(c: RoomClient) = c.send("add") { put("items", AppJson.encodeToJsonElement(listOf(m))) }
		open?.takeIf { it.room.value?.id == room && it.online.value }?.let {
			send(it)
			return true
		}
		// The room is no longer open in the app: go in for a moment and leave again.
		val c = RoomClient(api, scope)
		return try {
			c.enter(room, password)
			val inside = withTimeoutOrNull(30_000) {
				combine(c.online, c.closed) { on, closed -> if (on) true else if (closed != null) false else null }.first { it != null }
			} == true
			inside && c.can("add") && run {
				val before = c.chat.value.size
				send(c)
				// The server answers with a line in the chat.
				withTimeoutOrNull(5000) { c.chat.first { l -> l.drop(before).any { m.title in it.text } } } != null
			}
		} finally {
			c.leave()
		}
	}
}
