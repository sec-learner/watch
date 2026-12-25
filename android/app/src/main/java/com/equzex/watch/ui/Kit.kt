package com.equzex.watch.ui

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import coil3.compose.AsyncImage
import com.equzex.watch.net.MediaLike
import com.equzex.watch.net.clock

/** The color people pick for buttons and marks. */
var Violet by mutableStateOf(Color(0xFF7C5CFF))
	private set
/** The same colors as in web/src/prefs.ts. */
val ACCENTS = listOf(
	"violet" to Color(0xFF7C5CFF), "blue" to Color(0xFF2F74E6), "green" to Color(0xFF12875A),
	"orange" to Color(0xFFC9540F), "pink" to Color(0xFFCF3580), "red" to Color(0xFFD43A48),
)
val Cyan = Color(0xFF22D3EE)
val Good = Color(0xFF3DDC97)
val Warn = Color(0xFFFFC857)
val THEMES = listOf("dark", "midnight", "light")

private fun dark(bg: Color, panel: Color, raise: Color) = darkColorScheme(
	primary = Violet, onPrimary = Color.White, secondary = Cyan,
	secondaryContainer = lerp(bg, Violet, .33f), onSecondaryContainer = Color.White,
	background = bg, onBackground = Color(0xFFF5F6FA), surface = bg, onSurface = Color(0xFFF5F6FA),
	surfaceVariant = panel, onSurfaceVariant = Color(0xFF9AA3B5), surfaceContainer = panel, surfaceContainerHigh = raise,
	surfaceContainerHighest = raise, surfaceContainerLow = panel, outline = Color(0xFF454E63), outlineVariant = Color(0xFF2B3242),
	error = Color(0xFFFF7A85),
)

@Composable
fun AppTheme(name: String, accent: String, content: @Composable () -> Unit) {
	Violet = ACCENTS.find { it.first == accent }?.second ?: ACCENTS[0].second
	val colors = when (name) {
		"light" -> lightColorScheme(
			primary = if (accent == "violet") Color(0xFF6343F0) else Violet, onPrimary = Color.White, secondary = Color(0xFF0B8BA3), background = Color(0xFFF3F4F9), surface = Color(0xFFF3F4F9),
			surfaceVariant = Color.White, surfaceContainer = Color.White, surfaceContainerLow = Color.White,
			surfaceContainerHigh = Color(0xFFE8EAF4), surfaceContainerHighest = Color(0xFFE8EAF4), secondaryContainer = lerp(Color.White, Violet, .22f),
		)
		"midnight" -> dark(Color.Black, Color(0xFF0B0D12), Color(0xFF171B24))
		else -> dark(Color(0xFF0D0F14), Color(0xFF161A23), Color(0xFF202633))
	}
	// The status bar icons follow the theme picked here, not the one of the phone.
	LocalActivity.current?.window?.let { w ->
		SideEffect {
			WindowCompat.getInsetsController(w, w.decorView).run {
				isAppearanceLightStatusBars = name == "light"
				isAppearanceLightNavigationBars = name == "light"
			}
		}
	}
	MaterialTheme(colors, content = content)
}

/** The same drawings as in web/src/ui.tsx. */
enum class Glyph(path: String) {
	Play("M7 4l13 8-13 8z"),
	Pause("M7 4v16M17 4v16"),
	Next("M5 4l11 8-11 8zM19 4v16"),
	Back("M11 5l-7 7 7 7M4 12h16"),
	Replay("M4 5v5h5M4.5 10a8 8 0 1 1-.4 5"),
	Forward("M20 5v5h-5M19.5 10a8 8 0 1 0 .4 5"),
	Full("M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"),
	Mic("M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3"),
	MicOff("M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3M4 3l16 18"),
	Cam("M3 7h12v10H3zM15 11l6-3v8l-6-3"),
	CamOff("M3 7h12v10H3zM15 11l6-3v8l-6-3M3 3l18 18"),
	Screen("M3 4h18v12H3zM8 20h8M12 16v4M12 13V7M9 10l3-3 3 3"),
	Phone("M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1z"),
	Chat("M4 5h16v11H9l-5 4z"),
	Close("M6 6l12 12M18 6L6 18"),
	Up("M12 19V5M6 11l6-6 6 6"),
	Down("M12 5v14M6 13l6 6 6-6"),
	More("M12 5h.01M12 12h.01M12 19h.01"),
	Edit("M4 20l1-5L16 4l4 4L9 19z"),
	Top("M5 4h14M12 20V8M6 14l6-6 6 6"),
	Shuffle("M3 7h4l10 10h4M3 17h4l3-3M14 10l3-3h4M18 4l3 3-3 3M18 14l3 3-3 3"),
	Link("M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"),
	Upload("M12 16V4M7 9l5-5 5 5M4 16v4h16v-4"),
	Lock("M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3"),
	Save("M6 4h12v16l-6-4-6 4z"),
	Captions("M3 5h18v14H3zM10.5 10.5a2 2 0 1 0 0 3M17 10.5a2 2 0 1 0 0 3"),
	Send("M4 12l16-8-5 16-4-7z"),
	Plus("M12 5v14M5 12h14"),
	Tune("M4 7h9M17 7h3M15 5v4M4 17h3M11 17h9M9 15v4"),
	Reply("M10 6l-6 6 6 6M4 12h10a6 6 0 0 1 6 6"),
	Language("M4 5h16v11H10l-5 4v-4H4zM8 9h8M8 12h5"),
	Person("M12 4a4 4 0 0 1 0 8 4 4 0 0 1 0-8zM4 20a8 8 0 0 1 16 0"),
	;

