package com.equzex.watch.upload

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.equzex.watch.MainActivity
import com.equzex.watch.R

/** Keeps an upload going, with a visible notification, while the app is in the background or closed. */
class UploadService : Service() {
	private var awake: PowerManager.WakeLock? = null

	override fun onBind(intent: Intent?): IBinder? = null

	override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
		if (intent?.action == CANCEL) Uploads.cancel()
		try {
			val type = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
			ServiceCompat.startForeground(this, RUNNING, progress(this), type)
		} catch (e: RuntimeException) {
			// The upload still goes on for as long as the app is open.
			Log.w("upload", "foreground service refused: ${e.message}")
			stopSelf()
		}
		running = true
		if (Uploads.progress == null) stopSelf()
		else if (awake == null) awake = getSystemService(PowerManager::class.java)
			.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "equzex:upload").apply { acquire(6 * 3_600_000L) }
		return START_NOT_STICKY
	}

	/** Android allows six hours a day in the background. */
	override fun onTimeout(startId: Int, fgsType: Int) = stopSelf()

	override fun onDestroy() {
		running = false
		awake?.takeIf { it.isHeld }?.release()
		awake = null
		super.onDestroy()
	}

	companion object {
		private const val RUNNING = 2
		private const val DONE = 3
		private const val CANCEL = "cancel"
		private var running = false

		private fun manager(c: Context) = c.getSystemService(NotificationManager::class.java)
		private fun allowed(c: Context) = Build.VERSION.SDK_INT < 33 ||
			ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

		private fun base(c: Context): NotificationCompat.Builder {
			manager(c).createNotificationChannel(NotificationChannel("upload", "Uploads", NotificationManager.IMPORTANCE_LOW))
			val open = PendingIntent.getActivity(c, 0, Intent(c, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
			return NotificationCompat.Builder(c, "upload").setSmallIcon(R.drawable.ic_notify).setContentIntent(open)
		}

		private fun progress(c: Context): Notification {
			val cancel = PendingIntent.getService(c, 0, Intent(c, UploadService::class.java).setAction(CANCEL), PendingIntent.FLAG_IMMUTABLE)
			return base(c).setContentTitle(Uploads.label())
				.setContentText("The video is added to your room when it is ready.")
				.setProgress(100, ((Uploads.progress ?: 0f) * 100).toInt(), false)
				.setOngoing(true).setOnlyAlertOnce(true)
				.addAction(0, "Cancel", cancel)
				.build()
		}

		/** Starts the service, or shows the new progress. */
		@SuppressLint("MissingPermission")
		fun update(c: Context) {
			if (running) {
				if (allowed(c)) manager(c).notify(RUNNING, progress(c))
				return
			}
			try {
				ContextCompat.startForegroundService(c, Intent(c, UploadService::class.java))
			} catch (e: IllegalStateException) {
				Log.w("upload", "service not started: ${e.message}")
			}
		}

		/** Ends the service. [text] tells how it went, for people who are not looking at the app. */
		@SuppressLint("MissingPermission")
		fun finish(c: Context, text: String?) {
			// Stopping before startForeground ran would crash the app, so onStartCommand finishes it.
			if (running) c.stopService(Intent(c, UploadService::class.java))
			running = false
			if (text != null && allowed(c)) manager(c).notify(DONE, base(c).setContentTitle("equzex").setContentText(text).setAutoCancel(true).build())
		}
	}
}
