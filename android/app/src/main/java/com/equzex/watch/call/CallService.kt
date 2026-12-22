package com.equzex.watch.call

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.equzex.watch.MainActivity
import com.equzex.watch.R
import com.equzex.watch.net.CallState

/** Keeps the call alive, with a visible notification, while another app is in front. */
class CallService : Service() {
	override fun onBind(intent: Intent?): IBinder? = null

	override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
		try {
			ServiceCompat.startForeground(this, 1, notification(), types)
		} catch (e: RuntimeException) {
			// For example the camera type while the app is in the background.
			android.util.Log.w("call", "foreground service refused: ${e.message}")
			runCatching { ServiceCompat.startForeground(this, 1, notification(), playback()) }.onFailure { stopSelf() }
		}
		running = true
		if (stopping) stopSelf()
		ready?.invoke()
		ready = null
		return START_NOT_STICKY
	}

	override fun onDestroy() {
		running = false
		super.onDestroy()
	}

	private fun notification(): Notification {
		getSystemService(NotificationManager::class.java)
			.createNotificationChannel(NotificationChannel("call", "Calls", NotificationManager.IMPORTANCE_LOW))
		val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
		return NotificationCompat.Builder(this, "call")
			.setSmallIcon(R.drawable.ic_notify)
			.setContentTitle("You are in a call")
			.setContentText("Tap to return to the room")
			.setOngoing(true)
			.setContentIntent(open)
			.build()
	}

	companion object {
		private var types = 0
		private var running = false
		private var stopping = false
		private var ready: (() -> Unit)? = null

		private fun playback() = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0

		fun update(c: Context, s: CallState, micAllowed: Boolean, then: (() -> Unit)? = null) {
			types = playback()
			if (Build.VERSION.SDK_INT >= 30) {
				if (micAllowed) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
				if (s.cam) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
			}
			if (Build.VERSION.SDK_INT >= 29 && s.screen) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
			ready = then ?: ready
			stopping = false
			try {
				ContextCompat.startForegroundService(c, Intent(c, CallService::class.java))
			} catch (e: IllegalStateException) {
				android.util.Log.w("call", "service not started: ${e.message}")
			}
		}

		fun stop(c: Context) {
			ready = null
			// Stopping before startForeground ran would crash the app, so onStartCommand finishes it.
			stopping = true
			if (running) c.stopService(Intent(c, CallService::class.java))
		}
	}
}
