package com.equzex.watch.net

import android.content.ContentResolver
import android.content.SharedPreferences
import android.content.Intent
import android.os.ParcelFileDescriptor
import java.io.Closeable
import java.io.InputStream
import android.net.Uri
import android.provider.OpenableColumns
import androidx.core.content.edit
import com.equzex.watch.BuildConfig
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.cancellation.CancellationException
import kotlin.math.min
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.floatOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody

class ApiError(val status: Int, message: String) : Exception(message)

class Api(private val prefs: SharedPreferences) {
	val http: OkHttpClient = OkHttpClient.Builder()
		.pingInterval(25, TimeUnit.SECONDS)
		.readTimeout(60, TimeUnit.SECONDS)
		.writeTimeout(120, TimeUnit.SECONDS)
		.build()

	var server: String
		get() = prefs.getString("server", null) ?: BuildConfig.SERVER_URL
		set(v) = prefs.edit {
			// An identity belongs to one server only.
			remove("token")
			if (v == BuildConfig.SERVER_URL) remove("server") else putString("server", v)
		}
	val token: String get() = prefs.getString("token", null) ?: ""

	suspend fun raw(method: String, path: String, body: RequestBody? = null, base: String = server): String =
		withContext(Dispatchers.IO) {
			val req = Request.Builder().url(base + path).method(method, body).header("authorization", "Bearer $token").build()
			val (code, text) = try {
				val c = http.newCall(req)
				suspendCancellableCoroutine<Pair<Int, String>> { k ->
					// Pausing or cancelling an upload must not wait for the end of a large chunk.
					k.invokeOnCancellation { c.cancel() }
					k.resumeWith(runCatching { c.execute().use { it.code to it.body.string() } })
				}
			} catch (_: IOException) {
				throw ApiError(0, "Could not reach the server. Check your connection.")
			}
			if (code !in 200..299) {
				val msg = runCatching { AppJson.parseToJsonElement(text).jsonObject["error"]?.jsonPrimitive?.contentOrNull }.getOrNull()
				throw ApiError(code, msg ?: "This server does not answer like equzex watch (error $code).")
			}
			text
		}

	private suspend inline fun <reified T> call(method: String, path: String, body: JsonObject? = null, base: String = server): T {
		val b = body?.toString()?.toRequestBody(JSON) ?: if (method == "POST") "{}".toRequestBody(JSON) else null
		val text = raw(method, path, b, base)
		return try {
			AppJson.decodeFromString<T>(text)
		} catch (_: IllegalArgumentException) {
			throw ApiError(500, "This address does not answer like an equzex watch server.")
		}
	}
	private fun obj(f: JsonObjectBuilder.() -> Unit) = buildJsonObject(f)
	private fun q(path: String, name: String, value: String) =
		(server + path).toHttpUrl().newBuilder().addQueryParameter(name, value).build().let { "${it.encodedPath}?${it.encodedQuery}" }