	val image: ImageVector by lazy {
		ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).addPath(
			addPathNodes(path), stroke = SolidColor(Color.White), strokeLineWidth = 2f,
			strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round,
		).build()
	}
}

@Composable
fun GlyphIcon(g: Glyph, size: Int = 22, tint: Color = LocalContentColor.current) =
	Icon(g.image, null, Modifier.size(size.dp), tint)

@Composable
fun GlyphButton(g: Glyph, label: String, enabled: Boolean = true, on: Boolean = false, onClick: () -> Unit) {
	IconButton(onClick, enabled = enabled, modifier = Modifier.size(44.dp)) {
		Icon(g.image, label, Modifier.size(22.dp), if (!enabled) LocalContentColor.current.copy(alpha = .38f) else if (on) Cyan else LocalContentColor.current)
	}
}

@Composable
fun GlyphTextButton(g: Glyph, text: String, enabled: Boolean = true, on: Boolean = false, onClick: () -> Unit) {
	OutlinedButton(onClick, enabled = enabled, border = BorderStroke(1.dp, if (on) Violet else MaterialTheme.colorScheme.outline)) {
		GlyphIcon(g, 18)
		Text(text, Modifier.padding(start = 6.dp), maxLines = 1)
	}
}

@Composable
fun Dim(text: String, modifier: Modifier = Modifier) =
	Text(text, modifier, MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)

@Composable
fun Heading(text: String) = Text(text, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)

@Composable
fun Panel(content: @Composable ColumnScope.() -> Unit) {
	Card(
		Modifier.fillMaxWidth(),
		shape = RoundedCornerShape(16.dp),
		colors = CardDefaults.cardColors(MaterialTheme.colorScheme.surfaceContainer, MaterialTheme.colorScheme.onSurface),
		border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
	) {
		Column(Modifier.padding(16.dp), Arrangement.spacedBy(12.dp), content = content)
	}
}

@Composable
fun Input(value: String, label: String, modifier: Modifier = Modifier, secret: Boolean = false, onChange: (String) -> Unit) = OutlinedTextField(
	value, onChange, modifier.fillMaxWidth(), label = { Text(label) }, singleLine = true, shape = RoundedCornerShape(12.dp),
	visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
)

/** A button that opens a list of choices. */
@Composable
fun <T> Choice(value: T, options: List<Pair<T, String>>, enabled: Boolean = true, onPick: (T) -> Unit) {
	var open by remember { mutableStateOf(false) }
	Box {
		OutlinedButton({ open = true }, enabled = enabled) { Text(options.find { it.first == value }?.second ?: "") }
		DropdownMenu(open, { open = false }) {
			options.forEach { (v, l) ->
				DropdownMenuItem({ Text(l) }, onClick = {
					open = false
					if (v != value) onPick(v)
				})
			}
		}
	}
}

private val WHO_JOINS = listOf(
	"private" to "Private" to "Only people you let in. Each invite link lets one person in, anyone else has to ask first.",
	"unlisted" to "Anyone with the link" to "Not shown anywhere, but whoever gets the link can come in. Short custom links can be guessed.",
	"public" to "Public" to "Shown on the home page to everyone, with the video that is playing.",
)

@Composable
fun WhoCanJoin(value: String, enabled: Boolean = true, onPick: (String) -> Unit) = Column {
	Row(verticalAlignment = Alignment.CenterVertically) {
		Text("Who can join", Modifier.weight(1f))
		Choice(value, WHO_JOINS.map { it.first }, enabled, onPick)
	}
	Dim(WHO_JOINS.find { it.first.first == value }?.second.orEmpty())
}

@Composable
fun Thumb(url: String?, seconds: Double?, modifier: Modifier = Modifier) {
	Box(modifier.clip(RoundedCornerShape(8.dp)).background(Brush.linearGradient(listOf(Violet.copy(alpha = .4f), Cyan.copy(alpha = .3f))))) {
		if (url != null) AsyncImage(url, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
		if (seconds != null) Text(
			clock(seconds),
			Modifier.align(Alignment.BottomEnd).padding(3.dp).background(Color(0xCC000000), RoundedCornerShape(4.dp)).padding(horizontal = 4.dp),
			Color.White, style = MaterialTheme.typography.labelSmall,
		)
	}
}

@Composable
fun MediaRow(m: MediaLike, note: String?, lead: Modifier = Modifier, actions: @Composable () -> Unit) {
	Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
		Thumb(m.thumb, m.duration, lead.size(96.dp, 54.dp))
		Column(Modifier.weight(1f)) {
			Text(m.title, maxLines = 2, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
			if (note != null) Dim(note)
		}
		Row { actions() }
	}
}
