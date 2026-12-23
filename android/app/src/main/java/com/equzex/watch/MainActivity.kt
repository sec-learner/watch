package com.equzex.watch

import android.app.PictureInPictureParams
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.util.Rational
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import com.equzex.watch.ui.App
import kotlinx.serialization.json.put

class MainActivity : ComponentActivity() {
	private val model: AppModel by viewModels()

	override fun onCreate(savedInstanceState: Bundle?) {
		super.onCreate(savedInstanceState)
		enableEdgeToEdge()
		if (savedInstanceState == null) open(intent)
		setContent {
			BackHandler(model.screen != Screen.Home) { model.home() }
			App(model)
		}
	}

	override fun onNewIntent(intent: Intent) {
		super.onNewIntent(intent)
		open(intent)
	}

	private fun open(i: Intent) {
		when (i.action) {
			Intent.ACTION_VIEW -> i.data?.let(model::openLink)
			Intent.ACTION_SEND -> i.getStringExtra(Intent.EXTRA_TEXT)?.let(model::openShared)
		}
	}

	override fun onStart() {
		super.onStart()
		model.client.wake()
		model.refresh()
		model.client.send("status") { put("status", "ok") }
	}

	override fun onStop() {
		super.onStop()
		model.client.send("status") { put("status", "away") }
	}

	/** Pressing Home while something plays keeps it visible in a small window. */
	override fun onUserLeaveHint() {
		super.onUserLeaveHint()
		val r = model.client.room.value ?: return
		if (r.current == null || !r.play.playing) return
		runCatching { enterPictureInPictureMode(PictureInPictureParams.Builder().setAspectRatio(Rational(16, 9)).build()) }
	}

	override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
		super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
		model.inPip = isInPictureInPictureMode
	}
}
