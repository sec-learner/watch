package com.equzex.watch.ui

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Badge
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Tab
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.equzex.watch.AppModel
import com.equzex.watch.call.CallEngine
import com.equzex.watch.net.Floating
import com.equzex.watch.net.Media
import com.equzex.watch.net.Member
import com.equzex.watch.net.QueueItem
import com.equzex.watch.net.REACTIONS
import com.equzex.watch.net.ROLE_NAMES
import com.equzex.watch.net.RoomState
import com.equzex.watch.net.clock
import com.equzex.watch.play.PlayerEvents
import com.equzex.watch.play.Sync
import com.equzex.watch.play.createPlayer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.webrtc.PeerConnection
import org.webrtc.RendererCommon
import org.webrtc.SurfaceViewRenderer
import org.webrtc.VideoTrack

@Composable
fun RoomScreen(m: AppModel, id: String) {
	val closed by m.client.closed.collectAsStateWithLifecycle()
	val room by m.client.room.collectAsStateWithLifecycle()
	val members by m.client.members.collectAsStateWithLifecycle()
	val c = closed
	val r = room
	when {
		c?.code == "password" -> Middle {
			var pw by remember { mutableStateOf("") }
			Heading("This room is locked")
			if (c.message != "This room needs a password.") Text(c.message, color = MaterialTheme.colorScheme.error)
			Input(pw, "Password", secret = true) { pw = it }
			Button({ m.client.enter(id, pw) }) { Text("Enter") }
			TextButton({ m.home() }) { Text("Back to home") }
		}
		c != null -> Middle {
			Text(c.message)
			Button({ m.home() }) { Text("Back to home") }
		}
		r == null -> Middle { CircularProgressIndicator() }
		else -> InRoom(m, r, members)
	}
}

@Composable
private fun Middle(content: @Composable () -> Unit) = Column(
	Modifier.fillMaxSize().safeDrawingPadding().imePadding().padding(24.dp),
	Arrangement.spacedBy(14.dp, Alignment.CenterVertically),
	Alignment.CenterHorizontally,
) { content() }

@Composable
private fun InRoom(m: AppModel, r: RoomState, members: List<Member>) {
	val activity = LocalActivity.current ?: return
	var full by remember { mutableStateOf(false) }
	val bare = m.inPip
	BackHandler(full) { full = false }
	DisposableEffect(full) {
		val bars = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
		if (full) {
			activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
			bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
			bars.hide(WindowInsetsCompat.Type.systemBars())
		}
		onDispose {
			activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
			bars.show(WindowInsetsCompat.Type.systemBars())
		}
	}
	// A link that was shared to the app goes into the queue as soon as we are in.
	val shared = m.shared
	val online by m.client.online.collectAsStateWithLifecycle()
	LaunchedEffect(shared, online) {
		if (shared == null || !online) return@LaunchedEffect
		m.shared = null
		m.run { m.add(m.api.resolve(shared)) }
	}

	val base = Modifier.fillMaxSize().background(if (full || bare) Color.Black else MaterialTheme.colorScheme.background)
	Column(if (bare) base else base.safeDrawingPadding().imePadding()) {
		if (!full && !bare) Row(Modifier.padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
			GlyphButton(Glyph.Back, "Leave the room") { m.home() }
			Text(
				r.title, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold,
				maxLines = 1, overflow = TextOverflow.Ellipsis,
			)
			if (!online) Dim("Reconnecting…", Modifier.padding(end = 6.dp))
			GlyphButton(Glyph.Link, "Invite") {
				val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "${m.api.server}/r/${r.id}")
				activity.startActivity(Intent.createChooser(send, "Invite"))
			}
		}
		// Always at the same place in the layout, so that full screen and the small window keep the player.
		Stage(m, r, members, full, bare, if (full || bare) Modifier.weight(1f) else Modifier) { full = !full }
		if (!full && !bare) {
			CallBar(m, members)
			Tiles(m, members)
			Tabs(m, r, members, Modifier.weight(1f))
		}
	}
}

// ---- player ----

