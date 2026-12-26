package com.equzex.watch.call

import android.content.Context
import android.content.Intent
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.view.Surface
import org.webrtc.CapturerObserver
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoCapturer

/**
 * Films the screen. WebRTC's own class makes a second virtual display when the size changes,
 * which Android 14 and newer punish with an exception. This one keeps its display and resizes it.
 */
class ScreenCapturer(private val consent: Intent, private val ended: () -> Unit) : VideoCapturer {
	private lateinit var helper: SurfaceTextureHelper
	private lateinit var context: Context
	private lateinit var observer: CapturerObserver
	private var projection: MediaProjection? = null
	private var display: VirtualDisplay? = null
	private var surface: Surface? = null
	private var size = 0 to 0

	private val callback = object : MediaProjection.Callback() {
		override fun onStop() = ended()

		// Android 14 and newer: the phone was turned, or a single app is shared and has its own size.
		override fun onCapturedContentResize(width: Int, height: Int) {
			if (width <= 0 || height <= 0) return
			val (w, h) = screenSize(width, height)
			resize(w, h)
		}
	}

	override fun initialize(helper: SurfaceTextureHelper, context: Context, observer: CapturerObserver) {
		this.helper = helper
		this.context = context
		this.observer = observer
	}

	override fun startCapture(width: Int, height: Int, fps: Int) {
		val p = context.getSystemService(MediaProjectionManager::class.java).getMediaProjection(android.app.Activity.RESULT_OK, consent)
			?: throw IllegalStateException("no projection")
		projection = p
		// On the main thread, like everything else here.
		p.registerCallback(callback, android.os.Handler(android.os.Looper.getMainLooper()))
		size = width to height
		helper.setTextureSize(width, height)
		val s = Surface(helper.surfaceTexture).also { surface = it }
		display = p.createVirtualDisplay("equzex", width, height, DPI, DisplayManager.VIRTUAL_DISPLAY_FLAG_PUBLIC or DisplayManager.VIRTUAL_DISPLAY_FLAG_PRESENTATION, s, null, null)
		observer.onCapturerStarted(true)
		helper.startListening(observer::onFrameCaptured)
	}

	private fun resize(w: Int, h: Int) {
		val d = display ?: return
		if (size == w to h) return
		size = w to h
		helper.setTextureSize(w, h)
		d.resize(w, h, DPI)
	}

	/** Before Android 14 nobody tells the capturer that the phone was turned. */
	override fun changeCaptureFormat(width: Int, height: Int, fps: Int) {
		if (Build.VERSION.SDK_INT < 34) resize(width, height)
	}

	override fun stopCapture() {
		if (projection == null) return
		helper.stopListening()
		observer.onCapturerStopped()
		display?.release()
		display = null
		surface?.release()
		surface = null
		projection?.let {
			it.unregisterCallback(callback)
			it.stop()
		}
		projection = null
	}

	override fun dispose() = stopCapture()
	override fun isScreencast() = true

	private companion object {
		const val DPI = 400
	}
}
