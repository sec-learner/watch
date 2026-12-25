package com.equzex.watch.ui

import android.content.Intent
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.equzex.watch.AppModel
import com.equzex.watch.BuildConfig
import com.equzex.watch.R
import com.equzex.watch.Screen
import com.equzex.watch.net.RoomSummary
import com.equzex.watch.net.Upload
import com.equzex.watch.net.inviteCode
import com.equzex.watch.net.roomCode
import com.equzex.watch.upload.Uploads
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.serialization.json.put

@Composable
fun App(m: AppModel) = AppTheme(m.theme, m.my.accent) {
	val bar = remember { SnackbarHostState() }
	// A newer message replaces the one on screen.
	LaunchedEffect(Unit) { m.messages.collectLatest { bar.showSnackbar(it) } }
	Surface(Modifier.fillMaxSize()) {
		Box {
			val s = m.screen
			when {
				m.me == null && s !is Screen.Account -> Starting(m)
				s is Screen.Room -> RoomScreen(m, s.id)
				s is Screen.Account -> Account(m)
				else -> Home(m)
			}
			if (!m.inPip) SnackbarHost(bar, Modifier.align(Alignment.BottomCenter).safeDrawingPadding())
		}
	}
}

@Composable
private fun Starting(m: AppModel) = Column(
	Modifier.fillMaxSize().safeDrawingPadding().padding(24.dp),
	Arrangement.spacedBy(14.dp, Alignment.CenterVertically),
	Alignment.CenterHorizontally,
) {
	Image(painterResource(R.drawable.ic_fg), null, Modifier.size(120.dp))
	val e = m.startError
	if (e == null) CircularProgressIndicator()
	else {
		Text(e)
		Button({ m.start() }) { Text("Try again") }
		TextButton({ m.openAccount() }) { Text("Change server") }
	}
}

