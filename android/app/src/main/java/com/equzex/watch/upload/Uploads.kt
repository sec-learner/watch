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
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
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
	private var job: Job? = null

	/** From 0 to 1, or null when nothing is being uploaded. */
	var progress by mutableStateOf<Float?>(null)
		private set
	var converting by mutableStateOf(false)
		private set

	/** The room that is open in the app, with its connection. Set while the app is there to use it. */
	var open: RoomClient? = null
	/** Shows a message in the app. Null while the app is closed. */
	var say: ((String) -> Unit)? = null

	/** Uploads a video and adds it to the queue of [room]. */
	fun start(app: Context, api: Api, uri: Uri, room: String, password: String?) {
		if (progress != null) return
		progress = 0f
		UploadService.update(app)
		job = scope.launch {
			var end: String? = null
			try {
				val u = api.upload(app.contentResolver, uri, api.info()) { p, c ->
					scope.launch {
						if (progress == null || job?.isActive != true) return@launch
						val before = label()
						progress = p
						converting = c
						if (label() != before) UploadService.update(app)
					}
				}
				val added = add(api, Media("file", u.url, u.name, u.thumb), room, password)
				end = if (added) "“${u.name}” is in the queue." else "“${u.name}” is ready. You find it under My videos."
				if (!added) say?.invoke(end)
			} catch (e: CancellationException) {
				throw e
			} catch (e: Exception) {
				end = "Upload failed. ${e.message ?: ""}".trim()
				say?.invoke(end)
			} finally {
				progress = null
				converting = false
				UploadService.finish(app, end)
			}
		}
	}

	fun cancel() {
		job?.cancel()
	}

	fun label(): String = "${if (converting) "Converting" else "Uploading"} ${((progress ?: 0f) * 100).toInt()}%"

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