	/** Makes sure we have a working identity. Visitors get a guest one automatically. */
	suspend fun ensureSession(): Me {
		if (token.isNotEmpty()) try {
			return me()
		} catch (e: ApiError) {
			if (e.status != 401) throw e
		}
		return signIn("/api/session", obj {})
	}
	private suspend fun signIn(path: String, body: JsonObject): Me {
		val t = call<JsonObject>("POST", path, body)["token"]?.jsonPrimitive?.contentOrNull
			?: throw ApiError(500, "This address does not answer like an equzex watch server.")
		prefs.edit { putString("token", t) }
		return me()
	}
	suspend fun me(): Me = call("GET", "/api/me")
	suspend fun login(login: String, password: String) = signIn("/api/auth/login", obj { put("login", login); put("password", password) })
	suspend fun register(name: String, email: String, password: String) =
		signIn("/api/auth/register", obj { put("name", name); put("email", email); put("password", password) })
	suspend fun changePassword(current: String, password: String) =
		signIn("/api/auth/password", obj { put("current", current); put("password", password) })
	suspend fun changeEmail(current: String, email: String): Me =
		call("POST", "/api/auth/email", obj { put("current", current); put("email", email) })
	suspend fun forgot(email: String): JsonObject = call("POST", "/api/auth/forgot", obj { put("email", email) })
	suspend fun logout(): Me {
		runCatching { call<JsonObject>("POST", "/api/auth/logout") }
		prefs.edit { remove("token") }
		return ensureSession()
	}
	suspend fun rename(name: String): Me = call("PATCH", "/api/me", obj { put("name", name) })
	suspend fun info(): ServerInfo = call("GET", "/api/info")
	suspend fun rooms(): List<RoomSummary> = call("GET", "/api/rooms")
	suspend fun myRooms(): List<RoomSummary> = call("GET", "/api/rooms/mine")
	suspend fun savedRooms(): List<RoomSummary> = call("GET", "/api/rooms/saved")
	suspend fun saveRoom(id: String): JsonObject = call("PUT", "/api/rooms/$id/saved", obj {})
	suspend fun unsaveRoom(id: String): JsonObject = call("DELETE", "/api/rooms/$id/saved")
	suspend fun createRoom(f: JsonObjectBuilder.() -> Unit): String =
		call<JsonObject>("POST", "/api/rooms", obj(f))["id"]!!.jsonPrimitive.content
	suspend fun deleteRoom(id: String): JsonObject = call("DELETE", "/api/rooms/$id")
	suspend fun resolve(url: String): List<Media> = call("GET", q("/api/resolve", "url", url))
	suspend fun search(text: String): List<Media> = call("GET", q("/api/search", "q", text))
	suspend fun segments(id: String, kinds: List<String>): List<List<Double>> = call("GET", q("/api/segments/$id", "kinds", kinds.joinToString(",")))
	suspend fun ice(): IceConfig = call("GET", "/api/ice")
	suspend fun uploads(): List<Upload> = call("GET", "/api/uploads")
	suspend fun deleteUpload(id: String): JsonObject = call("DELETE", "/api/uploads/$id")
	suspend fun subtitles(text: String): String =
		AppJson.parseToJsonElement(raw("POST", "/api/uploads/subtitles", text.toRequestBody("text/plain; charset=utf-8".toMediaType())))
			.jsonObject["url"]!!.jsonPrimitive.content

	/** Runs [f] until it is done, or gives null when the upload is paused before. */
	private suspend fun <T> unless(paused: StateFlow<Boolean>, f: suspend () -> T): T? = coroutineScope {
		val work = async { f() }
		val watch = launch {
			paused.first { it }
			work.cancel()
		}
		try {
			work.await()
		} catch (e: CancellationException) {
			ensureActive()
			null
		} finally {
			watch.cancel()
		}
	}

