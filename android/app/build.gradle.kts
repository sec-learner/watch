plugins {
	alias(libs.plugins.android)
	alias(libs.plugins.kotlin)
	alias(libs.plugins.compose)
	alias(libs.plugins.serialization)
}

fun env(name: String): String? = System.getenv(name)?.takeIf { it.isNotBlank() }
val keystore = env("ANDROID_KEYSTORE_FILE")

android {
	namespace = "com.equzex.watch"
	compileSdk = 36

	defaultConfig {
		applicationId = "com.equzex.watch"
		minSdk = 26
		targetSdk = 36
		// Android only installs an update when this number grows.
		versionCode = (env("VERSION_CODE") ?: "1").toInt()
		// Releases take it from their tag. The app compares it with the newest release.
		versionName = env("VERSION_NAME") ?: "1.2.0"
		buildConfigField("String", "SERVER_URL", "\"${env("SERVER_URL") ?: "https://watch.equzex.in"}\"")
		// 32-bit PCs are the only thing left out.
		ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
	}

	signingConfigs {
		if (keystore != null) create("release") {
			storeFile = file(keystore)
			storePassword = env("ANDROID_KEYSTORE_PASSWORD")
			keyAlias = env("ANDROID_KEY_ALIAS") ?: "equzex"
			keyPassword = env("ANDROID_KEY_PASSWORD") ?: env("ANDROID_KEYSTORE_PASSWORD")
		}
	}
	buildTypes {
		release {
			isMinifyEnabled = true
			isShrinkResources = true
			proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
			// Without your own key the app is still installable, but cannot be updated in place later.
			signingConfig = signingConfigs.getByName(if (keystore != null) "release" else "debug")
		}
	}
	compileOptions {
		sourceCompatibility = JavaVersion.VERSION_17
		targetCompatibility = JavaVersion.VERSION_17
	}
	buildFeatures {
		compose = true
		buildConfig = true
	}
	packaging.resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
}

kotlin.compilerOptions.jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)

dependencies {
	implementation(platform(libs.compose.bom))
	implementation(libs.compose.ui)
	implementation(libs.compose.material3)
	implementation(libs.activity.compose)
	implementation(libs.core.ktx)
	implementation(libs.lifecycle.compose)
	implementation(libs.lifecycle.viewmodel)
	implementation(libs.media3.exoplayer)
	implementation(libs.media3.hls)
	implementation(libs.media3.dash)
	implementation(libs.media3.ui)
	implementation(libs.coil.compose)
	implementation(libs.coil.okhttp)
	implementation(libs.okhttp)
	implementation(libs.serialization)
	implementation(libs.coroutines)
	implementation(libs.webrtc)
	testImplementation(libs.junit)
}