@Composable
private fun Top(title: String, back: (() -> Unit)?, end: @Composable () -> Unit = {}) =
	Row(Modifier.fillMaxWidth().padding(8.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
		if (back != null) GlyphButton(Glyph.Back, "Back", onClick = back)
		else Image(painterResource(R.drawable.ic_fg), null, Modifier.size(48.dp))
		Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
		end()
	}

@Composable
private fun Home(m: AppModel) {
	var rooms by remember { mutableStateOf(emptyList<RoomSummary>()) }
	var mine by remember { mutableStateOf(emptyList<RoomSummary>()) }
	var saved by remember { mutableStateOf(emptyList<RoomSummary>()) }
	var code by remember { mutableStateOf("") }
	var options by remember { mutableStateOf(false) }
	var deleting by remember { mutableStateOf<RoomSummary?>(null) }
	var round by remember { mutableIntStateOf(0) }
	val upload = rememberUploader(m)
	val account = m.me?.account == true
	val life = LocalLifecycleOwner.current
	LaunchedEffect(account, round) {
		life.repeatOnLifecycle(Lifecycle.State.STARTED) {
			while (true) {
				runCatching { m.api.rooms() }.onSuccess { rooms = it }
				runCatching { m.api.savedRooms() }.onSuccess { saved = it }
				if (account) runCatching { m.api.myRooms() }.onSuccess { mine = it } else mine = emptyList()
				delay(15_000)
			}
		}
	}
	Column(Modifier.fillMaxSize().safeDrawingPadding()) {
		Top("equzex", null) {
			TextButton({ m.openAccount() }) {
				Text(m.me?.name.orEmpty(), Modifier.widthIn(max = 160.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
			}
		}
		UploadBox(m)
		LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
			m.update?.let { u ->
				item {
					val c = LocalContext.current
					Panel {
						Heading("Version ${u.version} is here")
						Dim("You have ${BuildConfig.VERSION_NAME}. Download the new one, open it and tap Update. You stay signed in.")
						Button({ runCatching { c.startActivity(Intent(Intent.ACTION_VIEW, u.url.toUri())) }.onFailure { m.say("No browser was found.") } }) { Text("Download") }
					}
				}
			}
			item {
				Text("Watch together, wherever you are.", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
			}
			item {
				Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
					Button({ m.run { m.openRoom(m.api.createRoom {}) } }) { Text("Start a room") }
					OutlinedButton({ options = true }) { Text("With options") }
				}
			}
			item { GlyphTextButton(Glyph.Upload, "Upload a video", Uploads.job?.running != true, onClick = upload) }
			item {
				Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
					Input(code, "Room link or code", Modifier.weight(1f)) { code = it }
					OutlinedButton({ roomCode(code)?.let { m.openRoom(it, inviteCode(code)) } ?: m.say("That is not a room link.") }) { Text("Join") }
				}
			}
			if (mine.isNotEmpty()) {
				item { Heading("Your rooms") }
				items(mine, { "m" + it.id }) { r -> RoomCard(r, { m.openRoom(r.id) }, delete = { deleting = r }) }
			}
			if (saved.isNotEmpty()) {
				item { Heading("Saved rooms"); Dim("Only you can see this list.") }
				items(saved, { "s" + it.id }) { r ->
					RoomCard(r, { m.openRoom(r.id) }, "Remove from the list") { m.run { m.api.unsaveRoom(r.id); round++ } }
				}
			}
			item { Heading("Open now") }
			if (rooms.isEmpty()) item { Dim("No public rooms right now.") }
			items(rooms, { it.id }) { r -> RoomCard(r, { m.openRoom(r.id) }) }
		}
	}
	if (options) RoomOptions(m, account) { options = false }
	deleting?.let { r ->
		AlertDialog(
			{ deleting = null },
			{ Button({ deleting = null; m.run { m.api.deleteRoom(r.id); round++ } }) { Text("Delete") } },
			dismissButton = { TextButton({ deleting = null }) { Text("Cancel") } },
			title = { Text("Delete “${r.title}”?") },
		)
	}
}

@Composable
private fun RoomCard(r: RoomSummary, open: () -> Unit, label: String = "Delete", delete: (() -> Unit)? = null) = Panel {
	Row(Modifier.clickable(onClick = open), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
		Thumb(r.thumb, null, Modifier.size(96.dp, 54.dp))
		Column(Modifier.weight(1f)) {
			Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
				Text(r.title, Modifier.weight(1f, false), fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
				if (r.locked || r.private) GlyphIcon(Glyph.Lock, 15)
			}
			Dim(r.playing ?: if (r.locked) "Has a password" else "Nothing playing")
			Dim(if (r.users == 1) "1 person" else "${r.users} people")
		}
		if (delete != null) GlyphButton(Glyph.Close, label, onClick = delete)
	}
}

@Composable
private fun RoomOptions(m: AppModel, account: Boolean, close: () -> Unit) {
	var title by remember { mutableStateOf("") }
	var id by remember { mutableStateOf("") }
	var password by remember { mutableStateOf("") }
	var visibility by remember { mutableStateOf("unlisted") }
	var keep by remember { mutableStateOf(false) }
	AlertDialog(
		close,
		{
			Button({
				m.run {
					val made = m.api.createRoom {
						put("title", title)
						put("id", id.trim())
						put("password", password)
						put("permanent", keep)
						put("visibility", visibility)
					}
					close()
					m.openRoom(made)
				}
			}) { Text("Create room") }
		},
		dismissButton = { TextButton(close) { Text("Cancel") } },
		title = { Text("Room with options") },
		text = {
			Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
				Input(title, "Name") { title = it }
				Input(id, "Custom link (optional)") { id = it }
				Input(password, "Password (optional)", secret = true) { password = it }
				WhoCanJoin(visibility) { visibility = it }
				Toggle(if (account) "Keep this room" else "Keep this room (needs an account)", keep, account) { keep = it }
			}
		},
	)
}

@Composable
fun Toggle(label: String, on: Boolean, enabled: Boolean = true, change: (Boolean) -> Unit) =
	Row(Modifier.fillMaxWidth().toggleable(on, enabled, Role.Switch, onValueChange = change), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
		Text(label, Modifier.weight(1f))
		Switch(on, null, Modifier.padding(vertical = 8.dp), enabled = enabled)
	}

