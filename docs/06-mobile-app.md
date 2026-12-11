# 06 — The mobile app

## What exists, and what cannot

| Platform | What you get | How it is installed |
|---|---|---|
| Android | A real app, `.apk` | Download it from the GitHub Release and open it on the phone |
| Android, via Google Play | A real app, `.aab` | Not submitted yet. The bundle is built on every CI run so it is ready |
| iPhone / iPad | The web app on the home screen | Safari → Share → **Add to Home Screen** |
| Desktop | The website | Any browser |

**There is no iOS app file, and this is not an oversight.** An APK is an
Android format; iOS has nothing it can install from a link. An iOS build
would be an `.ipa`, which requires a Mac running Xcode and a paid Apple
Developer membership, and Apple will not let it be installed from a download
anyway — it has to come from the App Store or from a provisioned device list.
So on iPhone the honest answer is Add to Home Screen, which gives a
full-screen icon with no browser bars and is what `apple-touch-icon.png`,
the `apple-mobile-web-app-*` tags and `css/safe-area.css` are for.

## What the Android app actually is

A WebView pointed at the published site. That is deliberate: one codebase,
and a fix to the web app reaches the phone with no new release. Four parts
are not boilerplate, and each is there for a reason.

**1. The download bridge.** The CSV export builds a `blob:` URL in the
browser. Android's `DownloadManager` cannot fetch a `blob:`, so without this
the Export button would appear to work and produce nothing. `MainActivity`
intercepts the download, reads the blob back through injected JavaScript,
and writes the file with MediaStore on Android 10 and later, or into the
public Downloads folder with a runtime permission on Android 7 to 9. If the
write fails it says so; it never claims a save that did not happen.

**2. Window insets.** From Android 15 the system draws edge to edge whether
the app asks or not. Without the `WindowInsetsCompat` padding in
`applyInsets()` the top bar would sit underneath the status bar.

**3. Outside links.** Anything not on the site's own host is handed to the
system browser, so `mailto:` and `tel:` links work and an external page does
not end up trapped inside the app with no way back.

**4. The R8 keep rule.** `proguard-rules.pro` keeps
`@android.webkit.JavascriptInterface` methods. Without it R8 renames the
download bridge in a release build and the export breaks in release only —
the worst kind of bug to find.

**There is no pull-to-refresh.** It is the standard gesture to add, and it
would have broken every scrollable table in the app: a downward swipe inside
a table would have been swallowed by the refresh. The app reloads from its
error screen instead.

## Building it

CI does this on every push to `android/`, and on demand from the Actions tab
(**Build Android app** → Run workflow), which also attaches the result to a
GitHub Release.

Locally, with Android Studio or the SDK installed:

```sh
cd android
./gradlew assembleDebug      # build/outputs/apk/debug
./gradlew assembleRelease    # needs the keystore below
./gradlew bundleRelease      # the .aab for Google Play
```

The URL the app opens is `appUrl` in `android/gradle.properties`. Change it
there, not in the Java.

## The signing key

**Create this yourself. It must never be committed, and nobody else should
hold it.** Losing it means never being able to update the app on Play under
the same listing again — a new key means a new listing, and the existing
installs cannot be upgraded.

```sh
keytool -genkeypair -v \
  -keystore keystore.jks \
  -alias inventory \
  -keyalg RSA -keysize 4096 \
  -sigalg SHA384withRSA \
  -validity 10000
```

`-validity 10000` is about 27 years. Play requires a certificate valid past
2033, so anything much shorter will be rejected.

Then turn it into a secret and add the four values under
**Settings → Secrets and variables → Actions**:

```sh
# Linux / macOS
base64 -w0 keystore.jks > keystore.b64
```

```powershell
# Windows
certutil -encode keystore.jks keystore.b64
```

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | the contents of `keystore.b64`, as one line with no spaces |
| `ANDROID_KEYSTORE_PASSWORD` | the keystore password |
| `ANDROID_KEY_ALIAS` | `inventory` |
| `ANDROID_KEY_PASSWORD` | the key password |

Until those exist the workflow still runs, but it builds a debug APK named
`...-DEBUG-testing-only.apk` and says so in the job summary. That file
installs and runs; it cannot go to Play.

## Google Play requirements

| Requirement | State |
|---|---|
| App Bundle (`.aab`), not an APK | Built on every run |
| Recent `targetSdk` | 36. Re-check Play's current minimum before submitting |
| Signed with an upload key | Once the four secrets are set |
| `versionCode` increases every upload | Uses the CI run number |
| Adaptive launcher icon | `mipmap-anydpi-v26`, with a themed monochrome layer |
| Published privacy policy | `frontend/privacy.html` — **the contact address is still a placeholder** |
| Permissions justified | Three, each explained in the policy |
| Data safety form matches the app | Must be filled in by hand in the Play Console |
| 512×512 icon, 1024×500 feature graphic | `play/`, rendered by `tools/make-icons.sh` |
| Screenshots, short and full description | Not written yet |
| Content rating questionnaire | Not done |
| A Play Console account | Not created |

## Still to do before a Play submission

1. Fill in the contact address in `frontend/privacy.html`.
2. Create the keystore and add the four secrets.
3. Check Play's current `targetSdk` minimum and raise it if it has moved.
4. Take screenshots on a real phone.
5. Write the store listing, complete the Data safety form and the content
   rating questionnaire.
6. Decide whether the app should be public on Play at all. It is a private
   business tool, and Play's internal or closed testing tracks may fit it
   better than a public listing.