@Composable
private fun Stage(m: AppModel, r: RoomState, members: List<Member>, full: Boolean, bare: Boolean, modifier: Modifier, toggleFull: () -> Unit) {
	val client = m.client
	val cur = r.current
	var pos by remember { mutableDoubleStateOf(0.0) }
	var dur by remember { mutableDoubleStateOf(0.0) }
	var drag by remember { mutableStateOf<Float?>(null) }
	var problem by remember(cur?.id) { mutableStateOf<String?>(null) }

	Column(modifier) {
		Box(
			(if (full || bare) Modifier.weight(1f).fillMaxWidth() else Modifier.fillMaxWidth().aspectRatio(16f / 9f)).background(Color.Black),
			Alignment.Center,
		) {
			if (cur == null) Text("Nothing is playing. Add a video below.", color = Color.White)
			else key(cur.id) {
				PlayerBox(m, cur, { p, d -> pos = p; dur = d }) { problem = it }
			}
			problem?.let {
				Column(
					Modifier.fillMaxSize().background(Color(0xCC000000)).padding(16.dp),
					Arrangement.spacedBy(10.dp, Alignment.CenterVertically), Alignment.CenterHorizontally,
				) {
					Text(it, color = Color.White)
					val may = client.can("skip")
					if (!bare) Button({ client.send(if (may) "skip" else "voteSkip") }) { Text(if (may) "Skip it" else "Vote to skip") }
				}
			}
			val floats by client.floats.collectAsStateWithLifecycle()
			if (!bare) BoxWithConstraints(Modifier.fillMaxSize()) {
				floats.forEach { f -> key(f.id) { Rising(f, maxWidth.value, maxHeight.value) } }
			}
		}
		if (bare) return@Column

		if (r.play.wait) Text(
			"This video is still being converted. It continues by itself in a moment.",
			Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
			color = if (full) Color.White else MaterialTheme.colorScheme.onSurfaceVariant,
			style = MaterialTheme.typography.bodySmall,
		)
		val on = r.play.playing || r.play.wait
		val may = client.can("playback") && cur != null
		val live = dur.isInfinite()
		val tint = if (full) Color.White else MaterialTheme.colorScheme.onBackground
		androidx.compose.runtime.CompositionLocalProvider(androidx.compose.material3.LocalContentColor provides tint) {
			Slider(
				value = drag ?: if (live || dur <= 0) 0f else (pos / dur).toFloat().coerceIn(0f, 1f),
				onValueChange = { drag = it },
				onValueChangeFinished = {
					drag?.let { d ->
						pos = d * dur
						client.send("seek") { put("pos", pos) }
					}
					drag = null
				},
				enabled = may && !live && dur > 0,
				modifier = Modifier.padding(horizontal = 14.dp).size(width = androidx.compose.ui.unit.Dp.Unspecified, height = 28.dp).fillMaxWidth(),
			)
			Row(Modifier.padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
				val jump = { by: Int -> client.send("seek") { put("pos", r.play.positionAt(client.serverNow()) + by) } }
				GlyphButton(if (on) Glyph.Pause else Glyph.Play, if (on) "Pause" else "Play", may) {
					client.send(if (on) "pause" else "play")
				}
				GlyphButton(Glyph.Replay, "Back 10 seconds", may && !live) { jump(-10) }
				GlyphButton(Glyph.Forward, "Forward 10 seconds", may && !live) { jump(10) }
				if (client.can("skip")) GlyphButton(Glyph.Next, "Next video", cur != null) { client.send("skip") }
				else TextButton({ client.send("voteSkip") }, enabled = cur != null) { Text("Skip ${r.skipVotes.size}/${r.skipNeeded}") }
				val waiting = members.any { it.status == "buffering" && it.cid != client.cid }
				Text(
					if (live) "Live" else "${clock(drag?.let { it * dur } ?: pos)} / ${clock(dur)}" + if (waiting) " · waiting" else "",
					Modifier.weight(1f).padding(start = 4.dp), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall,
				)
				var speeds by remember { mutableStateOf(false) }
				Box {
					TextButton({ speeds = true }, enabled = may && !live) { Text("${"%.2f".format(java.util.Locale.ROOT, r.play.rate).trimEnd('0').trimEnd('.')}×") }
					androidx.compose.material3.DropdownMenu(speeds, { speeds = false }) {
						listOf(0.5, 0.75, 1.0, 1.25, 1.5, 2.0).forEach { x ->
							androidx.compose.material3.DropdownMenuItem({ Text("$x×") }, { speeds = false; client.send("rate") { put("rate", x) } })
						}
					}
				}
				GlyphButton(Glyph.Full, "Full screen", onClick = toggleFull)
			}
		}
	}
}

