package com.equzex.watch.play

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.media.audiofx.LoudnessEnhancer
import android.net.Uri
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.annotation.OptIn
import androidx.core.net.toUri
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.SeekParameters
import androidx.media3.ui.PlayerView
import com.equzex.watch.net.QueueItem
import java.util.Locale
import kotlin.math.log10

interface PlayerEvents {
	fun ended()
	fun buffering(on: Boolean)
	fun error(message: String)
	/** The languages in the video, and which one is on. */
	fun sounds(names: List<String>, now: Int)
	/** There is sound, but of a kind this phone does not know. */
	fun silent() = Unit
}

/** What the sync loop needs from any player. Mirrors web/src/players.ts. */
interface SyncPlayer {
	val view: View
	/** Small speed changes hide drift better than jumps. */
	val smooth: Boolean
	val ready: Boolean
	val paused: Boolean
	val time: Double
	/** 0 while unknown, infinite for live streams. */
	val duration: Double
	fun play()
	fun pause()
	fun seek(s: Double)
	fun rate(r: Double)
	fun subtitles(url: String?)
	/** From 0 to 1, on top of the volume of the phone. */
	fun volume(v: Float)
	/** Louder than the original, from 1 to 3. Does nothing for YouTube and Vimeo. */
	fun boost(x: Float) = Unit
	/** Picks a language by its place in the list. */
	fun sound(i: Int) = Unit
	fun release()
}

/** What people see when they choose a language, from its code and its label. No two are the same. */
fun soundNames(sounds: List<Pair<String?, String?>>): List<String> {
	val names = mutableListOf<String>()
	sounds.forEachIndexed { i, (code, label) ->
		val spoken = code?.takeIf { it !in listOf("und", "mul", "zxx", "mis") }?.let { Locale.forLanguageTag(it).getDisplayLanguage(Locale.ENGLISH) }
		val name = spoken?.ifBlank { null } ?: label?.ifBlank { null } ?: "Audio ${i + 1}"
		names += generateSequence(1) { it + 1 }.map { if (it == 1) name else "$name $it" }.first { it !in names }
	}
	return names
}

fun createPlayer(c: Context, item: QueueItem, origin: String, captions: Boolean, ev: PlayerEvents): SyncPlayer = when (item.kind) {
	"youtube" -> WebPlayer(c, youtubePage(item.ref, origin, captions), origin, ev)
	"vimeo" -> WebPlayer(c, vimeoPage(item.ref), origin, ev)
	else -> NativePlayer(c, item, ev)
}

@OptIn(UnstableApi::class)
private class NativePlayer(c: Context, private val item: QueueItem, ev: PlayerEvents) : SyncPlayer {
	private val exo = ExoPlayer.Builder(c).build()
	private var subs = item.subs
	override val view = PlayerView(c).apply {
		useController = false
		setShutterBackgroundColor(Color.BLACK)
		player = exo
	}
	override val smooth = true
	override val ready get() = exo.playbackState == Player.STATE_READY || exo.playbackState == Player.STATE_ENDED
	override val paused get() = !exo.playWhenReady
	override val time get() = exo.currentPosition / 1000.0
	override val duration: Double
		get() = when {
			// While a video is being converted the player only knows the length of the finished part.
			item.kind == "hls" && item.duration != null -> item.duration
			exo.isCurrentMediaItemLive -> Double.POSITIVE_INFINITY
			exo.duration == C.TIME_UNSET -> 0.0
			else -> exo.duration / 1000.0
		}

	init {
		exo.setSeekParameters(SeekParameters.EXACT)
		exo.addListener(object : Player.Listener {
			override fun onPlaybackStateChanged(s: Int) {
				ev.buffering(s == Player.STATE_BUFFERING)
				if (s == Player.STATE_ENDED) ev.ended()
			}
			override fun onTracksChanged(t: Tracks) {
				val all = sounds(t)
				if (all.isEmpty() && t.containsType(C.TRACK_TYPE_AUDIO)) ev.silent()
				ev.sounds(soundNames(all.map { (g, i) -> g.getTrackFormat(i).run { language to label } }), all.indexOfFirst { (g, i) -> g.isTrackSelected(i) })
			}
			override fun onAudioSessionIdChanged(id: Int) {
				// The effect belongs to one session.
				louder?.release()
				louder = null
				boost(factor)
			}
			override fun onPlayerError(e: PlaybackException) = ev.error("This video could not be played. The link may be broken or blocked by its site.")
		})
		load(0)
	}

