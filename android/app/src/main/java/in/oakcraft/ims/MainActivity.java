package in.oakcraft.ims;

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * The whole app: one activity holding one WebView onto the site.
 *
 * Four things here are not boilerplate, and each exists because leaving it
 * out produces a bug the user would meet on day one:
 *
 *  1. Links that leave our own site open in the phone's browser. Without
 *     this, tapping a mailto: or an outside link strands the user inside the
 *     app with no address bar and no way back.
 *
 *  2. CSV exports arrive as blob: URLs. Android's DownloadManager cannot
 *     fetch a blob:, so the export button would appear to do nothing at all.
 *     The blob is read inside the page and handed over as base64.
 *
 *  3. The window is edge-to-edge from Android 15 on, so the page is padded
 *     by the system bar insets. Without it the app's own top bar sits under
 *     the status bar and the first row is unreadable.
 *
 *  4. A failed load shows our own message. A bare WebView shows a Chromium
 *     error page instead, which reads as though the app is broken rather
 *     than the network being down.
 */
public class MainActivity extends AppCompatActivity {

    private WebView web;
    private View errorView;
    private TextView errorTitle;
    private TextView errorBody;

    /** Set by onReceivedError so onPageFinished does not hide a real error. */
    private boolean loadFailed = false;

    private ValueCallback<Uri[]> filePathCallback;
    private ActivityResultLauncher<Intent> fileChooser;

    /** Held between asking for storage permission and writing the download. */
    private String pendingBase64;
    private String pendingName;
    private ActivityResultLauncher<String> storagePermission;

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        super.onCreate(savedInstanceState);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        setContentView(R.layout.activity_main);

        web = findViewById(R.id.web);
        errorView = findViewById(R.id.errorView);
        errorTitle = findViewById(R.id.errorTitle);
        errorBody = findViewById(R.id.errorBody);
        Button retry = findViewById(R.id.retry);
        retry.setOnClickListener(v -> load());

        applyInsets();
        registerLaunchers();
        configureWebView();
        handleBackPresses();