@Composable
private fun Rising(f: Floating, width: Float, height: Float) {
	val up = remember { Animatable(0f) }
	LaunchedEffect(Unit) { up.animateTo(1f, tween(3000, easing = LinearEasing)) }
	Column(
		Modifier.offset((f.x * (width - 60)).dp, (height - 60 - up.value * height * .8f).dp).alpha(1 - up.value),
		horizontalAlignment = Alignment.CenterHorizontally,
	) {
		Text(f.emoji, fontSize = 28.sp)
		Text(f.name, color = Color.White, fontSize = 11.sp)
	}
}

@Composable
private fun PlayerBox(m: AppModel, item: QueueItem, progress: (Double, Double) -> Unit, fail: (String) -> Unit) {
	val client = m.client
	val context = LocalContext.current
	val player = remember {
		createPlayer(context, item, m.api.server, object : PlayerEvents {
			override fun ended() = client.send("ended") { put("id", item.id) }
			override fun buffering(on: Boolean) = client.send("status") { put("status", if (on) "buffering" else "ok") }
			override fun error(message: String) = fail(message)
		})
	}
	val life = LocalLifecycleOwner.current
	var visible by remember { mutableStateOf(true) }
	DisposableEffect(Unit) {
		// Stopped means really hidden. The small picture-in-picture window only counts as paused.
		val o = LifecycleEventObserver { _, e ->
			if (e == Lifecycle.Event.ON_STOP) {
				visible = false
				player.pause()
			}
			if (e == Lifecycle.Event.ON_START) visible = true
		}
		life.lifecycle.addObserver(o)
		onDispose {
			life.lifecycle.removeObserver(o)
			player.release()
		}
	}
	LaunchedEffect(item.subs) { player.subtitles(item.subs) }

	var skips by remember { mutableStateOf(emptyList<List<Double>>()) }
	if (item.kind == "youtube") LaunchedEffect(Unit) { runCatching { m.api.segments(item.ref) }.onSuccess { skips = it } }

	val view = LocalView.current
	DisposableEffect(Unit) { onDispose { view.keepScreenOn = false } }

	LaunchedEffect(visible) {
		if (!visible) return@LaunchedEffect
		val sync = Sync(player.smooth)
		var speed = 1.0
		var lastSkip = 0L
		var reported = false
		while (true) {
			val s = client.room.value
			val now = System.currentTimeMillis()
			if (s != null && s.current?.id == item.id) {
				val d = player.duration
				val live = d.isInfinite()
				if (d > 0 && !live && s.current.duration == null && !reported) {
					reported = true
					client.send("duration") { put("id", item.id); put("seconds", d) }
				}
				val want = s.play.positionAt(client.serverNow())
				val total = if (live) d else s.current.duration ?: d
				progress(if (live) player.time else if (total > 0) minOf(want, total) else want, total)
				view.keepScreenOn = s.play.playing || s.play.wait
				if (player.ready) {
					val step = sync.step(s.play, client.serverNow(), player.time, d, player.paused, now)
					step.seekTo?.let(player::seek)
					when (step.play) {
						true -> player.play()
						false -> player.pause()
						null -> Unit
					}
					if (step.rate != speed) {
						speed = step.rate
						player.rate(speed)
					}
				}
				if (s.autoSkip && s.play.playing && client.isLeader && now - lastSkip > 3000) {
					skips.find { want >= it[0] && want < it[1] - 1 }?.let {
						lastSkip = now
						client.send("seek") { put("pos", it[1]) }
						m.say("Sponsor skipped.")
					}
				}
			}
			delay(400)
		}
	}
	AndroidView({ player.view }, Modifier.fillMaxSize())
}

// ---- call ----

