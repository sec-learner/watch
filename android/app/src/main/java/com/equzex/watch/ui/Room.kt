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
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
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
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Badge
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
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
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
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
import com.equzex.watch.net.ChatLine
import com.equzex.watch.net.Floating
import com.equzex.watch.net.Media
import com.equzex.watch.net.Member
import com.equzex.watch.net.QueueItem
import com.equzex.watch.net.ROLE_NAMES
import com.equzex.watch.net.ReadyCheck
import com.equzex.watch.net.RoomState
import com.equzex.watch.net.DEFAULT_SKIP
import com.equzex.watch.net.clock
import com.equzex.watch.net.linkIn
import com.equzex.watch.net.seconds
import com.equzex.watch.play.PlayerEvents
import com.equzex.watch.play.Sync
import com.equzex.watch.play.createPlayer
import com.equzex.watch.upload.Uploads
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.put
import kotlinx.serialization.json.add
import kotlinx.serialization.json.putJsonArray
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
	val waiting by m.client.waiting.collectAsStateWithLifecycle()
	val c = closed
	val r = room
	when {
		c?.code == "password" -> Middle {
			var pw by remember { mutableStateOf("") }
			Heading("This room is locked")
			if (c.message != "This room needs a password.") Text(c.message, color = MaterialTheme.colorScheme.error)
			Input(pw, "Password", secret = true) { pw = it }
			Button({ m.client.unlock(id, pw) }) { Text("Enter") }
			TextButton({ m.home() }) { Text("Back to home") }
		}
		c != null -> Middle {
			Text(c.message)
			Button({ m.home() }) { Text("Back to home") }
		}
		r == null && waiting -> Middle {
			GlyphIcon(Glyph.Lock, 36)
			Heading("This room is private")
			Text("You asked to come in as “${m.me?.name.orEmpty()}”. Somebody in the room has to let you in.", textAlign = androidx.compose.ui.text.style.TextAlign.Center)
			Dim("Keep the app open. If nobody answers, ask them for an invite link.")
			TextButton({ m.home() }) { Text("Back to home") }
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

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun InRoom(m: AppModel, r: RoomState, members: List<Member>) {
	val activity = LocalActivity.current ?: return
	var full by remember { mutableStateOf(false) }
	/** Whose picture covers the screen, and whether it is a wide one. */
	var big by remember { mutableStateOf<String?>(null) }
	var wide by remember(big) { mutableStateOf(false) }
	var tab by remember { mutableIntStateOf(0) }
	val bare = m.inPip
	BackHandler(full) { full = false }
	DisposableEffect(full, big, wide) {
		val bars = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
		if (full || big != null) {
			if (full || wide) activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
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
	Box { Column(if (bare) base else base.safeDrawingPadding().imePadding()) {
		if (!full && !bare) Row(Modifier.padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
			GlyphButton(Glyph.Back, "Leave the room") { m.home() }
			// Nothing may cover YouTube's small player, so there the last message takes the place of the title for a moment.
			val news = if (r.current.embedded && tab != 1) freshLines(m).lastOrNull() else null
			if (news != null) Text(chatText(news), Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
			else Column(Modifier.weight(1f)) {
				Text(r.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
				if (!r.about.isNullOrEmpty()) Text(
					r.about, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall,
					maxLines = 1, overflow = TextOverflow.Ellipsis,
				)
			}
			if (!online) Dim("Reconnecting…", Modifier.padding(end = 6.dp))
			SaveButton(m, r, members)
			GlyphButton(Glyph.Link, "Invite") {
				fun share(end: String, title: String) = activity.startActivity(
					Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "${m.api.server}/r/${r.id}$end"), title),
				)
				// Private rooms get a fresh link for each person, other rooms have one link for all.
				if (r.visibility == "private" && m.client.can("kick")) m.client.newInvite { share("#i=$it", "Invite for one person") }
				else share("", "Invite")
			}
		}
		if (!full && !bare) Knocks(m)
		// Always at the same place in the layout, so that full screen and the small window keep the player.
		Stage(m, r, members, full, bare, if (full || bare) Modifier.weight(1f) else Modifier, { tab = 1 }) { full = !full }
		if (!full && !bare) {
			// The keyboard needs the space.
			if (!WindowInsets.isImeVisible) {
				CallBar(m, r, members)
				UploadBox(m)
				// Two views of the same kind cannot lie on top of each other.
				if (big == null) Tiles(m, members) { big = it }
			}
			Tabs(m, r, members, tab, { tab = it }, Modifier.weight(1f))
		}
	}
	big?.let { id -> if (!bare) BigPicture(m, id, members, { wide = it }) { big = null } } }
}

/** The owner keeps the room, everyone else puts it on their own list. */
@Composable
private fun SaveButton(m: AppModel, r: RoomState, members: List<Member>) {
	val saved by m.client.saved.collectAsStateWithLifecycle()
	val owner = members.find { it.cid == m.client.cid }?.role == 4
	if (owner == r.permanent) return
	GlyphButton(Glyph.Save, if (saved) "Remove from saved rooms" else "Save this room", on = saved) {
		m.run {
			if (saved) m.api.unsaveRoom(r.id) else m.api.saveRoom(r.id)
			if (!owner) m.client.saved.value = !saved
			m.say(if (saved) "Removed from your list." else "Saved. You find it on the home page, only you can see it there.")
		}
	}
}

/** People in front of a private room. */
@Composable
private fun Knocks(m: AppModel) {
	val door by m.client.door.collectAsStateWithLifecycle()
	if (!m.client.can("kick")) return
	door?.waiting?.forEach { k ->
		key(k.uid) {
			Row(
				Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainerHigh).padding(start = 14.dp, end = 8.dp, top = 4.dp, bottom = 4.dp),
				Arrangement.spacedBy(4.dp), Alignment.CenterVertically,
			) {
				Column(Modifier.weight(1f)) {
					Text("${k.name} wants to come in", fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
					Dim(if (k.account) "Has an account" else "Guest, anyone can pick this name")
				}
				fun answer(ok: Boolean) = m.client.send("letIn") { put("uid", k.uid); put("ok", ok) }
				TextButton({ answer(false) }) { Text("No") }
				Button({ answer(true) }) { Text("Let in") }
			}
		}
	}
}

@Composable
private fun AllowedPeople(m: AppModel) {
	val door by m.client.door.collectAsStateWithLifecycle()
	val d = door ?: return
	Heading("Allowed to come in")
	if (d.allowed.isEmpty()) Dim("Nobody yet. Press the link button at the top to invite one person.")
	d.allowed.forEach { p ->
		key(p.uid) {
			Row(verticalAlignment = Alignment.CenterVertically) {
				Text(p.name, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
				var sure by remember { mutableStateOf(false) }
				TextButton({ if (sure) m.client.send("forget") { put("uid", p.uid) }; sure = !sure }) { Text(if (sure) "Really remove?" else "Remove") }
			}
		}
	}
	if (d.invites > 0) Row(verticalAlignment = Alignment.CenterVertically) {
		Text(if (d.invites == 1) "1 unused invite" else "${d.invites} unused invites", Modifier.weight(1f))
		TextButton({ m.client.send("cancelInvites") }) { Text("Cancel all") }
	}
}

// ---- player ----

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Stage(m: AppModel, r: RoomState, members: List<Member>, full: Boolean, bare: Boolean, modifier: Modifier, openChat: () -> Unit, toggleFull: () -> Unit) {
	val client = m.client
	val cur = r.current
	var pos by remember { mutableDoubleStateOf(0.0) }
	var dur by remember { mutableDoubleStateOf(0.0) }
	var drag by remember { mutableStateOf<Float?>(null) }
	var problem by remember(cur?.id) { mutableStateOf<String?>(null) }
	var sounds by remember(cur?.id) { mutableStateOf<Sounds?>(null) }
	var chatting by remember { mutableStateOf(false) }
	val layer = !bare && (full || (cur != null && !cur.embedded))
	LaunchedEffect(full, layer) { if (!full) chatting = false }
	BackHandler(chatting && layer) { chatting = false }

	Column(modifier) {
		Box(
			(if (full || bare) Modifier.weight(1f).fillMaxWidth() else Modifier.fillMaxWidth().aspectRatio(16f / 9f)).background(Color.Black),
			Alignment.Center,
		) {
			if (cur == null) Text("Nothing is playing. Add a video below.", color = Color.White)
			else key(cur.id, cur.kind == "youtube" && m.my.captions) {
				PlayerBox(m, cur, { p, d -> pos = p; dur = d }, { sounds = it }) { problem = it }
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
			if (problem == null) r.ready?.let { Ready(m, it, members, bare) }
			if (layer) Row(Modifier.fillMaxSize().padding(8.dp), verticalAlignment = Alignment.Bottom) {
				Box(Modifier.weight(1f).fillMaxHeight()) {
					if (!chatting) FreshChat(m, Modifier.align(Alignment.BottomStart).fillMaxWidth(if (full) .45f else .75f))
					if (full) MiniTiles(m, members, Modifier.align(Alignment.BottomEnd))
				}
				if (chatting) OverChat(m, Modifier.fillMaxWidth(if (!full) .7f else if (WindowInsets.isImeVisible) 1f else .4f).padding(start = 8.dp))
			}
			val floats by client.floats.collectAsStateWithLifecycle()
			if (!bare) BoxWithConstraints(Modifier.fillMaxSize()) {
				floats.forEach { f -> key(f.id) { Rising(f, maxWidth.value, maxHeight.value) } }
			}
		}
		// While typing in full screen the keyboard needs the space.
		if (bare || (full && WindowInsets.isImeVisible)) return@Column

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
			val waiting = members.any { it.status == "buffering" && it.cid != client.cid }
			val time = @Composable { m: Modifier ->
				Text(
					if (live) "Live" else "${clock(drag?.let { it * dur } ?: pos)} / ${clock(dur)}" + if (waiting) " · waiting" else "",
					m, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall,
				)
			}
			// On an upright phone the buttons leave no room for the time of a long film.
			if (!full) time(Modifier.padding(horizontal = 16.dp))
			Row(Modifier.padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
				val jump = { by: Int -> client.send("seek") { put("pos", r.play.positionAt(client.serverNow()) + by) } }
				GlyphButton(if (on) Glyph.Pause else Glyph.Play, if (on) "Pause" else "Play", may) {
					client.send(if (on) "pause" else "play")
				}
				GlyphButton(Glyph.Replay, "Back 10 seconds", may && !live) { jump(-10) }
				GlyphButton(Glyph.Forward, "Forward 10 seconds", may && !live) { jump(10) }
				if (client.can("skip")) GlyphButton(Glyph.Next, "Next video", cur != null) { client.send("skip") }
				else TextButton({ client.send("voteSkip") }, enabled = cur != null) { Text("Skip ${r.skipVotes.size}/${r.skipNeeded}") }
				if (full) time(Modifier.weight(1f).padding(start = 4.dp)) else Box(Modifier.weight(1f))
				sounds?.let { s ->
					var open by remember { mutableStateOf(false) }
					Box {
						GlyphButton(Glyph.Language, "Audio language") { open = true }
						androidx.compose.material3.DropdownMenu(open, { open = false }) {
							s.names.forEachIndexed { i, n ->
								androidx.compose.material3.DropdownMenuItem(
									{ Text(n, color = if (i == s.now) Cyan else Color.Unspecified, fontWeight = if (i == s.now) FontWeight.Bold else null) },
									{ open = false; s.choose(i) },
								)
							}
						}
					}
				}
				var speeds by remember { mutableStateOf(false) }
				Box {
					TextButton({ speeds = true }, enabled = may && !live) { Text("${"%.2f".format(java.util.Locale.ROOT, r.play.rate).trimEnd('0').trimEnd('.')}×") }
					androidx.compose.material3.DropdownMenu(speeds, { speeds = false }) {
						listOf(0.5, 0.75, 1.0, 1.25, 1.5, 2.0).forEach { x ->
							androidx.compose.material3.DropdownMenuItem({ Text("$x×") }, { speeds = false; client.send("rate") { put("rate", x) } })
						}
					}
				}
				GlyphButton(Glyph.Chat, "Chat over the video", on = layer && chatting) { if (layer) chatting = !chatting else openChat() }
				GlyphButton(Glyph.Full, "Full screen", onClick = toggleFull)
			}
		}
	}
}

private class Sounds(val names: List<String>, val now: Int, val choose: (Int) -> Unit)

/** Asks everyone whether they are ready, then counts down. */
@Composable
private fun Ready(m: AppModel, c: ReadyCheck, members: List<Member>, bare: Boolean) {
	val client = m.client
	fun act(what: String) = client.send("ready") { put("act", what) }
	Column(
		Modifier.fillMaxSize().background(Color(0xCC000000)).verticalScroll(rememberScrollState()).padding(10.dp),
		Arrangement.spacedBy(8.dp, Alignment.CenterVertically), Alignment.CenterHorizontally,
	) {
		if (c.at != null) {
			var left by remember { mutableIntStateOf(3) }
			LaunchedEffect(c.at) {
				while (true) {
					left = kotlin.math.ceil((c.at - client.serverNow()) / 1000).toInt().coerceIn(1, 3)
					delay(100)
				}
			}
			Text("$left", color = Color.White, fontSize = 64.sp, fontWeight = FontWeight.Bold)
			if (!bare && client.can("playback")) OutlinedButton({ act("cancel") }) { Text("Cancel", color = Color.White) }
			return@Column
		}
		val people = members.distinctBy { it.uid }
		Text("Is everyone ready?", color = Color.White, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
		Text(
			people.joinToString("   ") { (if (it.uid in c.uids) "✓ " else "… ") + it.name },
			color = Color.White, style = MaterialTheme.typography.bodySmall, maxLines = 3, overflow = TextOverflow.Ellipsis,
		)
		if (bare) return@Column
		val mine = client.uid in c.uids
		Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
			if (mine) OutlinedButton({ act("no") }) { Text("Not yet", color = Color.White) } else Button({ act("yes") }) { Text("I'm ready") }
			if (client.can("playback")) {
				OutlinedButton({ act("go") }) { Text("Start now", color = Color.White) }
				OutlinedButton({ act("cancel") }) { Text("Cancel", color = Color.White) }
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
private fun PlayerBox(m: AppModel, item: QueueItem, progress: (Double, Double) -> Unit, languages: (Sounds?) -> Unit, fail: (String) -> Unit) {
	val client = m.client
	val context = LocalContext.current
	var choose: (Int) -> Unit = {}
	var picked = false
	val player = remember {
		createPlayer(context, item, m.api.server, m.my.captions, object : PlayerEvents {
			override fun ended() = client.send("ended") { put("id", item.id) }
			override fun buffering(on: Boolean) = client.send("status") { put("status", if (on) "buffering" else "ok") }
			override fun error(message: String) = fail(message)
			override fun silent() = m.say("This phone cannot play the sound of this video.")
			override fun sounds(names: List<String>, now: Int) {
				if (names.size < 2) return languages(null)
				languages(Sounds(names, now) { i ->
					m.language = names[i]
					choose(i)
				})
				// The language picked last time, when this video has it too.
				val i = names.indexOf(m.language)
				if (!picked && i >= 0 && i != now) choose(i)
				picked = true
			}
		}).also { p -> choose = p::sound }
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
	val state by client.room.collectAsStateWithLifecycle()
	val kinds = if (state?.autoSkip == true) state?.skipKinds ?: DEFAULT_SKIP else emptyList()
	if (item.kind == "youtube") LaunchedEffect(kinds) {
		skips = emptyList()
		if (kinds.isNotEmpty()) runCatching { m.api.segments(item.ref, kinds) }.onSuccess { skips = it }
	}
	LaunchedEffect(m.my.boost) { player.boost(m.my.boost) }

	// Quieter while someone talks. In small steps, so that it fades instead of jumping, and slower on the way back.
	val talking by m.call.talking.collectAsStateWithLifecycle()
	val duck by m.call.duck.collectAsStateWithLifecycle()
	var share by remember { mutableFloatStateOf(1f) }
	LaunchedEffect(talking && duck) {
		val goal = if (talking && duck) .25f else 1f
		while (share != goal) {
			val d = goal - share
			share = if (kotlin.math.abs(d) < .08f) goal else share + if (d < 0) -.15f else .075f
			player.volume(share)
			delay(60)
		}
	}

	val view = LocalView.current
	DisposableEffect(Unit) { onDispose { view.keepScreenOn = false } }

	LaunchedEffect(visible) {
		if (!visible) return@LaunchedEffect
		val sync = Sync(player.smooth)
		var speed = 1.0
		var lastSkip = 0L
		var reported = false
		var started = false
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
					// Changes made while a web player was still loading were lost.
					if (!started) player.volume(share)
					started = true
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
						m.say("Part skipped.")
					}
				}
			}
			delay(400)
		}
	}
	AndroidView({ player.view }, Modifier.fillMaxSize())
}

// ---- call ----

private const val NO_MIC = "The microphone is not allowed, so you can only listen. Allow it for this app in the phone's settings."

@Composable
private fun CallBar(m: AppModel, r: RoomState, members: List<Member>) {
	val call = m.call
	val context = LocalContext.current
	val phase by call.phase.collectAsStateWithLifecycle()
	val mine by call.mine.collectAsStateWithLifecycle()
	val ptt by call.pushToTalk.collectAsStateWithLifecycle()
	var settings by remember { mutableStateOf(false) }
	if (settings) CallSettings(m, members) { settings = false }
	fun has(p: String) = ContextCompat.checkSelfPermission(context, p) == PackageManager.PERMISSION_GRANTED
	// Joining goes ahead even without the microphone: you can still listen.
	val askJoin = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
		if (!has(Manifest.permission.RECORD_AUDIO)) m.say(NO_MIC)
		call.join()
	}
	val askMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
		if (!ok) m.say(NO_MIC) else if (!call.pushToTalk.value) call.toggleMic()
	}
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
			if (ptt) TalkButton(mine.mic) { on ->
				if (has(Manifest.permission.RECORD_AUDIO)) call.talk(on) else if (on) askMic.launch(Manifest.permission.RECORD_AUDIO)
			} else GlyphButton(if (mine.mic) Glyph.Mic else Glyph.MicOff, if (mine.mic) "Mute" else "Unmute", on = mine.mic) {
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
			GlyphButton(Glyph.Tune, "Call settings") { settings = true }
			TextButton({ call.hangUp() }) { Text("Leave call", color = MaterialTheme.colorScheme.error) }
		}
		if (m.client.can("playback")) TextButton({ m.client.send("ready") { put("act", "ask") } }, enabled = r.current != null && r.ready == null) { Text("Ready check") }
		m.my.reactions.forEach { e ->
			TextButton({ m.client.send("react") { put("emoji", e) } }, Modifier.size(44.dp), m.client.can("chat"), contentPadding = PaddingValues(0.dp)) {
				Text(e, fontSize = 20.sp)
			}
		}
		var picking by remember { mutableStateOf(false) }
		GlyphButton(Glyph.Tune, "Choose your emoji") { picking = true }
		if (picking) EmojiPicker(m) { picking = false }
	}
}

@Composable
private fun TalkButton(on: Boolean, talk: (Boolean) -> Unit) {
	val now by rememberUpdatedState(talk)
	DisposableEffect(Unit) { onDispose { now(false) } }
	Row(
		Modifier.padding(horizontal = 4.dp).clip(RoundedCornerShape(20.dp)).background(if (on) Violet else MaterialTheme.colorScheme.surfaceContainerHigh)
			.semantics { contentDescription = "Hold to talk" }
			.pointerInput(Unit) {
				awaitEachGesture {
					awaitFirstDown().consume()
					now(true)
					try {
						// Taken from the row around it, which would otherwise scroll and let go.
						do {
							val e = awaitPointerEvent()
							e.changes.forEach { it.consume() }
						} while (e.changes.any { it.pressed })
					} finally {
						now(false)
					}
				}
			}
			.padding(horizontal = 14.dp, vertical = 10.dp),
		Arrangement.spacedBy(6.dp), Alignment.CenterVertically,
	) {
		val tint = if (on) Color.White else MaterialTheme.colorScheme.onBackground
		GlyphIcon(if (on) Glyph.Mic else Glyph.MicOff, 18, tint)
		Text(if (on) "Talking" else "Hold to talk", color = tint, style = MaterialTheme.typography.labelLarge)
	}
}

@Composable
private fun CallSettings(m: AppModel, members: List<Member>, close: () -> Unit) {
	val call = m.call
	val duck by call.duck.collectAsStateWithLifecycle()
	val ptt by call.pushToTalk.collectAsStateWithLifecycle()
	val volumes by call.volumes.collectAsStateWithLifecycle()
	AlertDialog(
		close,
		{ TextButton(close) { Text("Done") } },
		title = { Text("Call settings") },
		text = {
			Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
				Toggle("Lower the video when someone talks", duck) { call.setDuck(it) }
				Toggle("Push to talk", ptt) { call.setPushToTalk(it) }
				val others = members.filter { it.call != null && it.cid != m.client.cid }
				if (others.isEmpty()) Dim("The volume of each person appears here once they join the call.")
				others.forEach { p ->
					val v = volumes[p.uid] ?: 1f
					Text("${p.name} · ${(v * 100).toInt()}%", maxLines = 1, overflow = TextOverflow.Ellipsis)
					Slider(v, { call.setVolume(p.uid, it) }, Modifier.semantics { contentDescription = "Volume of ${p.name}" }, valueRange = 0f..2f)
				}
			}
		},
	)
}

@Composable
private fun Tiles(m: AppModel, members: List<Member>, enlarge: (String) -> Unit) {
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
					Modifier.size(if (c.screen) 200.dp else 150.dp, if (c.screen) 120.dp else 100.dp).clip(RoundedCornerShape(12.dp))
						.clickable(track != null, "Show large") { enlarge(p.cid) }.background(MaterialTheme.colorScheme.surfaceContainerHigh)
						.border(2.dp, if (p.cid in speaking && c.mic) Good else Color.Transparent, RoundedCornerShape(12.dp)),
					Alignment.Center,
				) {
					if (track != null) key(track) { VideoView(call, track, own && c.cam, c.screen) }
					else Text(p.name.take(1).uppercase(), style = MaterialTheme.typography.headlineMedium)
					if (track != null) Box(Modifier.align(Alignment.TopEnd).padding(5.dp).background(Color(0xAA000000), RoundedCornerShape(6.dp)).padding(4.dp)) {
						GlyphIcon(Glyph.Full, 16, Color.White)
					}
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

/** Everyone in the call, very small, over the full screen. */
@Composable
private fun MiniTiles(m: AppModel, members: List<Member>, modifier: Modifier) {
	val call = m.call
	val phase by call.phase.collectAsStateWithLifecycle()
	if (phase != CallEngine.Phase.Yes) return
	val mine by call.mine.collectAsStateWithLifecycle()
	val local by call.localVideo.collectAsStateWithLifecycle()
	val remote by call.remoteVideo.collectAsStateWithLifecycle()
	val speaking by call.speaking.collectAsStateWithLifecycle()
	Row(modifier, Arrangement.spacedBy(6.dp)) {
		members.filter { it.call != null }.take(5).forEach { p ->
			key(p.cid) {
				val own = p.cid == m.client.cid
				val c = if (own) mine else p.call!!
				val track = (if (own) local else remote[p.cid])?.takeIf { c.cam || c.screen }
				Box(
					Modifier.size(84.dp, 54.dp).clip(RoundedCornerShape(8.dp)).background(Color(0xAA1A1E27))
						.border(1.5.dp, if (p.cid in speaking && c.mic) Good else Color.Transparent, RoundedCornerShape(8.dp)),
					Alignment.Center,
				) {
					if (track != null) key(track) { VideoView(call, track, own && c.cam, c.screen) }
					else Text(p.name.take(1).uppercase(), color = Color.White, style = MaterialTheme.typography.titleMedium)
					Text(
						if (own) "You" else p.name,
						Modifier.align(Alignment.BottomStart).padding(3.dp).background(Color(0xAA000000), RoundedCornerShape(4.dp)).padding(horizontal = 4.dp),
						color = Color.White, fontSize = 9.sp, lineHeight = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
					)
				}
			}
		}
	}
}

/** The messages of the last seconds. */
@Composable
private fun freshLines(m: AppModel): List<ChatLine> {
	val lines by m.client.chat.collectAsStateWithLifecycle()
	var now by remember { mutableDoubleStateOf(m.client.serverNow()) }
	LaunchedEffect(lines) {
		while (true) {
			now = m.client.serverNow()
			delay(1000)
		}
	}
	return if (m.my.chatOver) lines.filter { it.uid != null && now - it.at < 8000 }.takeLast(4) else emptyList()
}

private fun chatText(c: ChatLine) = androidx.compose.ui.text.buildAnnotatedString {
	pushStyle(androidx.compose.ui.text.SpanStyle(Cyan, fontWeight = FontWeight.Bold))
	append(c.name.orEmpty())
	pop()
	append("  ${c.text}")
}

/** YouTube and Vimeo play in their own player. */
private val QueueItem?.embedded get() = this?.kind == "youtube" || this?.kind == "vimeo"

/** New messages float over the picture for a moment. */
@Composable
private fun FreshChat(m: AppModel, modifier: Modifier) {
	Column(modifier, Arrangement.spacedBy(4.dp)) {
		freshLines(m).forEach { c ->
			key(c.id) {
				Text(
					chatText(c),
					Modifier.background(Color(0xAA000000), RoundedCornerShape(12.dp)).padding(horizontal = 10.dp, vertical = 4.dp),
					color = Color.White, maxLines = 3, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium,
				)
			}
		}
	}
}

/** The whole chat, see-through, at the side of the video. */
@Composable
private fun OverChat(m: AppModel, modifier: Modifier) = androidx.compose.material3.Surface(
	modifier.fillMaxHeight(), RoundedCornerShape(14.dp), MaterialTheme.colorScheme.surface.copy(alpha = .8f), MaterialTheme.colorScheme.onSurface,
) { ChatTab(m) }

/** One person's camera or shared screen over the whole display. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BigPicture(m: AppModel, id: String, members: List<Member>, onWide: (Boolean) -> Unit, close: () -> Unit) {
	val call = m.call
	val mine by call.mine.collectAsStateWithLifecycle()
	val local by call.localVideo.collectAsStateWithLifecycle()
	val remote by call.remoteVideo.collectAsStateWithLifecycle()
	val own = id == m.client.cid
	val p = members.find { it.cid == id }
	val c = if (own) mine else p?.call
	val track = (if (own) local else remote[id])?.takeIf { c != null && (c.cam || c.screen) }
	// The picture ended, or the person left.
	if (track == null || c == null || p == null) {
		LaunchedEffect(Unit) { close() }
		return
	}
	BackHandler { close() }
	Box(Modifier.fillMaxSize().background(Color.Black).pointerInput(Unit) { detectTapGestures { } }) {
		key(track) { VideoView(call, track, own && c.cam, true, onWide) }
		var chatting by remember { mutableStateOf(false) }
		val keys = WindowInsets.isImeVisible
		Box(Modifier.fillMaxSize().safeDrawingPadding().imePadding().padding(8.dp)) {
			if (chatting) OverChat(m, Modifier.align(Alignment.BottomEnd).fillMaxWidth(if (keys) 1f else .4f).padding(top = if (keys) 0.dp else 60.dp))
			else FreshChat(m, Modifier.align(Alignment.BottomStart).fillMaxWidth(.6f))
		}
		// While typing the chat needs all the space above the keyboard.
		if (!keys) Row(Modifier.align(Alignment.TopEnd).safeDrawingPadding().padding(8.dp).background(Color(0xAA000000), RoundedCornerShape(22.dp)), verticalAlignment = Alignment.CenterVertically) {
			androidx.compose.runtime.CompositionLocalProvider(androidx.compose.material3.LocalContentColor provides Color.White) {
				Text(if (own) "You" else p.name, Modifier.padding(start = 14.dp), color = Color.White, maxLines = 1)
				GlyphButton(Glyph.Chat, "Chat", on = chatting) { chatting = !chatting }
				GlyphButton(Glyph.Close, "Close the large picture", onClick = close)
			}
		}
	}
}

@Composable
private fun VideoView(call: CallEngine, track: VideoTrack, mirror: Boolean, fit: Boolean, onWide: (Boolean) -> Unit = {}) = Box(Modifier.fillMaxSize(), Alignment.Center) {
	// The renderer fills whatever space it gets and cuts off the rest, so to show all of a picture the space needs its shape.
	var shape by remember { mutableFloatStateOf(0f) }
	AndroidView(
		factory = { c ->
			SurfaceViewRenderer(c).apply {
				init(call.egl.eglBaseContext, object : RendererCommon.RendererEvents {
					override fun onFirstFrameRendered() {}
					override fun onFrameResolutionChanged(w: Int, h: Int, turn: Int) {
						if (w <= 0 || h <= 0) return
						val now = if (turn % 180 == 0) w.toFloat() / h else h.toFloat() / w
						post {
							shape = now
							onWide(now > 1)
						}
					}
				})
				setEnableHardwareScaler(true)
				setZOrderMediaOverlay(true)
				// The sharing may have ended just now.
				runCatching { track.addSink(this) }
			}
		},
		modifier = if (fit && shape > 0) Modifier.aspectRatio(shape) else Modifier.fillMaxSize(),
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
}

// ---- tabs ----

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Tabs(m: AppModel, r: RoomState, members: List<Member>, tab: Int, pick: (Int) -> Unit, modifier: Modifier) {
	val chat by m.client.chat.collectAsStateWithLifecycle()
	val lines = chat.lastOrNull { it.uid != null && it.uid != m.client.uid }?.id
	var read by remember { mutableStateOf(lines) }
	if (tab == 1) LaunchedEffect(lines) { read = lines }
	Column(modifier) {
		PrimaryTabRow(tab, containerColor = MaterialTheme.colorScheme.background) {
			listOf(if (r.queue.isEmpty()) "Queue" else "Queue ${r.queue.size}", "Chat", "People ${members.size}", "Settings").forEachIndexed { i, t ->
				Tab(tab == i, { pick(i) }, unselectedContentColor = MaterialTheme.colorScheme.onSurfaceVariant, text = {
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
	val upload = rememberUploader(m)
	/** Whose buttons are shown, which one gets subtitles, and which one a start time. */
	var more by remember { mutableStateOf<String?>(null) }
	var subsFor by remember { mutableStateOf<String?>(null) }
	var timing by remember { mutableStateOf<QueueItem?>(null) }
	val pickSubs = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
		if (uri != null) m.run {
			val t = withContext(Dispatchers.IO) { context.contentResolver.openInputStream(uri)?.use { it.readNBytesCompat(900_001) } }
			if (t == null || t.size > 900_000) return@run m.say("That subtitle file is too large.")
			val url = m.api.subtitles(t.decodeToString())
			val id = subsFor
			if (id == null) client.send("subs") { put("url", url) } else client.send("edit") { put("id", id); put("subs", url) }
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
	timing?.let { x ->
		Ask("Start at", "For example 1:30, empty for the beginning", x.start?.takeIf { it > 0 }?.let(::clock).orEmpty(), { timing = null }) { t ->
			val s = seconds(t)
			if (s == null) m.say("Write a time such as 1:30.") else client.send("edit") { put("id", x.id); put("start", s) }
			s != null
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
					GlyphTextButton(Glyph.Upload, "Upload", Uploads.job?.running != true, onClick = upload)
					if (m.me?.account == true) OutlinedButton({
						m.run {
							val mine = m.api.uploads()
							if (mine.isEmpty()) m.say("You have no uploaded videos yet.")
							else found = mine.map { Media("file", it.url, it.name, it.thumb) }
						}
					}) { Text("My videos") }
					if (r.current != null && !r.current.embedded) {
						if (r.current.subs == null) GlyphTextButton(Glyph.Captions, "Subtitles") { subsFor = null; pickSubs.launch("*/*") }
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
						"dj" -> "DJ: repeats until you pick another one"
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
			val note = "Added by ${x.by}" + (if ((x.start ?: 0.0) > 0) " · starts at ${clock(x.start!!)}" else "") + if (x.subs != null) " · subtitles" else ""
			MediaRow(x, note, Modifier.clickable(client.can("skip"), "Play now") { client.send("playNow") { put("id", x.id) } }) {
				if (r.mode == "vote") TextButton({ client.send("vote") { put("id", x.id) } }) {
					GlyphIcon(Glyph.Up, 18, if (client.uid in x.votes) Cyan else MaterialTheme.colorScheme.onSurfaceVariant)
					Text(" ${x.votes.size}")
				} else if (client.can("order") && i > 0) GlyphButton(Glyph.Top, "Play next") { client.send("move") { put("id", x.id); put("to", 0) } }
				GlyphButton(Glyph.More, "More for ${x.title}", on = more == x.id) { more = if (more == x.id) null else x.id }
			}
			if (more == x.id) Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(6.dp)) {
				fun move(to: Int) = client.send("move") { put("id", x.id); put("to", to) }
				if (client.can("skip")) OutlinedButton({ client.send("playNow") { put("id", x.id) } }) { Text("Play now") }
				if (client.can("remove")) OutlinedButton({ client.send("remove") { put("id", x.id) } }) { Text("Remove") }
				if (client.can("order") && r.mode != "vote") {
					if (i > 0) OutlinedButton({ move(i - 1) }) { Text("Move up") }
					if (i < list.lastIndex) OutlinedButton({ move(i + 1) }) { Text("Move down") }
					if (i < list.lastIndex) OutlinedButton({ move(list.lastIndex) }) { Text("Play last") }
				}
				if (client.can("add")) {
					OutlinedButton({ timing = x }) { Text("Start at…") }
					if (!x.embedded) OutlinedButton({
						if (x.subs != null) client.send("edit") { put("id", x.id); put("subs", "") }
						else {
							subsFor = x.id
							pickSubs.launch("*/*")
						}
					}) { Text(if (x.subs != null) "Remove subtitles" else "Add subtitles") }
				}
				OutlinedButton({
					copyLink(m, context, when (x.kind) { "youtube" -> "https://youtu.be/${x.ref}"; "vimeo" -> "https://vimeo.com/${x.ref}"; else -> x.ref })
				}) { Text("Copy link") }
			}
		}
		if (list.isEmpty() && found == null) item("empty") {
			Dim("The queue is empty. YouTube, Google Drive, Dropbox, Archive.org and direct video links work. You can also share a video to equzex from another app.")
		}
	}
}

/** Asks for one line of text. */
@Composable
private fun Ask(title: String, label: String, first: String, close: () -> Unit, ok: (String) -> Boolean) {
	var text by remember { mutableStateOf(first) }
	AlertDialog(
		close, { Button({ if (ok(text)) close() }) { Text("Save") } },
		dismissButton = { TextButton(close) { Text("Cancel") } },
		title = { Text(title) }, text = { Input(text, label) { text = it } },
	)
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
	var answer by remember { mutableStateOf<ChatLine?>(null) }
	var told by remember { mutableLongStateOf(0) }
	val typing by m.client.typing.collectAsStateWithLifecycle()
	val may = m.client.can("chat")
	val context = LocalContext.current
	val time = remember { android.text.format.DateFormat.getTimeFormat(context) }
	LaunchedEffect(lines.lastOrNull()?.id) { if (lines.isNotEmpty()) list.animateScrollToItem(lines.lastIndex) }
	// The newest message stays in sight when the keyboard takes space away.
	val room by remember { androidx.compose.runtime.derivedStateOf { list.layoutInfo.viewportSize.height } }
	LaunchedEffect(room) { if (lines.isNotEmpty()) list.scrollToItem(lines.lastIndex) }
	ChatSpace {
		LazyColumn(Modifier.fillMaxSize(), list, verticalArrangement = Arrangement.spacedBy(5.dp)) {
			items(lines, { it.id }) { c ->
				if (c.uid == null) Dim(c.text)
				else Row(verticalAlignment = Alignment.CenterVertically) {
					Column(Modifier.weight(1f)) {
						c.reply?.let { QuoteLine(it.name, it.text) }
						val dim = MaterialTheme.colorScheme.onSurfaceVariant
						val link = remember(c.text) { linkIn(c.text) }
						Text(
							androidx.compose.ui.text.buildAnnotatedString {
								pushStyle(androidx.compose.ui.text.SpanStyle(if (c.uid == m.client.uid) Violet else Cyan, fontWeight = FontWeight.Bold))
								append(c.name.orEmpty())
								pop()
								append("  ")
								if (link == null) append(c.text) else {
									append(c.text.substringBefore(link))
									pushLink(androidx.compose.ui.text.LinkAnnotation.Url(link, androidx.compose.ui.text.TextLinkStyles(androidx.compose.ui.text.SpanStyle(Cyan))))
									append(link)
									pop()
									append(c.text.substringAfter(link))
								}
								pushStyle(androidx.compose.ui.text.SpanStyle(dim, 11.sp))
								append("  ${time.format(c.at.toLong())}")
								pop()
							},
						)
						if (link != null && m.client.can("add")) TextButton({ m.run { m.add(m.api.resolve(link)) } }, contentPadding = PaddingValues(0.dp)) {
							Text("Add to queue")
						}
					}
					if (may) IconButton({ answer = c }, Modifier.size(32.dp)) {
						Icon(Glyph.Reply.image, "Reply to ${c.name}", Modifier.size(16.dp), MaterialTheme.colorScheme.onSurfaceVariant)
					}
				}
			}
		}
		Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
			if (typing.isNotEmpty()) Dim(
				if (typing.size > 2) "Several people are typing…"
				else typing.values.joinToString(" and ") + (if (typing.size > 1) " are" else " is") + " typing…",
			)
			if (!may) return@Column Dim("Chat is limited in this room.")
			answer?.let { a ->
				Row(verticalAlignment = Alignment.CenterVertically) {
					Box(Modifier.weight(1f)) { QuoteLine("Reply to ${a.name}", a.text) }
					GlyphButton(Glyph.Close, "Cancel reply") { answer = null }
				}
			}
			Row(verticalAlignment = Alignment.CenterVertically) {
				OutlinedTextField(text, {
					text = it.take(500)
					val now = System.currentTimeMillis()
					if (text.isNotEmpty() && now - told > 2500) {
						told = now
						m.client.send("typing")
					}
				}, Modifier.weight(1f), placeholder = { Text("Message") }, maxLines = 3, shape = RoundedCornerShape(12.dp))
				GlyphButton(Glyph.Send, "Send", text.isNotBlank()) {
					m.client.send("chat") {
						put("text", text)
						answer?.let { put("reply", it.id) }
					}
					text = ""
					answer = null
					told = 0
				}
			}
		}
	}
}

/** The messages above the text field, or next to it where the keyboard leaves only a low strip. Both stay the same views, so the keyboard stays open. */
@Composable
private fun ChatSpace(content: @Composable () -> Unit) = androidx.compose.ui.layout.Layout(content, Modifier.fillMaxSize().padding(12.dp)) { (list, field), c ->
	val gap = 8.dp.roundToPx()
	val w = c.maxWidth
	val h = c.maxHeight
	val side = w >= 480.dp.roundToPx() && h < 160.dp.roundToPx()
	val wide = if (side) (w - gap) / 2 else w
	val f = field.measure(androidx.compose.ui.unit.Constraints(minWidth = wide, maxWidth = wide, maxHeight = h))
	val l = list.measure(androidx.compose.ui.unit.Constraints.fixed(wide, if (side) h else (h - f.height - gap).coerceAtLeast(0)))
	layout(w, h) {
		l.place(0, 0)
		f.place(if (side) wide + gap else 0, h - f.height)
	}
}

@Composable
private fun QuoteLine(name: String, text: String) = Row(Modifier.height(IntrinsicSize.Min), Arrangement.spacedBy(6.dp)) {
	Box(Modifier.fillMaxHeight().width(3.dp).background(Violet, RoundedCornerShape(2.dp)))
	Text("$name  $text", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@Composable
private fun People(m: AppModel, members: List<Member>) {
	val client = m.client
	val mine = client.self?.role ?: 0
	var naming by remember { mutableStateOf(false) }
	if (naming) Ask("Your name", "Shown to people in your rooms", client.self?.name.orEmpty(), { naming = false }) { n ->
		m.run { m.me = m.api.rename(n) }
		true
	}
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
				if (p.cid == client.cid) GlyphButton(Glyph.Edit, "Change your name") { naming = true }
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

private val MODES = listOf("queue" to "In order", "vote" to "Vote for next", "loop" to "Loop the queue", "repeat" to "Repeat one", "dj" to "DJ: repeat until changed")
private val SKIPS = listOf(
	"sponsor" to "Paid sponsors", "selfpromo" to "Self-promotion", "interaction" to "“Like and subscribe”", "intro" to "Intros",
	"outro" to "Outros and credits", "preview" to "Previews and recaps", "music_offtopic" to "Talking in music videos",
)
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
	var own by remember { mutableStateOf(false) }
	Column(Modifier.verticalScroll(rememberScrollState()).padding(12.dp), Arrangement.spacedBy(10.dp)) {
		Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
			FilterChip(!own, { own = false }, { Text("This room") })
			FilterChip(own, { own = true }, { Text("Only for me") })
		}
		if (own) return@Column MySettings(m)
		if (!may) Dim("Only moderators can change these settings.")
		if (may) {
			var title by remember(r.title) { mutableStateOf(r.title) }
			Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
				Input(title, "Room name", Modifier.weight(1f)) { title = it.take(60) }
				if (title != r.title) Button({ set { put("title", title) } }) { Text("Save") }
			}
			val before = r.about.orEmpty()
			var about by remember(before) { mutableStateOf(before) }
			Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
				Input(about, "About this room", Modifier.weight(1f)) { about = it.take(300) }
				if (about.trim() != before) Button({ set { put("about", about) } }) { Text("Save") }
			}
		}
		Row(verticalAlignment = Alignment.CenterVertically) {
			Text("What plays next", Modifier.weight(1f))
			Choice(r.mode, MODES, may) { set { put("mode", it) } }
		}
		Toggle("Skip parts of YouTube videos", r.autoSkip, may) { set { put("autoSkip", it) } }
		if (r.autoSkip) Column(Modifier.padding(start = 16.dp)) {
			val on = r.skipKinds ?: DEFAULT_SKIP
			SKIPS.forEach { (k, label) ->
				Toggle(label, k in on, may) { yes -> set { putJsonArray("skipKinds") { (if (yes) on + k else on - k).forEach { add(it) } } } }
			}
		}
		WhoCanJoin(r.visibility, may) { set { put("visibility", it) } }
		if (r.visibility == "private" && client.can("kick")) AllowedPeople(m)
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
