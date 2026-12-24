package com.equzex.watch.call

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.hardware.display.DisplayManager
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.DisplayMetrics
import android.view.Display
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import com.equzex.watch.net.Api
import com.equzex.watch.net.AppJson
import com.equzex.watch.net.CallEvent
import com.equzex.watch.net.CallState
import com.equzex.watch.net.RoomClient
import kotlin.coroutines.cancellation.CancellationException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.webrtc.AudioTrack
import org.webrtc.Camera2Enumerator
import org.webrtc.CameraVideoCapturer
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.RtpTransceiver
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoCapturer
import org.webrtc.VideoSource
import org.webrtc.VideoTrack

/** How good a picture may be. */
class Quality(val bitrate: Int, val shrink: Double)

/** Everyone sends to everyone, so with more people each picture has to be smaller. The same numbers are in web/src/call.ts. */
fun quality(others: Int, screen: Boolean): Quality {
	val i = others.coerceIn(1, 4) - 1
	return if (screen) Quality(listOf(4_000_000, 2_500_000, 1_500_000, 1_000_000)[i], 1.0)
	else Quality(listOf(2_500_000, 1_500_000, 800_000, 500_000)[i], listOf(1.0, 1.0, 1.5, 2.0)[i])
}

private val VIDEO_KIND = Regex("""(?m)^a=rtpmap:(\d+) (?:VP8|VP9|H264|AV1)/90000""")

/** Pictures start at a good quality, instead of very low and slowly getting better. The same is in web/src/call.ts. */
fun quickStart(sdp: String) = VIDEO_KIND.replace(sdp) { "${it.value}\r\na=fmtp:${it.groupValues[1]} x-google-start-bitrate=1500" }

/** The size of a shared screen: at most Full HD, with even numbers. */
fun screenSize(w: Int, h: Int): Pair<Int, Int> {
	val scale = minOf(1f, 1920f / maxOf(w, h))
	return (w * scale).toInt() / 2 * 2 to (h * scale).toInt() / 2 * 2
}

/** The step of the call volume that is as loud as the media volume. */
fun callVolume(media: Int, mediaMax: Int, callMax: Int) = if (mediaMax <= 0) callMax else (media * callMax + mediaMax - 1) / mediaMax

/** Voices are much quieter than films on most phones. */
private const val BOOST = 1.5

/** The voice and video call. Same rules as web/src/call.ts. Runs on the main thread. */
class CallEngine(private val app: Context, private val api: Api, private val client: RoomClient, private val scope: CoroutineScope) {
	enum class Phase { No, Joining, Yes }

	val phase = MutableStateFlow(Phase.No)
	val mine = MutableStateFlow(CallState())
	val localVideo = MutableStateFlow<VideoTrack?>(null)
	val remoteVideo = MutableStateFlow<Map<String, VideoTrack>>(emptyMap())
	val states = MutableStateFlow<Map<String, PeerConnection.PeerConnectionState>>(emptyMap())
	val speaking = MutableStateFlow<Set<String>>(emptySet())
	/** Someone else is talking, or was a moment ago. Short pauses do not count as silence. */
	val talking = MutableStateFlow(false)
	private var lastVoice = 0L
	private var voiceSince = 0L

	// What each person likes, remembered on this phone.
	private val prefs = app.getSharedPreferences("call", Context.MODE_PRIVATE)
	/** Lower the video while someone talks. */
	val duck = MutableStateFlow(prefs.getBoolean("duck", true))
	/** The microphone is only on while a button is held. */
	val pushToTalk = MutableStateFlow(prefs.getBoolean("ptt", false))
	/** How loud each person is, from 0 to 2, by identity. */
	val volumes = MutableStateFlow(prefs.all.mapNotNull { (k, v) -> if (k.startsWith("v:") && v is Float) k.drop(2) to v else null }.toMap())
	var onProblem: (String) -> Unit = {}