	/** Name and size of a file that was picked. */
	suspend fun describe(cr: ContentResolver, uri: Uri): Pair<String, Long> = withContext(Dispatchers.IO) {
		cr.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
			if (it.moveToFirst()) it.getString(0) to it.getLong(1) else null
		} ?: throw ApiError(0, "That file could not be opened.")
	}

	/** Sends a file in chunks. After a dropped connection or a pause it asks how much arrived and continues. */
	suspend fun upload(
		cr: ContentResolver, uri: Uri, name: String, size: Long, info: ServerInfo, paused: StateFlow<Boolean>, progress: (Float, Boolean) -> Unit,
	): Upload = withContext(Dispatchers.IO) {
		val base = info.uploadBase.ifEmpty { server }
		val id = call<JsonObject>("POST", "/api/uploads", obj { put("name", name); put("size", size) }, base)["id"]!!.jsonPrimitive.content
		// Lets us open the file again later, also after the app was closed. Not every app that offers files allows it.
		val kept = runCatching { cr.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }.isSuccess
		try {
			SourceFile(cr, uri).use { input ->
				val buf = ByteArray(info.chunk)
				var start = 0L
				while (true) {
					val len = input.fill(buf, start)
					if (len == 0) throw ApiError(0, "The file changed while it was being uploaded.")
					var sent = 0
					var failures = 0
					suspend fun ask() = runCatching { call<JsonObject>("GET", "/api/uploads/$id", null, base)["offset"]!!.jsonPrimitive.long }
						.onSuccess { o -> sent = (o - start).toInt().coerceIn(0, len) }
					while (sent < len) {
						try {
							val answer = unless(paused) {
								raw("PUT", "/api/uploads/$id?offset=${start + sent}", buf.toRequestBody(BINARY, sent, len - sent), base)
							}
							if (answer == null) {
								paused.first { !it }
								ask()
								continue
							}
							val r = AppJson.parseToJsonElement(answer).jsonObject
							sent = (r["offset"]!!.jsonPrimitive.long - start).toInt()
							failures = 0
							progress((start + sent).toFloat() / size, false)
							r["upload"]?.let { u -> return@withContext AppJson.decodeFromJsonElement(Upload.serializer(), u) }
							if (r["converting"] != null) {
								input.close()
								return@withContext converted(id, base, progress)
							}
						} catch (e: ApiError) {
							if ((e.status != 0 && e.status != 409 && e.status < 500) || ++failures > 8) throw e
							delay(min(1000L shl failures, 15_000L))
							ask()
						}
					}
					start += len
				}
			}
			@Suppress("UNREACHABLE_CODE") error("unreachable")
		} catch (e: CancellationException) {
			withContext(NonCancellable) { runCatching { raw("DELETE", "/api/uploads/$id", null, base) } }
			throw e
		} finally {
			if (kept) runCatching { cr.releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
		}
	}

	/** The server turns other formats into MP4. This waits until the video can be played. */
	private suspend fun converted(id: String, base: String, progress: (Float, Boolean) -> Unit): Upload {
		var failures = 0
		while (true) {
			try {
				val r = call<JsonObject>("GET", "/api/uploads/$id", null, base)
				failures = 0
				r["upload"]?.let { return AppJson.decodeFromJsonElement(Upload.serializer(), it) }
				progress(r["converting"]?.jsonPrimitive?.floatOrNull ?: 0f, true)
			} catch (e: ApiError) {
				if ((e.status != 0 && e.status < 500) || ++failures > 20) throw e
			}
			delay(2000)
		}
	}

	private companion object {
		val JSON = "application/json".toMediaType()
		val BINARY = "application/octet-stream".toMediaType()
	}
}

/**
 * A file that another part of Android hands out. With the usual way of opening it, Android ends our app
 * as well when that other part stops, for example for an update. This way we only have to open the file again.
 */
private class SourceFile(private val cr: ContentResolver, private val uri: Uri) : Closeable {
	private var input: InputStream? = null
	private var at = 0L

	/** Fills [buf] with what is in the file from [from] on. Less than that only at the end of the file. */
	suspend fun fill(buf: ByteArray, from: Long): Int {
		var len = 0
		var failures = 0
		while (len < buf.size) {
			try {
				val n = open(from + len).read(buf, len, buf.size - len)
				if (n < 0) break
				len += n
				at += n
				failures = 0
			} catch (e: Exception) {
				if (e is CancellationException) throw e
				close()
				if (++failures > 5) throw ApiError(0, "The file could not be read.")
				delay(500L shl failures)
			}
		}
		return len
	}

	private fun open(pos: Long): InputStream {
		input?.takeIf { at == pos }?.let { return it }
		close()
		val fd = cr.acquireUnstableContentProviderClient(uri)?.use { it.openFile(uri, "r") } ?: throw IOException("no file")
		return ParcelFileDescriptor.AutoCloseInputStream(fd).also {
			input = it
			var left = pos
			while (left > 0) {
				val n = it.skip(left)
				if (n <= 0) throw IOException("too short")
				left -= n
			}
			at = pos
		}
	}

	override fun close() {
		runCatching { input?.close() }
		input = null
	}
}
