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
import com.equzex.watch.net.AppJson
import com.equzex.watch.net.Me
import com.equzex.watch.net.Media
import com.equzex.watch.net.RoomClient
import com.equzex.watch.net.ServerInfo
import com.equzex.watch.net.roomCode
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
	val messages = MutableSharedFlow<String>(extraBufferCapacity = 8)

	var screen by mutableStateOf<Screen>(Screen.Home)
		private set
	var me by mutableStateOf<Me?>(null)
	var info by mutableStateOf<ServerInfo?>(null)
	var startError by mutableStateOf<String?>(null)
	var theme by mutableStateOf(prefs.getString("theme", "dark")!!)
		private set
	var inPip by mutableStateOf(false)
	var uploading by mutableStateOf<Float?>(null)
	var converting by mutableStateOf(false)
	private var uploadJob: Job? = null
	/** A link shared from another app, waiting for a room. */
	var shared by mutableStateOf<String?>(null)

	init {
		call.onProblem = ::say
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
	fun openRoom(id: String) {
		val s = screen
		if (s is Screen.Room) {
			if (s.id == id) return
			quitRoom()
		}
		screen = Screen.Room(id)
		client.enter(id)
	}
	fun home() {
		if (screen is Screen.Room) quitRoom()
		screen = Screen.Home
	}
	private fun quitRoom() {
		uploadJob?.cancel()
		call.hangUp()
		client.leave()
	}

	fun openLink(uri: Uri) {
		roomCode(uri.toString())?.let(::openRoom)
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

	fun upload(uri: Uri) {
		if (uploading != null) return
		uploading = 0f
		uploadJob = run {
			try {
				val cr = getApplication<Application>().contentResolver
				val u = api.upload(cr, uri, info ?: api.info()) { p, c -> viewModelScope.launch { if (uploading != null) { uploading = p; converting = c } } }
				add(listOf(Media("file", u.url, u.name)))
			} finally {
				uploading = null
				converting = false
			}
		}
	}
	fun cancelUpload() {
		uploadJob?.cancel()
	}

	override fun onCleared() {
		quitRoom()
	}
}
