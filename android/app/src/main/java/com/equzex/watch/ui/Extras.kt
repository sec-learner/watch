package com.equzex.watch.ui

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import com.equzex.watch.net.emojiIn
import com.equzex.watch.net.MAX_REACTIONS
import com.equzex.watch.net.EMOJI
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.equzex.watch.AppModel
import com.equzex.watch.Screen
import com.equzex.watch.net.Media
import com.equzex.watch.upload.Uploads
import kotlin.math.roundToInt

fun copyLink(m: AppModel, c: Context, url: String) {
	c.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Link", url))
	m.say("Link copied.")
}

private val VIDEO_TYPES = arrayOf("video/*", "audio/*", "application/octet-stream")

/** Returns what opens the file picker and then uploads. */
@Composable
fun rememberUploader(m: AppModel): () -> Unit {
	val context = LocalContext.current
	// The file picker, because Android's photo picker leaves out AVI, WMV and others.
	val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { it?.let(m::upload) }
	// The progress of an upload in the background is shown as a notification.
	val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { pick.launch(VIDEO_TYPES) }
	return {
		val missing = Build.VERSION.SDK_INT >= 33 &&
			ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
		if (missing) ask.launch(Manifest.permission.POST_NOTIFICATIONS) else pick.launch(VIDEO_TYPES)
	}
}

/** The upload that runs or has just ended. Shown on every screen. */
@Composable
fun UploadBox(m: AppModel) {
	val j = Uploads.job ?: return
	val context = LocalContext.current
	Surface(Modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.surfaceContainerHigh) {
		Column(Modifier.padding(horizontal = 14.dp, vertical = 4.dp)) {
			Row(
				Modifier.fillMaxWidth().clickable(onClickLabel = if (Uploads.small) "Show the upload" else "Make smaller") { Uploads.small = !Uploads.small },
				Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
			) {
				GlyphIcon(Glyph.Upload, 18)
				Text(j.label, fontWeight = FontWeight.SemiBold, maxLines = 1)
				Dim(j.name, Modifier.weight(1f))
				if (j.running) GlyphIcon(if (Uploads.small) Glyph.Down else Glyph.Up, 18)
				else GlyphButton(Glyph.Close, "Close the upload") { Uploads.dismiss() }
			}
			if (Uploads.small && j.running) return@Column
			if (j.running) {
				LinearProgressIndicator({ j.done }, Modifier.fillMaxWidth().padding(top = 6.dp))
				Row(verticalAlignment = Alignment.CenterVertically) {
					Dim(if (j.converting) "The server makes it play everywhere." else "${mb(j.size * j.done.toDouble())} of ${mb(j.size.toDouble())}", Modifier.weight(1f))
					if (!j.converting) TextButton({ Uploads.pause(!j.paused) }) { Text(if (j.paused) "Resume" else "Pause") }
					TextButton({ Uploads.cancel() }) { Text("Cancel") }
				}
			}
			j.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
			j.result?.let { u ->
				val left = u.expires?.takeIf { m.me?.account != true }?.let { ((it - System.currentTimeMillis()) / 3_600_000).roundToInt().coerceAtLeast(1) }
				Dim((if (j.added) "It is in the queue." else "It is ready.") + if (left != null) " Kept for $left hours. Sign in to keep it." else "")
				Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
					OutlinedButton({ copyLink(m, context, u.url) }) { Text("Copy link") }
					if (m.screen is Screen.Room) {
						if (!j.added && m.client.can("add")) Button({
							m.add(listOf(Media("file", u.url, u.name, u.thumb)))
							Uploads.wasAdded()
						}) { Text("Add to this room") }
					} else Button({ m.watch(u) }) { Text("Watch in a new room") }
				}
			}
		}
	}
}

private fun mb(n: Double) = if (n > 1073741824) "%.1f GB".format(java.util.Locale.ROOT, n / 1073741824) else "${kotlin.math.ceil(n / 1048576).toLong()} MB"

