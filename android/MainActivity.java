package net.pixeloffice.pocket;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.*;
import android.widget.*;
import java.io.ByteArrayInputStream;

public final class MainActivity extends Activity {
    private String authority, home;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private WebView web;
    private TextView status;
    private Button retry;
    private LinearLayout panel;
    private ValueCallback<Uri[]> picking;
    private boolean active, failed, ready;
    private final Runnable connect = this::load;
    private final Runnable timeout = this::offline;

    private boolean allowed(Uri uri) {
        return "http".equals(uri.getScheme()) && authority.equals(uri.getEncodedAuthority());
    }

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        authority = getString(R.string.office_host) + ":8787";
        home = "http://" + authority + "/";
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(32,36,58));
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((v, w) -> {
                Insets i = w.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left,i.top,i.right,i.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(23,26,41));
        root.addView(web);
        panel = new LinearLayout(this);
        panel.setBackgroundColor(Color.rgb(23,26,41));
        panel.setGravity(Gravity.CENTER);
        panel.setOrientation(LinearLayout.VERTICAL);
        ImageView icon = new ImageView(this);
        icon.setImageResource(R.drawable.icon);
        int size = Math.round(132 * getResources().getDisplayMetrics().density);
        panel.addView(icon, new LinearLayout.LayoutParams(size,size));
        status = new TextView(this);
        status.setTextColor(Color.rgb(240,237,228));
        status.setTextSize(17);
        status.setGravity(Gravity.CENTER);
        status.setPadding(32,20,32,32);
        panel.addView(status);
        retry = new Button(this);
        retry.setText("立即重試");
        retry.setTextColor(Color.rgb(27,27,42));
        retry.setBackgroundResource(R.drawable.button);
        retry.setStateListAnimator(null);
        int pad = Math.round(24 * getResources().getDisplayMetrics().density);
        retry.setPadding(pad,0,pad,0);
        retry.setOnClickListener(v -> load());
        panel.addView(retry, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, 2 * pad));
        root.addView(panel);
        setContentView(root);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams params) {
                if (picking != null) picking.onReceiveValue(null);
                picking = done;
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try { startActivityForResult(pick, 1); }
                catch (ActivityNotFoundException e) { picking = null; return false; }
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                if (allowed(req.getUrl())) return false;
                String scheme = req.getUrl().getScheme();
                if (req.hasGesture() && ("https".equals(scheme) || "http".equals(scheme))) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, req.getUrl())); }
                    catch (ActivityNotFoundException e) { v.evaluateJavascript("window.officeToast && officeToast('沒有可以開啟連結的 App')", null); }
                }
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                if (allowed(req.getUrl()) || "blob".equals(req.getUrl().getScheme())) return null;
                return new WebResourceResponse("text/plain","UTF-8",new ByteArrayInputStream(new byte[0]));
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) offline();
            }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest req, WebResourceResponse res) {
                if (req.isForMainFrame()) offline();
            }
            @Override public void onPageFinished(WebView v, String url) {
                if (!home.equals(url) || failed) return;
                v.evaluateJavascript("!!document.querySelector('#rooms') && !!document.querySelector('form').onsubmit", result -> {
                    if (failed || isDestroyed()) return;
                    if (!"true".equals(result)) { offline(); return; }
                    handler.removeCallbacks(timeout);
                    ready = true;
                    panel.setVisibility(View.GONE);
                });
            }
        });
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        if (request != 1 || picking == null) return;
        Uri[] chosen = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                chosen = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < chosen.length; i++) chosen[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) chosen = new Uri[] { data.getData() };
        }
        picking.onReceiveValue(chosen);
        picking = null;
    }

    private void load() {
        handler.removeCallbacksAndMessages(null);
        ready = failed = false;
        panel.setVisibility(View.VISIBLE);
        retry.setVisibility(View.GONE);
        status.setText("正在連線到口袋辦公室…");
        web.loadUrl(home);
        handler.postDelayed(timeout,15000);
    }

    private void offline() {
        if (failed || ready) return;
        failed = true;
        handler.removeCallbacksAndMessages(null);
        status.setText("暫時連不上辦公室\n\n請確認手機已連接 Tailscale，\n電腦和聊天室也已開啟。\n\n稍後會自動重試。");
        panel.setVisibility(View.VISIBLE);
        retry.setVisibility(View.VISIBLE);
        if (active) handler.postDelayed(connect,8000);
    }

    /** Back closes an open menu on the page first, and leaves the app otherwise. */
    @Override public void onBackPressed() {
        if (!ready) { finish(); return; }
        web.evaluateJavascript("!!(window.officeBack && window.officeBack())", closed -> {
            if (!"true".equals(closed)) finish();
        });
    }

    @Override protected void onResume() {
        super.onResume();
        active = true;
        web.onResume();
        if (!ready) load();
    }
    @Override protected void onPause() {
        active = false;
        handler.removeCallbacksAndMessages(null);
        web.onPause();
        super.onPause();
    }
    @Override protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        web.setWebViewClient(new WebViewClient());
        web.destroy();
        super.onDestroy();
    }
}
