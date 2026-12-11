# The app is a WebView shell: there is no JavaScript bridge beyond the one
# download helper, so little needs to survive obfuscation by name. These rules
# keep the WebView client callbacks that some OEM builds invoke reflectively.
-keepclassmembers class * extends android.webkit.WebViewClient { *; }
-keepclassmembers class * extends android.webkit.WebChromeClient { *; }

# The download bridge is called from JavaScript by name, so it must keep its
# name and its annotated methods.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep line numbers so a Play crash report points at a real line.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