        if (savedInstanceState != null) {
            web.restoreState(savedInstanceState);
        } else {
            load();
        }
    }

    /* ---------------- window ---------------- */

    /**
     * Pads the content by the status and navigation bars. From Android 15 the
     * window is edge-to-edge whether or not the app asks for it, so this is
     * what keeps the page out from under the system bars.
     */
    private void applyInsets() {
        View root = findViewById(R.id.root);
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, windowInsets) -> {
            Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars()
                            | WindowInsetsCompat.Type.displayCutout()
                            | WindowInsetsCompat.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
    }

    /* ---------------- web view ---------------- */

    private void configureWebView() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);

        // The signed-in session lives in local storage. Without this the app
        // would ask for a new code on every launch.
        s.setDomStorageEnabled(true);

        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(true);

        // Nothing local is ever loaded, so every file and content door stays
        // shut. Mixed content is refused outright rather than "compatibility".
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSafeBrowsingEnabled(true);

        s.setUserAgentString(s.getUserAgentString() + " InventoryManagement/" + BuildConfig.VERSION_NAME);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return openOutside(request.getUrl());
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!loadFailed) showPage();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                // Only the page itself matters. A failed icon or font must not
                // replace a working screen with an error.
                if (request.isForMainFrame()) {
                    loadFailed = true;
                    showError();
                }
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view,
                                             ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = callback;
                try {
                    fileChooser.launch(params.createIntent());
                    return true;
                } catch (ActivityNotFoundException e) {
                    filePathCallback = null;
                    toast(getString(R.string.no_app_for_link));
                    return false;
                }
            }
        });

        web.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimetype, long contentLength) {
                String name = URLUtil.guessFileName(url, contentDisposition, mimetype);
                if (url.startsWith("blob:")) {
                    readBlob(url, mimetype, name);
                } else {
                    openOutside(Uri.parse(url));
                }
            }
        });

        // The bridge the blob reader calls back into. Only the one annotated
        // method is reachable from JavaScript, and the page it runs in is our
        // own site over HTTPS.
        web.addJavascriptInterface(new DownloadBridge(), "AndroidDownload");
    }

    private void load() {
        loadFailed = false;
        if (!online()) {
            errorTitle.setText(R.string.offline_title);
            errorBody.setText(R.string.offline_body);
            errorView.setVisibility(View.VISIBLE);
            web.setVisibility(View.GONE);
            return;
        }
        showPage();
        web.loadUrl(BuildConfig.APP_URL);
    }

    private void showPage() {
        errorView.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
    }

    private void showError() {
        boolean offline = !online();
        errorTitle.setText(offline ? R.string.offline_title : R.string.error_title);
        errorBody.setText(offline ? R.string.offline_body : R.string.error_body);
        errorView.setVisibility(View.VISIBLE);
        web.setVisibility(View.GONE);
    }

    private boolean online() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return true;
        NetworkCapabilities caps = cm.getNetworkCapabilities(cm.getActiveNetwork());
        return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }

    /**
     * Keeps our own site inside the app and sends everything else to the
     * phone. Returns true when the WebView should not load the address.
     */
    private boolean openOutside(Uri uri) {
        String host = uri.getHost();
        String appHost = Uri.parse(BuildConfig.APP_URL).getHost();
        boolean ours = host != null && appHost != null && host.equalsIgnoreCase(appHost);
        if (ours) return false;

        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (ActivityNotFoundException e) {
            toast(getString(R.string.no_app_for_link));
        }
        return true;
    }

    /* ---------------- back button ---------------- */

    private void handleBackPresses() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (web.canGoBack()) {
                    web.goBack();
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                }
            }
        });
    }

    /* ---------------- downloads ---------------- */

    private void registerLaunchers() {
        fileChooser = registerForActivityResult(
                new ActivityResultContracts.StartActivityForResult(),
                result -> {
                    if (filePathCallback == null) return;
                    filePathCallback.onReceiveValue(
                            WebChromeClient.FileChooserParams.parseResult(
                                    result.getResultCode(), result.getData()));
                    filePathCallback = null;
                });

        storagePermission = registerForActivityResult(
                new ActivityResultContracts.RequestPermission(),
                granted -> {
                    if (granted && pendingBase64 != null) {
                        writeDownload(pendingBase64, pendingName);
                    } else {
                        toast("Storage permission is needed to save the file.");
                    }
                    pendingBase64 = null;
                    pendingName = null;
                });
    }

    /**
     * Reads a blob: URL from inside the page. DownloadManager cannot open a
     * blob:, so the page itself turns it into base64 and hands it back.
     */
    private void readBlob(String blobUrl, String mime, String name) {
        String js =
                "(function(){" +
                "  var x = new XMLHttpRequest();" +
                "  x.open('GET', '" + blobUrl + "', true);" +
                "  x.responseType = 'blob';" +
                "  x.onload = function(){" +
                "    var r = new FileReader();" +
                "    r.onloadend = function(){" +
                "      AndroidDownload.save(r.result, " + jsString(name) + ");" +
                "    };" +
                "    r.readAsDataURL(x.response);" +
                "  };" +
                "  x.onerror = function(){ AndroidDownload.failed(); };" +
                "  x.send();" +
                "})()";
        web.evaluateJavascript(js, null);
    }

    private static String jsString(String s) {
        return "'" + s.replace("\\", "\\\\").replace("'", "\\'") + "'";
    }

    private class DownloadBridge {
        /** @param dataUrl "data:<mime>;base64,<payload>" produced by FileReader. */
        @JavascriptInterface
        public void save(String dataUrl, String name) {
            int comma = dataUrl == null ? -1 : dataUrl.indexOf(',');
            if (comma < 0) {
                runOnUiThread(() -> toast(getString(R.string.error_title)));
                return;
            }
            String payload = dataUrl.substring(comma + 1);
            runOnUiThread(() -> {
                if (needsStoragePermission()) {
                    pendingBase64 = payload;
                    pendingName = name;
                    storagePermission.launch(android.Manifest.permission.WRITE_EXTERNAL_STORAGE);
                } else {
                    writeDownload(payload, name);
                }
            });
        }

        @JavascriptInterface
        public void failed() {
            runOnUiThread(() -> toast(getString(R.string.error_title)));
        }
    }

    private boolean needsStoragePermission() {
        // From Android 10 the Downloads collection is writable without one.
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                && checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                != android.content.pm.PackageManager.PERMISSION_GRANTED;
    }

    /** Writes the decoded file into the phone's Downloads folder. */
    private void writeDownload(String base64, String name) {
        byte[] bytes;
        try {
            bytes = Base64.decode(base64, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            toast(getString(R.string.error_title));
            return;
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, name);
                values.put(MediaStore.Downloads.IS_PENDING, 1);
                Uri item = getContentResolver().insert(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (item == null) throw new java.io.IOException("no download entry");
                try (OutputStream out = getContentResolver().openOutputStream(item)) {
                    if (out == null) throw new java.io.IOException("no stream");
                    out.write(bytes);
                }
                values.clear();
                values.put(MediaStore.Downloads.IS_PENDING, 0);
                getContentResolver().update(item, values, null, null);
            } else {
                File dir = Environment.getExternalStoragePublicDirectory(
                        Environment.DIRECTORY_DOWNLOADS);
                if (!dir.exists() && !dir.mkdirs()) throw new java.io.IOException("no folder");
                try (FileOutputStream out = new FileOutputStream(new File(dir, name))) {
                    out.write(bytes);
                }
            }
            toast(name + " saved to Downloads");
        } catch (Exception e) {
            // Never claim a file was saved when it was not.
            toast("Could not save " + name);
        }
    }

    private void toast(String msg) {
        Toast.makeText(this, msg, Toast.LENGTH_LONG).show();
    }

    /* ---------------- lifecycle ---------------- */

    @Override
    protected void onSaveInstanceState(@NonNull Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
