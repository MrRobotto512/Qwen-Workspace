package app.qws.monitor;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** The window: shows the pages in assets/ and nothing else, and hands their questions to Core. */
public final class Main extends Activity {
  private static final String HOME = "https://qws.invalid/"; // never asked for on the network: see shouldInterceptRequest
  private WebView web;
  private int gone; // how often in a row the page's process ended
  private long goneAt = -60_000;
  private Core core;
  private final ExecutorService work = Executors.newFixedThreadPool(6);

  @Override protected void onCreate(Bundle b) {
    super.onCreate(b);
    try { core = new Core(getFilesDir()); } catch (Exception e) { throw new RuntimeException(e); }
    show();
  }
  @SuppressLint("SetJavaScriptEnabled")
  private void show() {
    web = new WebView(this);
    web.setBackgroundColor(0xff121215);
    web.setFilterTouchesWhenObscured(true); // no approval through another app's window on top
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setTextZoom(100);
    web.setWebViewClient(new WebViewClient() {
      @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return true; } // no other page
      // Android may end the page's own process, when memory is short for instance: a new page, and it goes on.
      @Override public boolean onRenderProcessGone(WebView v, android.webkit.RenderProcessGoneDetail d) {
        if (v != web) return true;
        web = null;
        ((android.view.ViewGroup) v.getParent()).removeView(v);
        v.destroy();
        long now = android.os.SystemClock.elapsedRealtime();
        gone = now - goneAt < 60_000 ? gone + 1 : 1;
        goneAt = now;
        if (isFinishing() || isDestroyed()) return true;
        if (gone <= 3) { show(); return true; }
        android.widget.TextView t = new android.widget.TextView(Main.this);
        t.setPadding(60, 160, 60, 60);
        t.setTextSize(18);
        t.setText("This phone's \"Android System WebView\" keeps stopping. Update it and Chrome in the Play Store, then open QWS Monitor again.");
        setContentView(t);
        return true;
      }
      @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) { return file(r.getUrl().toString()); }
    });
    Bridge bridge = new Bridge();
    bridge.mine = web;
    web.addJavascriptInterface(bridge, "Native");
    setContentView(web);
    web.loadUrl(HOME + "index.html");
  }
  private WebResourceResponse file(String url) { // everything that is not one of these files gets nothing
    String name = url.startsWith(HOME) ? url.substring(HOME.length()) : "";
    String type = name.equals("index.html") ? "text/html" : name.equals("app.js") ? "text/javascript" : name.equals("style.css") ? "text/css" : "";
    try { if (!type.isEmpty()) return new WebResourceResponse(type, "utf-8", getAssets().open(name)); } catch (java.io.IOException e) { /* below */ }
    return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
  }
  private interface Job { String run(); }
  private final class Bridge {
    private WebView mine; // the page that asks: an answer never goes to a newer one
    private void answer(int id, Job j) {
      work.execute(() -> {
        String r = j.run();
        runOnUiThread(() -> { if (web != null && web == mine) web.evaluateJavascript("App.done(" + id + "," + Core.quote(r) + ")", null); });
      });
    }
    @JavascriptInterface public void find(int id, int port, int ms) { answer(id, () -> core.find(port, ms)); }
    @JavascriptInterface public void hello(int id, String ip, int port) { answer(id, () -> core.hello(ip, port)); }
    @JavascriptInterface public void say(int id, int s, String json) { answer(id, () -> core.say(s, json)); }
    @JavascriptInterface public void load(int id) { answer(id, () -> core.load()); }
    @JavascriptInterface public void save(int id, String json) { answer(id, () -> core.save(json)); }
  }
  private void tell(String js) { if (web != null) web.evaluateJavascript(js, null); }
  @Override protected void onPause() { tell("App.away(true)"); super.onPause(); }
  @Override protected void onResume() { super.onResume(); tell("window.App && App.away(false)"); }
  @Override public void onBackPressed() { if (web == null) return; web.evaluateJavascript("App.back()", (r) -> { if (!"true".equals(r)) moveTaskToBack(true); }); }
  @Override protected void onDestroy() { WebView w = web; web = null; if (w != null) w.destroy(); work.shutdownNow(); super.onDestroy(); }
}