@Composable
private fun CallBar(m: AppModel, members: List<Member>) {
	val call = m.call
	val context = LocalContext.current
	val phase by call.phase.collectAsStateWithLifecycle()
	val mine by call.mine.collectAsStateWithLifecycle()
	fun has(p: String) = ContextCompat.checkSelfPermission(context, p) == PackageManager.PERMISSION_GRANTED
	// Joining goes ahead even without the microphone: you can still listen.
	val askJoin = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { call.join() }
	val askMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { call.toggleMic() }
	val askCam = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { call.toggleCam() }
	val askScreen = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
		val d = it.data
		if (it.resultCode == Activity.RESULT_OK && d != null) call.startScreen(d)
	}
	Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
		if (phase != CallEngine.Phase.Yes) {
			val n = members.count { it.call != null }
			GlyphTextButton(
				Glyph.Phone,
				if (phase == CallEngine.Phase.Joining) "Connecting…" else if (n > 0) "Join call · $n" else "Start call",
				phase == CallEngine.Phase.No && m.client.can("call"),
			) {
				val want = listOfNotNull(
					Manifest.permission.RECORD_AUDIO,
					if (Build.VERSION.SDK_INT >= 33) Manifest.permission.POST_NOTIFICATIONS else null,
				).filterNot(::has)
				if (want.isEmpty()) call.join() else askJoin.launch(want.toTypedArray())
			}
		} else {
			GlyphButton(if (mine.mic) Glyph.Mic else Glyph.MicOff, if (mine.mic) "Mute" else "Unmute", on = mine.mic) {
				if (has(Manifest.permission.RECORD_AUDIO)) call.toggleMic() else askMic.launch(Manifest.permission.RECORD_AUDIO)
			}
			GlyphButton(if (mine.cam) Glyph.Cam else Glyph.CamOff, if (mine.cam) "Camera off" else "Camera on", on = mine.cam) {
				if (has(Manifest.permission.CAMERA)) call.toggleCam() else askCam.launch(Manifest.permission.CAMERA)
			}
			if (mine.cam) GlyphButton(Glyph.Replay, "Switch camera") { call.flipCamera() }
			GlyphButton(Glyph.Screen, if (mine.screen) "Stop sharing" else "Share screen", on = mine.screen) {
				if (mine.screen) call.clearVideo()
				else askScreen.launch(context.getSystemService(MediaProjectionManager::class.java).createScreenCaptureIntent())
			}
			TextButton({ call.hangUp() }) { Text("Leave call", color = MaterialTheme.colorScheme.error) }
		}
		REACTIONS.forEach { e ->
			TextButton({ m.client.send("react") { put("emoji", e) } }, Modifier.size(44.dp), m.client.can("chat"), contentPadding = PaddingValues(0.dp)) {
				Text(e, fontSize = 20.sp)
			}
		}
	}
}

@Composable
private fun Tiles(m: AppModel, members: List<Member>) {
	val call = m.call
	val phase by call.phase.collectAsStateWithLifecycle()
	if (phase != CallEngine.Phase.Yes) return
	val mine by call.mine.collectAsStateWithLifecycle()
	val local by call.localVideo.collectAsStateWithLifecycle()
	val remote by call.remoteVideo.collectAsStateWithLifecycle()
	val states by call.states.collectAsStateWithLifecycle()
	val speaking by call.speaking.collectAsStateWithLifecycle()
	Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(8.dp), Arrangement.spacedBy(8.dp)) {
		members.filter { it.call != null }.forEach { p ->
			key(p.cid) {
				val own = p.cid == m.client.cid
				val c = if (own) mine else p.call!!
				val track = (if (own) local else remote[p.cid])?.takeIf { c.cam || c.screen }
				Box(
					Modifier.size(150.dp, 100.dp).clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.surfaceContainerHigh)
						.border(2.dp, if (p.cid in speaking && c.mic) Good else Color.Transparent, RoundedCornerShape(12.dp)),
					Alignment.Center,
				) {
					if (track != null) key(track) { VideoView(call, track, own && c.cam, c.screen) }
					else Text(p.name.take(1).uppercase(), style = MaterialTheme.typography.headlineMedium)
					Row(
						Modifier.align(Alignment.BottomStart).padding(5.dp).background(Color(0xAA000000), RoundedCornerShape(6.dp)).padding(horizontal = 5.dp),
						verticalAlignment = Alignment.CenterVertically,
					) {
						if (!c.mic) GlyphIcon(Glyph.MicOff, 12, Color.White)
						val link = when (states[p.cid]) {
							PeerConnection.PeerConnectionState.CONNECTED -> ""
							PeerConnection.PeerConnectionState.FAILED -> " · no connection"
							else -> " · connecting"
						}
						Text(if (own) "You" else p.name + link, color = Color.White, fontSize = 11.sp, maxLines = 1)
					}
				}
			}
		}
	}
}