@Composable
private fun Account(m: AppModel) = Column(Modifier.fillMaxSize().safeDrawingPadding()) {
	Top("Account", { m.home() })
	UploadBox(m)
	Column(Modifier.verticalScroll(rememberScrollState()).imePadding().padding(16.dp), Arrangement.spacedBy(16.dp)) {
		m.me?.let { me ->
			Panel {
				var name by remember(me.name) { mutableStateOf(me.name) }
				Heading("Your name")
				Input(name, "Shown to people in your rooms") { name = it }
				Button({ m.run { m.me = m.api.rename(name); m.say("Saved.") } }) { Text("Save name") }
			}
			if (me.account) {
				Library(m)
				Panel {
					var email by remember(me.email) { mutableStateOf(me.email.orEmpty()) }
					var password by remember { mutableStateOf("") }
					Heading("Email")
					Dim("Only used to reset your password.")
					Input(email, "Email") { email = it }
					Input(password, "Current password", secret = true) { password = it }
					Button({
						m.run {
							m.me = m.api.changeEmail(password, email)
							password = ""
							m.say("Email saved.")
						}
					}) { Text("Save email") }
				}
				Panel {
					var old by remember { mutableStateOf("") }
					var new by remember { mutableStateOf("") }
					Heading("Change password")
					Input(old, "Current password", secret = true) { old = it }
					Input(new, "New password (at least 8 characters)", secret = true) { new = it }
					Button({
						m.run {
							m.me = m.api.changePassword(old, new)
							old = ""
							new = ""
							m.say("Password changed. Other devices were signed out.")
						}
					}) { Text("Change password") }
				}
				OutlinedButton({ m.run { m.me = m.api.logout() } }) { Text("Sign out") }
			} else SignIn(m)
		}
		Panel {
			MySettings(m)
		}
		Panel {
			var server by remember { mutableStateOf(m.api.server) }
			Heading("Server")
			Dim("Only change this if you run your own equzex watch server. Changing it signs you out.")
			Input(server, "Address") { server = it }
			OutlinedButton({ m.pickServer(server) }, enabled = server.trim().trimEnd('/') != m.api.server) { Text("Use this server") }
		}
		val c = LocalContext.current
		TextButton({ runCatching { c.startActivity(Intent(Intent.ACTION_VIEW, "${m.api.server}/about".toUri())) } }) {
			Text("About, privacy and licenses")
		}
		Dim("Version ${BuildConfig.VERSION_NAME}")
	}
}

@Composable
private fun SignIn(m: AppModel) = Panel {
	var tab by remember { mutableStateOf("in") }
	var login by remember { mutableStateOf("") }
	var email by remember { mutableStateOf("") }
	var password by remember { mutableStateOf("") }
	Heading("Account")
	Dim("Optional. It keeps your rooms and uploaded videos, also the ones you made as a guest.")
	Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
		FilterChip(tab == "in", { tab = "in" }, { Text("Sign in") })
		FilterChip(tab == "up", { tab = "up" }, { Text("Create account") })
	}
	when (tab) {
		"in" -> {
			Input(login, "Name or email") { login = it }
			Input(password, "Password", secret = true) { password = it }
			Row {
				Button({ m.run { m.me = m.api.login(login, password) } }) { Text("Sign in") }
				if (m.info?.mail == true) TextButton({ tab = "forgot" }) { Text("Forgot password?") }
			}
		}
		"up" -> {
			Input(login, "Name") { login = it }
			Input(email, "Email (optional, to reset your password)") { email = it }
			Input(password, "Password (at least 8 characters)", secret = true) { password = it }
			Button({ m.run { m.me = m.api.register(login, email, password) } }) { Text("Create account") }
		}
		else -> {
			Input(email, "Email") { email = it }
			Button({
				m.run {
					m.api.forgot(email)
					m.say("If that email has an account, a link is on its way.")
					tab = "in"
				}
			}) { Text("Send reset link") }
		}
	}
}

@Composable
private fun Library(m: AppModel) = Panel {
	val context = LocalContext.current
	var list by remember { mutableStateOf<List<Upload>?>(null) }
	var round by remember { mutableIntStateOf(0) }
	LaunchedEffect(round) { runCatching { m.api.uploads() }.onSuccess { list = it } }
	Heading("Your videos")
	if (list.isNullOrEmpty()) Dim("Videos you upload are kept here.")
	list?.forEach { u ->
		Row(verticalAlignment = Alignment.CenterVertically) {
			Thumb(u.thumb, null, Modifier.size(80.dp, 45.dp))
			Column(Modifier.weight(1f).padding(start = 10.dp)) {
				Text(u.name, maxLines = 1, overflow = TextOverflow.Ellipsis)
				Dim("${u.size / 1048576 + 1} MB · ${java.text.DateFormat.getDateInstance(java.text.DateFormat.MEDIUM, java.util.Locale.ENGLISH).format(u.created.toLong())}")
			}
			var sure by remember(u.id) { mutableStateOf(false) }
			if (sure) TextButton({ m.run { m.api.deleteUpload(u.id); round++ } }) { Text("Really delete?") }
			else {
				GlyphButton(Glyph.Play, "Watch ${u.name} in a new room") { m.watch(u) }
				GlyphButton(Glyph.Link, "Copy the link of ${u.name}") { copyLink(m, context, u.url) }
				GlyphButton(Glyph.Close, "Delete ${u.name}") { sure = true }
			}
		}
	}
}