	/** One entry per language, with its group and its place in there. */
	private fun sounds(t: Tracks) = t.groups.filter { it.type == C.TRACK_TYPE_AUDIO }.flatMap { g -> (0 until g.length).filter { g.isTrackSupported(it) }.map { g to it } }

	override fun sound(i: Int) {
		val (g, n) = sounds(exo.currentTracks).getOrNull(i) ?: return
		exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
			.setOverrideForType(TrackSelectionOverride(g.mediaTrackGroup, n)).build()
	}
	override fun volume(v: Float) {
		exo.volume = v
	}

	private var louder: LoudnessEnhancer? = null
	private var factor = 1f
	override fun boost(x: Float) {
		factor = x
		if (x <= 1f) {
			louder?.release()
			louder = null
			return
		}
		// Not every phone has this effect.
		runCatching {
			val e = louder ?: LoudnessEnhancer(exo.audioSessionId).also { louder = it }
			e.setTargetGain((2000 * log10(x)).toInt())
			e.enabled = true
		}.onFailure { Log.w("player", "not louder: ${it.message}") }
	}

	private fun load(at: Long) {
		val b = MediaItem.Builder().setUri(item.ref)
		when (item.kind) {
			"hls" -> {
				b.setMimeType(MimeTypes.APPLICATION_M3U8)
				// The room sets the speed. The player must not hurry towards the newest part.
				if (item.duration != null) b.setLiveConfiguration(
					MediaItem.LiveConfiguration.Builder().setMinPlaybackSpeed(1f).setMaxPlaybackSpeed(1f).build(),
				)
			}
			"dash" -> b.setMimeType(MimeTypes.APPLICATION_MPD)
		}
		subs?.let {
			b.setSubtitleConfigurations(
				listOf(
					MediaItem.SubtitleConfiguration.Builder(it.toUri())
						.setMimeType(MimeTypes.TEXT_VTT)
						.setSelectionFlags(C.SELECTION_FLAG_DEFAULT)
						.build(),
				),
			)
		}
		exo.setMediaItem(b.build(), at)
		exo.prepare()
	}

	override fun play() = exo.play()
	override fun pause() = exo.pause()
	override fun seek(s: Double) = exo.seekTo((s * 1000).toLong())
	override fun rate(r: Double) {
		exo.playbackParameters = PlaybackParameters(r.toFloat())
	}
	override fun subtitles(url: String?) {
		if (url == subs) return
		subs = url
		load(exo.currentPosition)
	}
	override fun release() {
		louder?.release()
		louder = null
		view.player = null
		exo.release()
	}
}

/** YouTube and Vimeo may only be played with their own web player. */
@SuppressLint("SetJavaScriptEnabled")
private class WebPlayer(c: Context, page: String, origin: String, private val ev: PlayerEvents) : SyncPlayer {
	override val smooth = false
	override var ready = false
		private set
	override var paused = true
		private set
	override var duration = 0.0
		private set
	private var lastTime = 0.0
	private var lastAt = 0L
	private var speed = 1.0
	private var gone = false
	override val time get() = if (paused) lastTime else lastTime + (System.nanoTime() - lastAt) / 1e9 * speed

	/** Called by the page. Any frame can reach it, so it takes nothing but numbers. */
	private val bridge = object {
		private fun main(f: () -> Unit) = view.post { if (!gone) f() }

		@JavascriptInterface
		fun tick(t: Double, d: Double, state: Int) {
			main {
				ready = true
				lastTime = t
				lastAt = System.nanoTime()
				if (d > 0) duration = d
				paused = state != 1 && state != 3
			}
		}

		@JavascriptInterface
		fun state(s: Int) {
			main {
				if (s == 0) ev.ended()
				ev.buffering(s == 3)
			}
		}

		@JavascriptInterface
		fun error(code: Int) {
			main {
				ev.error(
					when (code) {
						100 -> "This video was removed or is private."
						101, 150 -> "The owner does not allow this video outside its own site."
						-1 -> "The player could not be loaded. Check your connection."
						else -> "This video could not be played."
					},
				)
			}
		}
	}

	override val view: WebView = WebView(c)