@Composable
private fun VideoView(call: CallEngine, track: VideoTrack, mirror: Boolean, fit: Boolean) = AndroidView(
	factory = { c ->
		SurfaceViewRenderer(c).apply {
			init(call.egl.eglBaseContext, null)
			setEnableHardwareScaler(true)
			setZOrderMediaOverlay(true)
			track.addSink(this)
		}
	},
	modifier = Modifier.fillMaxSize(),
	update = {
		it.setMirror(mirror)
		it.setScalingType(if (fit) RendererCommon.ScalingType.SCALE_ASPECT_FIT else RendererCommon.ScalingType.SCALE_ASPECT_FILL)
	},
	onRelease = {
		// The track may already be gone when the other person left.
		runCatching { track.removeSink(it) }
		it.release()
	},
)

// ---- tabs ----

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Tabs(m: AppModel, r: RoomState, members: List<Member>, modifier: Modifier) {
	var tab by remember { mutableIntStateOf(0) }
	val chat by m.client.chat.collectAsStateWithLifecycle()
	val lines = chat.lastOrNull { it.uid != null && it.uid != m.client.uid }?.id
	var read by remember { mutableStateOf(lines) }
	if (tab == 1) LaunchedEffect(lines) { read = lines }
	Column(modifier) {
		PrimaryTabRow(tab, containerColor = MaterialTheme.colorScheme.background) {
			listOf(if (r.queue.isEmpty()) "Queue" else "Queue ${r.queue.size}", "Chat", "People ${members.size}", "Room").forEachIndexed { i, t ->
				Tab(tab == i, { tab = i }, unselectedContentColor = MaterialTheme.colorScheme.onSurfaceVariant, text = {
					Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
						Text(t, maxLines = 1)
						if (i == 1 && tab != 1 && lines != read) Badge(containerColor = Cyan)
					}
				})
			}
		}
		when (tab) {
			0 -> Queue(m, r)
			1 -> ChatTab(m)
			2 -> People(m, members)
			else -> Settings(m, r)
		}
	}
}