/** Choices that only change this phone. */
@Composable
fun MySettings(m: AppModel) = Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
	val my = m.my
	Dim("These only change things for you, on this phone.")
	Heading("Look")
	Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
		THEMES.forEach { t -> FilterChip(m.theme == t, { m.pickTheme(t) }, { Text(t.replaceFirstChar(Char::uppercase)) }) }
	}
	Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
		ACCENTS.forEach { (name, color) ->
			val on = my.accent == name
			Box(
				Modifier.size(44.dp).clip(CircleShape).clickable { my.accent = name }
					.semantics { contentDescription = name.replaceFirstChar(Char::uppercase); selected = on }
					.border(2.dp, if (on) MaterialTheme.colorScheme.onSurface else Color.Transparent, CircleShape)
					.padding(6.dp).background(color, CircleShape),
			)
		}
	}
	Heading("Chat")
	Toggle("Show new messages over the video", my.chatOver) { my.chatOver = it }
	Toggle("Play a sound for new messages", my.sounds) {
		my.sounds = it
		my.ding()
	}
	if (my.sounds) {
		var v by remember { mutableFloatStateOf(my.soundVolume) }
		Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
			Text("Sound volume", Modifier.weight(1f))
			Slider(v, { v = it }, Modifier.weight(1f).semantics { contentDescription = "Sound volume" }, valueRange = .05f..1f, onValueChangeFinished = {
				my.soundVolume = v
				my.ding()
			})
		}
	}
	Heading("Video")
	var b by remember { mutableFloatStateOf(my.boost) }
	Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
		Text("Louder video · ${(b * 100).roundToInt()}%", Modifier.weight(1f))
		Slider(b, { b = it }, Modifier.weight(1f).semantics { contentDescription = "Louder video" }, valueRange = 1f..3f, onValueChangeFinished = { my.boost = b })
	}
	Dim("For films with quiet sound. Works for uploads and streams, not for YouTube or Vimeo.")
	Toggle("YouTube captions, when the video has them", my.captions) { my.captions = it }
}

/** Everyone picks their own reactions. */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun EmojiPicker(m: AppModel, close: () -> Unit) {
	val mine = m.my.reactions
	var typed by remember { mutableStateOf("") }
	fun toggle(e: String) {
		if (e !in mine) {
			if (mine.size < MAX_REACTIONS) m.my.reactions = mine + e
		} else if (mine.size > 1) m.my.reactions = mine - e
	}
	@Composable
	fun Cell(e: String, label: String, on: Boolean) = Box(
		Modifier.size(42.dp).clip(CircleShape).background(if (on) MaterialTheme.colorScheme.primary.copy(alpha = .45f) else Color.Transparent)
			.clickable { toggle(e) }.semantics { contentDescription = label; selected = on },
		Alignment.Center,
	) { Text(e, fontSize = 22.sp) }
	androidx.compose.material3.AlertDialog(
		close, { TextButton(close) { Text("Done") } },
		dismissButton = { TextButton({ m.my.reactions = emptyList() }) { Text("Back to the usual ones") } },
		title = { Text("Your emoji") },
		text = {
			Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(10.dp)) {
				Dim("Up to $MAX_REACTIONS. Tap one to take it away. Only you see this choice, everyone sees what you send.")
				androidx.compose.foundation.layout.FlowRow { mine.forEach { Cell(it, "Remove $it", false) } }
				Row(verticalAlignment = Alignment.CenterVertically) {
					val found = emojiIn(typed) - mine.toSet()
					androidx.compose.material3.OutlinedTextField(typed, { typed = it.take(100) }, Modifier.weight(1f), placeholder = { Text("Or type another emoji") }, singleLine = true)
					TextButton({
						m.my.reactions = (mine + found).take(MAX_REACTIONS)
						typed = ""
					}, enabled = found.isNotEmpty() && mine.size < MAX_REACTIONS) { Text("Add") }
				}
				androidx.compose.foundation.layout.FlowRow { EMOJI.forEach { Cell(it, "Pick $it", it in mine) } }
			}
		},
	)
}
