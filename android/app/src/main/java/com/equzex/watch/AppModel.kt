package com.equzex.watch

import android.app.Application
import android.content.Context
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.equzex.watch.call.CallEngine
import com.equzex.watch.net.Api
import com.equzex.watch.net.ApiError
import com.equzex.watch.net.AppRelease
import com.equzex.watch.net.AppJson
import com.equzex.watch.net.Me
import com.equzex.watch.net.Media
import com.equzex.watch.net.RoomClient
import com.equzex.watch.net.ServerInfo
import com.equzex.watch.net.Upload
import com.equzex.watch.net.inviteCode
import com.equzex.watch.net.newer
import com.equzex.watch.net.roomCode
import com.equzex.watch.upload.Uploads
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put

sealed interface Screen {
	data object Home : Screen
	data object Account : Screen
	data class Room(val id: String) : Screen
}

class AppModel(app: Application) : AndroidViewModel(app) {
	private val prefs = app.getSharedPreferences("watch", Context.MODE_PRIVATE)
	val api = Api(prefs)
	val client = RoomClient(api, viewModelScope)
	val call = CallEngine(app, api, client, viewModelScope)
	val my = Choices(prefs)
	val messages = MutableSharedFlow<String>(extraBufferCapacity = 8)

	var screen by mutableStateOf<Screen>(Screen.Home)
		private set
	var me by mutableStateOf<Me?>(null)
	var info by mutableStateOf<ServerInfo?>(null)
	var startError by mutableStateOf<String?>(null)
	var theme by mutableStateOf(prefs.getString("theme", "dark")!!)
		private set
	/** The audio language picked last. */
	var language: String?
		get() = prefs.getString("language", null)
		set(v) = prefs.edit { putString("language", v) }
	var inPip by mutableStateOf(false)
	/** A link shared from another app, waiting for a room. */
	var shared by mutableStateOf<String?>(null)

	init {
		call.onProblem = ::say
		client.onNews = my::ding
		Uploads.open = client
		viewModelScope.launch { client.notices.collect(::say) }
		start()
	}

	fun say(text: String) {
		messages.tryEmit(text)
	}

	/** Runs work and shows its error, if any. */
	fun run(f: suspend () -> Unit): Job = viewModelScope.launch {
		try {
			f()
		} catch (e: CancellationException) {
			throw e
		} catch (e: Exception) {
			say(e.message ?: "Something went wrong.")
		}
	}

	fun start() {
		startError = null
		viewModelScope.launch {
			try {
				info = api.info()
				me = api.ensureSession()
			} catch (e: ApiError) {
				startError = e.message
			} catch (e: IllegalArgumentException) {
				startError = "The server address is not valid."
			}
		}
	}

	/** Asks again now and then, because the app can stay open for days. */
	fun refresh() {
		if (me != null) viewModelScope.launch { runCatching { api.info() }.onSuccess { info = it } }
	}

	/** A newer version of this app, when there is one. */
	val update: AppRelease? get() = info?.app?.takeIf { newer(it.version, BuildConfig.VERSION_NAME) }

	fun pickTheme(t: String) {
		theme = t
		prefs.edit { putString("theme", t) }
	}

	fun pickServer(address: String) {
		val a = address.trim().trimEnd('/')
		api.server = when {
			a.isEmpty() -> BuildConfig.SERVER_URL
			"://" in a -> a
			else -> "https://$a"
		}
		home()
		me = null
		info = null
		start()
	}

	fun openAccount() {
		screen = Screen.Account
	}
	fun openRoom(id: String, invite: String? = null) {
		val s = screen
		if (s is Screen.Room) {
			// Somebody who waits may get an invite for the same room.
			if (s.id == id && (invite == null || client.room.value != null)) return
			quitRoom()
		}
		screen = Screen.Room(id)
		client.enter(id, invite = invite)
	}
	fun home() {
		if (screen is Screen.Room) quitRoom()
		screen = Screen.Home
	}
	private fun quitRoom() {
		call.hangUp()
		client.leave()
	}

	fun openLink(uri: Uri) {
		openRoom(roomCode(uri.toString()) ?: return, inviteCode(uri.toString()))
	}

	/** Text shared from YouTube, a browser and so on. Takes the first link out of it. */
	fun openShared(text: String) {
		val url = Regex("https?://\\S+").find(text)?.value ?: return say("There is no link in that.")
		shared = url
		if (screen !is Screen.Room) run {
			if (me == null) me = api.ensureSession()
			openRoom(api.createRoom {})
		}
	}

	fun add(items: List<Media>, next: Boolean = false) = client.send("add") {
		put("items", AppJson.encodeToJsonElement(items))
		put("next", next)
	}

	/** Goes on when the room or the app is closed. */
	fun upload(uri: Uri) {
		if (Uploads.job?.running == true) return say("One upload at a time. Wait for this one, or cancel it.")
		Uploads.start(getApplication(), api, uri, client.room.value?.id, client.password)
	}

	/** Opens a new room that starts with this video. */
	fun watch(u: Upload) = run {
		val id = api.createRoom { put("title", u.name.replace(Regex("\\.\\w{2,4}$"), "").take(60)) }
		openRoom(id)
		shared = u.url
	}

	override fun onCleared() {
		if (Uploads.open === client) {
			Uploads.open = null
		}
		quitRoom()
	}
}