	init {
		// Without this a WebView sizes itself to its content, and "height: 100%" becomes zero.
		view.layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
		view.setBackgroundColor(Color.BLACK)
		view.settings.apply {
			javaScriptEnabled = true
			domStorageEnabled = true
			mediaPlaybackRequiresUserGesture = false
			allowFileAccess = false
		}
		view.webChromeClient = object : WebChromeClient() {
			/** Copy protection only, as browsers allow by default. Camera and microphone stay refused. */
			override fun onPermissionRequest(r: PermissionRequest) {
				val drm = PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID
				if (drm in r.resources) r.grant(arrayOf(drm)) else r.deny()
			}
			override fun onConsoleMessage(m: ConsoleMessage): Boolean {
				if (m.messageLevel() >= ConsoleMessage.MessageLevel.WARNING) Log.w("player", m.message().take(300))
				return true
			}
		}
		view.webViewClient = object : WebViewClient() {
			override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
				if (!r.isForMainFrame) return false
				// A tapped title or logo opens in its own app, not inside the player.
				if (r.hasGesture() && r.url.scheme == "https")
					runCatching { v.context.startActivity(Intent(Intent.ACTION_VIEW, r.url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
				return true
			}
		}
		view.addJavascriptInterface(bridge, "App")
		view.loadDataWithBaseURL("$origin/", page, "text/html", "utf-8", null)
	}

	private fun js(code: String) = view.evaluateJavascript(code, null)
	override fun play() = js("cmd.play()")
	override fun pause() = js("cmd.pause()")
	override fun seek(s: Double) {
		lastTime = s
		lastAt = System.nanoTime()
		js("cmd.seek($s)")
	}
	override fun rate(r: Double) {
		speed = r
		js("cmd.rate($r)")
	}
	override fun subtitles(url: String?) = Unit
	override fun volume(v: Float) = js("cmd.volume($v)")
	override fun release() {
		gone = true
		view.stopLoading()
		view.destroy()
	}
}

private const val HEAD = """<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="strict-origin-when-cross-origin">
<style>html,body,#p,iframe{margin:0;width:100%;height:100%;background:#000;border:0;overflow:hidden}</style></head><body><div id="p"></div>"""

// The id was checked by the server and again here, because it becomes part of a page.
private fun safeId(id: String) = id.filter { it.isLetterOrDigit() || it in "-_/" }

private fun youtubePage(id: String, origin: String, captions: Boolean) = """$HEAD<script>
var y, cmd = { play(){}, pause(){}, seek(){}, rate(){}, volume(){} };
function onYouTubeIframeAPIReady() {
	y = new YT.Player('p', {
		videoId: '${safeId(id)}', width: '100%', height: '100%',
		playerVars: { controls: 0, disablekb: 1, playsinline: 1, rel: 0, fs: 0,${if (captions) " cc_load_policy: 1," else ""} origin: '${Uri.parse(origin).let { "${it.scheme}://${it.authority}" }}' },
		events: {
			onReady() {
				cmd = { play: () => y.playVideo(), pause: () => y.pauseVideo(), seek: s => y.seekTo(s, true), rate: r => y.setPlaybackRate(r), volume: v => y.setVolume(v * 100) };
				setInterval(() => App.tick(y.getCurrentTime() || 0, y.getDuration() || 0, y.getPlayerState()), 250);
			},
			onStateChange: e => App.state(e.data),
			onError: e => App.error(e.data)
		}
	});
}
</script><script src="https://www.youtube.com/iframe_api" onerror="App.error(-1)"></script></body></html>"""

private fun vimeoPage(ref: String): String {
	val (id, hash) = safeId(ref).split("/").let { it[0] to it.getOrNull(1) }
	return """$HEAD<script src="https://player.vimeo.com/api/player.js" onerror="App.error(-1)"></script><script>
var cmd = { play(){}, pause(){}, seek(){}, rate(){}, volume(){} }, no = () => {};
var v = new Vimeo.Player('p', { url: 'https://vimeo.com/$id${if (hash != null) "/$hash" else ""}', controls: false }), t = 0, d = 0, s = 2;
v.on('timeupdate', e => { t = e.seconds; });
v.on('seeked', e => { t = e.seconds; });
v.on('play', () => { s = 1; App.state(1); });
v.on('pause', () => { s = 2; App.state(2); });
v.on('ended', () => { s = 2; App.state(0); });
v.on('bufferstart', () => App.state(3));
v.on('bufferend', () => App.state(s));
// With a method it is only a refused command, such as a speed the owner does not allow.
v.on('error', e => { console.warn('vimeo', e.method, e.name, e.message); if (!e.method) App.error(0); });
v.ready().then(() => v.getDuration()).then(x => {
	d = x;
	cmd = { play: () => v.play().catch(no), pause: () => v.pause().catch(no), seek: x => { t = x; v.setCurrentTime(x).catch(no); }, rate: r => v.setPlaybackRate(r).catch(no), volume: x => v.setVolume(x).catch(no) };
	setInterval(() => App.tick(t, d, s), 250);
}).catch(e => { console.warn('vimeo', e.name, e.message); App.error(0); });
</script></body></html>"""
}