	val egl: EglBase by lazy { EglBase.create() }
	private val factory: PeerConnectionFactory by lazy {
		PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(app).createInitializationOptions())
		PeerConnectionFactory.builder()
			.setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true))
			.setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
			.createPeerConnectionFactory()
	}

	private class Peer(val pc: PeerConnection, val caller: Boolean) {
		val early = mutableListOf<IceCandidate>()
		/** Signals are handled strictly one after another. */
		val inbox = Channel<JsonObject>(Channel.UNLIMITED)
		var audio: AudioTrack? = null
	}

	private val peers = mutableMapOf<String, Peer>()
	private var ice = emptyList<PeerConnection.IceServer>()
	private var audio: AudioTrack? = null
	private var video: VideoTrack? = null
	private var source: VideoSource? = null
	private var capturer: VideoCapturer? = null
	private var helper: SurfaceTextureHelper? = null
	private val manager = app.getSystemService(AudioManager::class.java)

	init {
		client.onCall = ::handle
		scope.launch {
			client.members.collect { list ->
				val inCall = list.filter { it.call != null }.map { it.cid }.toSet()
				(peers.keys - inCall).forEach(::drop)
				peers.keys.forEach(::applyVolume)
			}
		}
		scope.launch {
			while (true) {
				delay(400)
				if (peers.isNotEmpty()) measure()
				val now = SystemClock.elapsedRealtime()
				if (speaking.value.any { volumeOf(it) > 0 }) lastVoice = now
				if (lastVoice == 0L || now - lastVoice >= 1200) voiceSince = 0 else if (voiceSince == 0L) voiceSince = now
				// Sound without any pause is not speech, but for example the film itself in someone's microphone.
				talking.value = voiceSince > 0 && now - voiceSince < 12_000
			}
		}
	}

	private fun granted(p: String) = ContextCompat.checkSelfPermission(app, p) == PackageManager.PERMISSION_GRANTED

	fun join() {
		if (phase.value != Phase.No) return
		phase.value = Phase.Joining
		scope.launch {
			try {
				ice = api.ice().iceServers.map { s ->
					PeerConnection.IceServer.builder(s.urls)
						.setUsername(s.username.orEmpty())
						.setPassword(s.credential.orEmpty())
						.createIceServer()
				}
				if (phase.value != Phase.Joining) return@launch
				// Without a microphone you can still join and listen.
				openMic()
				audio?.setEnabled(!pushToTalk.value)
				mine.value = CallState(mic = audio != null && !pushToTalk.value)
				phase.value = Phase.Yes
				routeAudio(true)
				CallService.update(app, mine.value, granted(Manifest.permission.RECORD_AUDIO))
				announce()
			} catch (e: Exception) {
				hangUp()
				onProblem(e.message ?: "The call could not be started.")
			}
		}
	}

	/** Joins on the server. If it says no, for example because the call is full, gives up again. */
	private fun announce() {
		client.send("callJoin") { put("state", AppJson.encodeToJsonElement(mine.value)) }
		scope.launch {
			delay(5000)
			if (phase.value == Phase.Yes && client.self?.call == null && client.online.value) hangUp()
		}
	}

	fun hangUp() {
		if (phase.value == Phase.Yes) client.send("callLeave")
		val was = phase.value
		phase.value = Phase.No
		peers.keys.toList().forEach(::drop)
		stopVideo()
		audio?.dispose()
		audio = null
		mine.value = CallState()
		if (was == Phase.Yes) routeAudio(false)
		CallService.stop(app)
	}

	private fun openMic() {
		if (audio != null || !granted(Manifest.permission.RECORD_AUDIO)) return
		audio = factory.createAudioTrack("mic", factory.createAudioSource(MediaConstraints()))
	}

	private fun tell(s: CallState) {
		mine.value = s
		client.send("callState") { put("state", AppJson.encodeToJsonElement(s)) }
	}

	private fun publish(s: CallState) {
		tell(s)
		CallService.update(app, s, granted(Manifest.permission.RECORD_AUDIO))
	}

	/** The screen asks for the permission first. */
	fun toggleMic() {
		if (phase.value != Phase.Yes) return
		if (audio == null) {
			openMic()
			val a = audio ?: return onProblem("Allow the microphone in the app settings to speak.")
			peers.values.forEach { transceiver(it, MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO)?.sender?.setTrack(a, false) }
			publish(mine.value.copy(mic = true))
			return
		}
		val on = !mine.value.mic
		audio?.setEnabled(on)
		publish(mine.value.copy(mic = on))
	}

	/** Push to talk: on while the button is held. */
	fun talk(on: Boolean) {
		if (phase.value != Phase.Yes || mine.value.mic == on) return
		if (audio == null) {
			// The permission may have been given a moment ago.
			if (on) toggleMic()
			return
		}
		audio?.setEnabled(on)
		tell(mine.value.copy(mic = on))
	}

	fun setPushToTalk(on: Boolean) {
		pushToTalk.value = on
		prefs.edit { putBoolean("ptt", on) }
		if (on) talk(false)
	}

	fun setDuck(on: Boolean) {
		duck.value = on
		prefs.edit { putBoolean("duck", on) }
	}

	private fun volumeOf(id: String) = client.members.value.find { it.cid == id }?.let { volumes.value[it.uid] } ?: 1f

	private fun applyVolume(id: String) {
		peers[id]?.audio?.setVolume(volumeOf(id) * BOOST)
	}

	fun setVolume(uid: String, v: Float) {
		volumes.update { it + (uid to v) }
		prefs.edit { putFloat("v:$uid", v) }
		peers.keys.forEach(::applyVolume)
	}

	fun toggleCam() {
		if (phase.value != Phase.Yes) return
		if (mine.value.cam) return clearVideo()
		if (!granted(Manifest.permission.CAMERA)) return onProblem("Allow the camera in the app settings to use video.")
		val cams = Camera2Enumerator(app)
		val name = cams.deviceNames.firstOrNull(cams::isFrontFacing) ?: cams.deviceNames.firstOrNull()
			?: return onProblem("No camera was found.")
		startVideo(cams.createCapturer(name, null), screen = false, 1280, 720, 30)
		publish(mine.value.copy(cam = true, screen = false))
	}

	fun flipCamera() {
		(capturer as? CameraVideoCapturer)?.switchCamera(null)
	}

	/** [consent] is the answer to Android's own screen sharing question. */
	fun startScreen(consent: Intent) {
		if (phase.value != Phase.Yes) return
		// Android demands that the service is already running with the right type.
		CallService.update(app, mine.value.copy(cam = false, screen = true), granted(Manifest.permission.RECORD_AUDIO)) {
			if (phase.value != Phase.Yes) return@update
			try {
				val (w, h) = display()
				val cap = ScreenCapturerAndroid(consent, object : MediaProjection.Callback() {
					override fun onStop() {
						scope.launch { if (mine.value.screen) clearVideo() }
					}
				})
				startVideo(cap, screen = true, w, h, 30)
				shared = w to h
				displays.registerDisplayListener(turned, main)
				publish(mine.value.copy(cam = false, screen = true))
			} catch (e: RuntimeException) {
				clearVideo()
				onProblem("Screen sharing could not be started.")
			}
		}
	}

	private val main = Handler(Looper.getMainLooper())
	private val displays = app.getSystemService(DisplayManager::class.java)
	private var shared = 0 to 0

	private fun display(): Pair<Int, Int> {
		val m = DisplayMetrics()
		@Suppress("DEPRECATION")
		displays.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(m)
		return screenSize(m.widthPixels, m.heightPixels)
	}

	/** The shared picture turns with the phone. Otherwise a film would be a thin strip in a tall picture. */
	private val turned = object : DisplayManager.DisplayListener {
		override fun onDisplayAdded(id: Int) {}
		override fun onDisplayRemoved(id: Int) {}
		override fun onDisplayChanged(id: Int) {
			if (id != Display.DEFAULT_DISPLAY || !mine.value.screen) return
			val now = display()
			if (now == shared) return
			shared = now
			capturer?.changeCaptureFormat(now.first, now.second, 30)
		}
	}

	private fun startVideo(cap: VideoCapturer, screen: Boolean, w: Int, h: Int, fps: Int) {
		stopVideo()
		val src = factory.createVideoSource(screen)
		val tex = SurfaceTextureHelper.create("capture", egl.eglBaseContext)
		source = src
		helper = tex
		capturer = cap
		cap.initialize(tex, app, src.capturerObserver)
		cap.startCapture(w, h, fps)
		video = factory.createVideoTrack("video", src).also { localVideo.value = it }
		peers.values.forEach { attachVideo(it, screen) }
	}

	fun clearVideo() {
		stopVideo()
		if (phase.value == Phase.Yes) publish(mine.value.copy(cam = false, screen = false))
	}

	private fun stopVideo() {
		localVideo.value = null
		displays.unregisterDisplayListener(turned)
		peers.values.forEach { transceiver(it, MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO)?.sender?.setTrack(null, false) }
		runCatching { capturer?.stopCapture() }
		capturer?.dispose()
		capturer = null
		helper?.dispose()
		helper = null
		video?.dispose()
		video = null
		source?.dispose()
		source = null
	}

	private fun transceiver(p: Peer, type: MediaStreamTrack.MediaType): RtpTransceiver? =
		p.pc.transceivers.find { it.mediaType == type }

	private fun attachVideo(p: Peer, screen: Boolean = mine.value.screen) {
		val s = transceiver(p, MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO)?.sender ?: return
		s.setTrack(video, false)
		val params = s.parameters
		val q = quality(peers.size, screen)
		params.encodings.firstOrNull()?.apply {
			maxBitrateBps = q.bitrate
			scaleResolutionDownBy = q.shrink
		}
		s.parameters = params
	}

	// ---- connections ----

	private fun handle(e: CallEvent) {
		when (e) {
			CallEvent.Reset -> if (phase.value == Phase.Yes) {
				peers.keys.toList().forEach(::drop)
				announce()
			}
			is CallEvent.Peers -> e.ids.forEach { id ->
				val p = create(id, caller = true) ?: return@forEach
				val both = RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_RECV)
				// Both slots exist from the start, even when they are still empty.
				p.pc.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO, both).sender.setTrack(audio, false)
				p.pc.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO, both).sender.setTrack(video, false)
				scope.launch { guarded { offer(id, p, false) } }
			}
			is CallEvent.Signal -> {
				if (phase.value != Phase.Yes) return
				val isOffer = ((e.data["sdp"] as? JsonObject)?.get("type") as? JsonPrimitive)?.contentOrNull == "offer"
				val p = peers[e.from] ?: (if (isOffer) create(e.from, caller = false) else null) ?: return
				p.inbox.trySend(e.data)
			}
		}
	}

	/** Signals are written by other people, so nothing in them may bring the app down. */
	private suspend fun guarded(f: suspend () -> Unit) {
		try {
			f()
		} catch (e: CancellationException) {
			throw e
		} catch (e: Exception) {
			android.util.Log.w("call", "negotiation failed: ${e.message}")
		}
	}

	private fun create(id: String, caller: Boolean): Peer? {
		drop(id)
		val config = PeerConnection.RTCConfiguration(ice).apply {
			sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
			continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
		}
		lateinit var peer: Peer
		// Callbacks arrive on WebRTC's own thread.
		fun onMain(f: () -> Unit) = scope.launch { if (peers[id] === peer) f() }
		val pc = factory.createPeerConnection(config, object : PeerConnection.Observer {
			override fun onIceCandidate(c: IceCandidate) {
				val data = buildJsonObject {
					putJsonObject("ice") {
						put("candidate", c.sdp)
						put("sdpMid", c.sdpMid)
						put("sdpMLineIndex", c.sdpMLineIndex)
					}
				}
				onMain { client.signal(id, data) }
			}
			override fun onTrack(t: RtpTransceiver) {
				val track = t.receiver.track()
				onMain {
					if (track is VideoTrack) remoteVideo.update { it + (id to track) }
					if (track is AudioTrack) {
						peer.audio = track
						applyVolume(id)
					}
				}
			}
			override fun onConnectionChange(s: PeerConnection.PeerConnectionState) {
				onMain {
					states.update { it + (id to s) }
					// One more person means a smaller share for everyone.
					if (s == PeerConnection.PeerConnectionState.CONNECTED) peers.values.forEach { attachVideo(it) }
					if (s == PeerConnection.PeerConnectionState.FAILED && peer.caller) scope.launch { guarded { offer(id, peer, true) } }
				}
			}
			override fun onSignalingChange(s: PeerConnection.SignalingState?) {}
			override fun onIceConnectionChange(s: PeerConnection.IceConnectionState?) {}
			override fun onIceConnectionReceivingChange(b: Boolean) {}
			override fun onIceGatheringChange(s: PeerConnection.IceGatheringState?) {}
			override fun onIceCandidatesRemoved(c: Array<out IceCandidate>?) {}
			override fun onAddStream(s: MediaStream?) {}
			override fun onRemoveStream(s: MediaStream?) {}
			override fun onDataChannel(d: DataChannel?) {}
			override fun onRenegotiationNeeded() {}
			override fun onAddTrack(r: RtpReceiver?, s: Array<out MediaStream>?) {}
		}) ?: return null
		peer = Peer(pc, caller)
		peers[id] = peer
		scope.launch { for (m in peer.inbox) if (peers[id] === peer) guarded { onSignal(id, peer, m) } }
		return peer
	}

	private suspend fun offer(id: String, p: Peer, restart: Boolean) {
		val c = MediaConstraints()
		if (restart) c.mandatory.add(MediaConstraints.KeyValuePair("IceRestart", "true"))
		val sdp = sdp { p.pc.createOffer(it, c) }!!
		if (peers[id] !== p) return
		sdp { p.pc.setLocalDescription(it, sdp) }
		sendSdp(id, sdp)
	}

	private fun sendSdp(id: String, d: SessionDescription) = client.signal(
		id,
		buildJsonObject {
			putJsonObject("sdp") {
				put("type", d.type.canonicalForm())
				put("sdp", d.description)
			}
		},
	)

	private suspend fun onSignal(id: String, p: Peer, data: JsonObject) {
		(data["ice"] as? JsonObject)?.let { c ->
			val ice = IceCandidate(
				c["sdpMid"]?.jsonPrimitive?.contentOrNull ?: "",
				c["sdpMLineIndex"]?.jsonPrimitive?.intOrNull ?: 0,
				c["candidate"]?.jsonPrimitive?.contentOrNull ?: "",
			)
			if (p.pc.remoteDescription == null) p.early += ice else p.pc.addIceCandidate(ice)
			return
		}
		val s = data["sdp"]?.jsonObject ?: return
		val type = SessionDescription.Type.fromCanonicalForm(s.getValue("type").jsonPrimitive.content)
		sdp { p.pc.setRemoteDescription(it, SessionDescription(type, quickStart(s.getValue("sdp").jsonPrimitive.content))) }
		if (peers[id] !== p) return
		if (type == SessionDescription.Type.OFFER) {
			// Use the slots that the offer brought. Adding our own would leave them unconnected.
			for (t in p.pc.transceivers) {
				t.direction = RtpTransceiver.RtpTransceiverDirection.SEND_RECV
				t.sender.setTrack(if (t.mediaType == MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO) audio else video, false)
			}
			val answer = sdp { p.pc.createAnswer(it, MediaConstraints()) }!!
			if (peers[id] !== p) return
			sdp { p.pc.setLocalDescription(it, answer) }
			sendSdp(id, answer)
		}
		if (peers[id] !== p) return
		p.early.forEach { p.pc.addIceCandidate(it) }
		p.early.clear()
		attachVideo(p)
	}

	private fun drop(id: String) {
		val p = peers.remove(id) ?: return
		p.inbox.close()
		// The picture is taken off the screen before its track goes away.
		remoteVideo.update { it - id }
		states.update { it - id }
		speaking.update { it - id }
		if (phase.value == Phase.Yes) peers.values.forEach { attachVideo(it) }
		scope.launch {
			delay(100)
			p.pc.dispose()
		}
	}

	/** Finds out who is talking. */
	private fun measure() {
		for ((id, p) in peers.toMap()) p.pc.getStats { report ->
			val level = report.statsMap.values
				.filter { it.type == "inbound-rtp" && it.members["kind"] == "audio" }
				.maxOfOrNull { (it.members["audioLevel"] as? Number)?.toDouble() ?: 0.0 } ?: 0.0
			scope.launch { if (peers[id] === p) speaking.update { if (level > 0.02) it + id else it - id } }
		}
	}

	// Android has a volume of its own for calls. People turn up the media volume and wonder why the voices stay quiet.
	private var media = 0
	private val volumeWatch = object : ContentObserver(main) {
		override fun onChange(self: Boolean) {
			val now = manager.getStreamVolume(AudioManager.STREAM_MUSIC)
			if (now > media) raiseCallVolume()
			media = now
		}
	}

	private fun raiseCallVolume() {
		val call = AudioManager.STREAM_VOICE_CALL
		val music = AudioManager.STREAM_MUSIC
		val want = callVolume(manager.getStreamVolume(music), manager.getStreamMaxVolume(music), manager.getStreamMaxVolume(call))
		if (manager.getStreamVolume(call) < want) runCatching { manager.setStreamVolume(call, want, 0) }
	}

	/** Without this the voices move to the quiet earpiece when headphones are taken off. */
	private val deviceWatch = object : AudioDeviceCallback() {
		override fun onAudioDevicesAdded(d: Array<out AudioDeviceInfo>) = pickDevice()
		override fun onAudioDevicesRemoved(d: Array<out AudioDeviceInfo>) = pickDevice()
	}

	private fun routeAudio(on: Boolean) {
		if (!on) {
			manager.unregisterAudioDeviceCallback(deviceWatch)
			app.contentResolver.unregisterContentObserver(volumeWatch)
			if (Build.VERSION.SDK_INT >= 31) manager.clearCommunicationDevice()
			else @Suppress("DEPRECATION") { manager.isSpeakerphoneOn = false }
			manager.mode = AudioManager.MODE_NORMAL
			return
		}
		manager.mode = AudioManager.MODE_IN_COMMUNICATION
		pickDevice()
		manager.registerAudioDeviceCallback(deviceWatch, main)
		media = manager.getStreamVolume(AudioManager.STREAM_MUSIC)
		app.contentResolver.registerContentObserver(Settings.System.CONTENT_URI, true, volumeWatch)
	}

	/** Uses the loudspeaker, unless headphones are connected. */
	private fun pickDevice() {
		if (Build.VERSION.SDK_INT >= 31) {
			val order = listOf(
				AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET,
				AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
			)
			val devices = manager.availableCommunicationDevices
			order.firstNotNullOfOrNull { t -> devices.find { it.type == t } }?.let(manager::setCommunicationDevice)
		} else {
			val headset = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any {
				it.type in listOf(AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET)
			}
			@Suppress("DEPRECATION")
			manager.isSpeakerphoneOn = !headset
		}
		// Each device has its own volume, and changing over takes a moment.
		scope.launch {
			delay(700)
			if (phase.value == Phase.Yes) raiseCallVolume()
		}
	}

	private class SdpException(m: String?) : Exception(m)

	/** Turns WebRTC's callback style into a plain suspend call. */
	private suspend fun sdp(f: (SdpObserver) -> Unit): SessionDescription? = suspendCancellableCoroutine { k ->
		f(object : SdpObserver {
			override fun onCreateSuccess(d: SessionDescription) { if (k.isActive) k.resume(d) }
			override fun onSetSuccess() { if (k.isActive) k.resume(null) }
			override fun onCreateFailure(m: String?) { if (k.isActive) k.resumeWithException(SdpException(m)) }
			override fun onSetFailure(m: String?) { if (k.isActive) k.resumeWithException(SdpException(m)) }
		})
	}
}
