# Called from native code by name.
-keep class org.webrtc.** { *; }
# Called from the player page by name.
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