@Composable
private fun Queue(m: AppModel, r: RoomState) {
	val client = m.client
	var text by remember { mutableStateOf("") }
	var found by remember { mutableStateOf<List<Media>?>(null) }
	var busy by remember { mutableStateOf(false) }
	val context = LocalContext.current
	val scope = rememberCoroutineScope()
	// The file picker, because Android's photo picker leaves out AVI, WMV and others.
	val pickVideo = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { it?.let(m::upload) }
	val pickSubs = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
		if (uri != null) m.run {
			val t = withContext(Dispatchers.IO) { context.contentResolver.openInputStream(uri)?.use { it.readNBytesCompat(900_001) } }
			if (t == null || t.size > 900_000) return@run m.say("That subtitle file is too large.")
			val url = m.api.subtitles(t.decodeToString())
			client.send("subs") { put("url", url) }
		}
	}
	val focus = LocalFocusManager.current
	fun submit() {
		val q = text.trim()
		if (q.isEmpty() || busy) return
		// Closes the keyboard, which would cover the results.
		focus.clearFocus()
		busy = true
		scope.launch {
			m.run {
				if (!Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(q)) found = m.api.search(q)
				else {
					val items = m.api.resolve(q)
					if (items.size == 1) {
						m.add(items)
						text = ""
						found = null
					} else found = items
				}
			}.join()
			busy = false
		}
	}
	val list = if (r.mode == "vote") r.queue.sortedByDescending { it.votes.size } else r.queue
	LazyColumn(contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
		if (client.can("add")) {
			item("add") {
				Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
					Input(text, if (m.info?.search == true) "Paste a link or search YouTube" else "Paste a video link", Modifier.weight(1f)) { text = it }
					Button({ submit() }, enabled = !busy) { Text(if (busy) "…" else "Add") }
				}
			}
			item("tools") {
				Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
					val up = m.uploading
					if (up == null) GlyphTextButton(Glyph.Upload, "Upload") { pickVideo.launch(arrayOf("video/*", "audio/*", "application/octet-stream")) }
					else GlyphTextButton(Glyph.Close, "${if (m.converting) "Converting " else ""}${(up * 100).toInt()}% · Cancel") { m.cancelUpload() }
					if (m.me?.account == true) OutlinedButton({
						m.run {
							val mine = m.api.uploads()
							if (mine.isEmpty()) m.say("You have no uploaded videos yet.")
							else found = mine.map { Media("file", it.url, it.name) }
						}
					}) { Text("My videos") }
					if (r.current != null && r.current.kind !in listOf("youtube", "vimeo")) {
						if (r.current.subs == null) GlyphTextButton(Glyph.Captions, "Subtitles") { pickSubs.launch("*/*") }
						else GlyphTextButton(Glyph.Captions, "Remove subtitles") { client.send("subs") { put("url", "") } }
					}
				}
			}
		}
		found?.let { f ->
			item("found") {
				Row(verticalAlignment = Alignment.CenterVertically) {
					Text(if (f.isEmpty()) "Nothing found" else "${f.size} found", Modifier.weight(1f), fontWeight = FontWeight.Bold)
					if (f.size > 1) TextButton({ m.add(f); found = null }) { Text("Add all") }
					GlyphButton(Glyph.Close, "Close results") { found = null }
				}
			}
			itemsIndexed(f, { i, _ -> "f$i" }) { _, x ->
				MediaRow(x, null) {
					GlyphButton(Glyph.Top, "Play next") { m.add(listOf(x), true) }
					GlyphButton(Glyph.Plus, "Add to queue") { m.add(listOf(x)) }
				}
			}
		}
		if (list.isNotEmpty()) item("bar") {
			Row(verticalAlignment = Alignment.CenterVertically) {
				Dim(
					when (r.mode) {
						"vote" -> "Most votes plays next"
						"loop" -> "Loops forever"
						"repeat" -> "Repeating the current video"
						else -> "In order"
					},
					Modifier.weight(1f),
				)
				GlyphButton(Glyph.Shuffle, "Shuffle", client.can("order")) { client.send("shuffle") }
				var sure by remember { mutableStateOf(false) }
				TextButton({ if (sure) client.send("clear"); sure = !sure }, enabled = client.can("remove")) { Text(if (sure) "Really clear?" else "Clear") }
			}
		}
		itemsIndexed(list, { _, x -> x.id }) { i, x ->
			MediaRow(x, "Added by ${x.by}", Modifier.clickable(client.can("skip"), "Play now") { client.send("playNow") { put("id", x.id) } }) {
				if (r.mode == "vote") TextButton({ client.send("vote") { put("id", x.id) } }) {
					GlyphIcon(Glyph.Up, 18, if (client.uid in x.votes) Cyan else MaterialTheme.colorScheme.onSurfaceVariant)
					Text(" ${x.votes.size}")
				} else if (client.can("order") && i > 0) GlyphButton(Glyph.Top, "Move to top") { client.send("move") { put("id", x.id); put("to", 0) } }
				if (client.can("remove")) GlyphButton(Glyph.Close, "Remove") { client.send("remove") { put("id", x.id) } }
			}
		}
		if (list.isEmpty() && found == null) item("empty") {
			Dim("The queue is empty. YouTube, Google Drive, Dropbox, Archive.org and direct video links work. You can also share a video to equzex from another app.")
		}
	}
}

/** InputStream.readNBytes only exists on newer phones. */
private fun java.io.InputStream.readNBytesCompat(max: Int): ByteArray {
	val out = java.io.ByteArrayOutputStream()
	val buf = ByteArray(8192)
	while (out.size() < max) {
		val n = read(buf)
		if (n < 0) break
		out.write(buf, 0, n)
	}
	return out.toByteArray()
}

@Composable
private fun ChatTab(m: AppModel) {
	val lines by m.client.chat.collectAsStateWithLifecycle()
	val list = rememberLazyListState()
	var text by remember { mutableStateOf("") }
	LaunchedEffect(lines.lastOrNull()?.id) { if (lines.isNotEmpty()) list.animateScrollToItem(lines.lastIndex) }
	Column(Modifier.fillMaxSize().padding(12.dp), Arrangement.spacedBy(8.dp)) {
		LazyColumn(Modifier.weight(1f), list, verticalArrangement = Arrangement.spacedBy(5.dp)) {
			items(lines, { it.id }) { c ->
				if (c.uid == null) Dim(c.text)
				else Text(
					androidx.compose.ui.text.buildAnnotatedString {
						pushStyle(androidx.compose.ui.text.SpanStyle(if (c.uid == m.client.uid) Violet else Cyan, fontWeight = FontWeight.Bold))
						append(c.name.orEmpty())
						pop()
						append("  ${c.text}")
					},
				)
			}
		}
		if (!m.client.can("chat")) return@Column Dim("Chat is limited in this room.")
		Row(verticalAlignment = Alignment.CenterVertically) {
			OutlinedTextField(text, { text = it.take(500) }, Modifier.weight(1f), placeholder = { Text("Message") }, maxLines = 3, shape = RoundedCornerShape(12.dp))
			GlyphButton(Glyph.Send, "Send", text.isNotBlank()) {
				m.client.send("chat") { put("text", text) }
				text = ""
			}
		}
	}
}

