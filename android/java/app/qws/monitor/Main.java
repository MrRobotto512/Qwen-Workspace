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
  private Core core;
  private final ExecutorService work = Executors.newFixedThreadPool(6);

  @SuppressLint("SetJavaScriptEnabled")
  @Override protected void onCreate(Bundle b) {
    super.onCreate(b);
    try { core = new Core(getFilesDir()); } catch (Exception e) { throw new RuntimeException(e); }
    web = new WebView(this);
    web.setBackgroundColor(0xff121215);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setTextZoom(100);
    web.setWebViewClient(new WebViewClient() {
      @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return true; } // no other page
      @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) { return file(r.getUrl().toString()); }
    });
    web.addJavascriptInterface(new Bridge(), "Native");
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
    private void answer(int id, Job j) {
      work.execute(() -> {
        String r = j.run();
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript("App.done(" + id + "," + Core.quote(r) + ")", null); });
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
  @Override public void onBackPressed() { web.evaluateJavascript("App.back()", (r) -> { if (!"true".equals(r)) moveTaskToBack(true); }); }
  @Override protected void onDestroy() { WebView w = web; web = null; w.destroy(); work.shutdownNow(); super.onDestroy(); }
}
