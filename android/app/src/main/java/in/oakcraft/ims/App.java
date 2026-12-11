package in.oakcraft.ims;

import android.app.Application;
import android.webkit.WebView;

/**
 * Application entry point.
 *
 * Its only job is to turn on WebView remote debugging for debug builds, so a
 * problem seen on a phone can be inspected from a desktop Chrome. Release
 * builds leave it off: with it on, anyone with USB access to an unlocked
 * phone could read the signed-in session out of the page.
 */
public class App extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
    }
}