@Composable
private fun People(m: AppModel, members: List<Member>) {
	val client = m.client
	val mine = client.self?.role ?: 0
	LazyColumn(contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
		items(members, { it.cid }) { p ->
			Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
				val dot = when (p.status) {
					"buffering" -> Warn
					"away" -> Color.Gray
					else -> Good
				}
				Box(Modifier.size(9.dp).background(dot, CircleShape))
				Text(p.name + if (p.cid == client.cid) " (you)" else "", Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
				if (p.call != null) GlyphIcon(Glyph.Phone, 16)
				if (client.can("settings") && p.role < mine) Choice(
					p.role,
					buildList {
						if (p.role > 1) add(0 to "No special role") else add(p.role to ROLE_NAMES[p.role])
						for (i in 2 until mine) add(i to ROLE_NAMES[i])
					},
				) { client.send("role") { put("uid", p.uid); put("role", it) } }
				else if (p.role > 1) Dim(ROLE_NAMES[p.role])
				if (client.can("kick") && p.role < mine) {
					var sure by remember { mutableStateOf(false) }
					TextButton({ if (sure) client.send("kick") { put("cid", p.cid) }; sure = !sure }) { Text(if (sure) "Really remove?" else "Remove") }
				}
			}
		}
	}
}

private val MODES = listOf("queue" to "In order", "vote" to "Vote for next", "loop" to "Loop the queue", "repeat" to "Repeat one")
private val ACTIONS = listOf(
	"playback" to "Play, pause and seek", "skip" to "Skip videos", "add" to "Add videos", "remove" to "Remove videos",
	"order" to "Reorder the queue", "chat" to "Chat and react", "call" to "Join the call", "kick" to "Remove people",
	"settings" to "Change settings and roles",
)
private val WHO = listOf("Everyone", "Members", "Trusted", "Moderators", "Owner")

@Composable
private fun Settings(m: AppModel, r: RoomState) {
	val client = m.client
	val may = client.can("settings")
	val mine = client.self?.role ?: 0
	fun set(f: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit) = client.send("settings") { putJsonObject("patch", f) }
	Column(Modifier.verticalScroll(rememberScrollState()).padding(12.dp), Arrangement.spacedBy(10.dp)) {
		if (!may) Dim("Only moderators can change these settings.")
		if (may) {
			var title by remember(r.title) { mutableStateOf(r.title) }
			Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
				Input(title, "Room name", Modifier.weight(1f)) { title = it.take(60) }
				if (title != r.title) Button({ set { put("title", title) } }) { Text("Save") }
			}
		}
		Row(verticalAlignment = Alignment.CenterVertically) {
			Text("What plays next", Modifier.weight(1f))
			Choice(r.mode, MODES, may) { set { put("mode", it) } }
		}
		Toggle("Skip sponsors in YouTube videos", r.autoSkip, may) { set { put("autoSkip", it) } }
		Toggle("Show on the home page", r.visibility == "public", may) { set { put("visibility", if (it) "public" else "unlisted") } }
		if (may) {
			var pw by remember { mutableStateOf("") }
			Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
				Input(pw, if (r.locked) "New password" else "Add a password", Modifier.weight(1f), secret = true) { pw = it }
				if (pw.isNotEmpty()) Button({ set { put("password", pw) }; pw = ""; m.say("Password saved.") }) { Text("Set") }
				else if (r.locked) OutlinedButton({ set { put("password", "") } }) { Text("Remove") }
			}
		}
		Heading("Who can")
		ACTIONS.forEach { (a, label) ->
			Row(verticalAlignment = Alignment.CenterVertically) {
				Text(label, Modifier.weight(1f))
				val now = r.perms[a] ?: 0
				val low = if (a == "kick" || a == "settings") 2 else 0
				Choice(now, WHO.mapIndexed { i, n -> i to n }.filter { (i, _) -> i == now || i in low..mine }, may && now <= mine) { v ->
					set { putJsonObject("perms") { put(a, v) } }
				}
			}
		}
	}
}
