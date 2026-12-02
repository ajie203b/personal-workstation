package com.personal.workstation;

import android.app.Dialog;
import android.view.ViewGroup;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.JSObject;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.UUID;

/** Imported scripts run in their own offline WebView, without Capacitor plugins. */
@CapacitorPlugin(name = "HtmlPreview")
public class HtmlPreviewPlugin extends Plugin {
    private static final String DOCUMENT_URL = "https://html-preview.invalid/document";
    private static final String CACHE_PREFIX = "html-preview-";
    private Dialog preview;
    private File stagedFile;
    private String stagedToken;

    @Override
    public void load() {
        File[] files = getContext().getCacheDir().listFiles((dir, name) ->
            name.startsWith(CACHE_PREFIX) && name.endsWith(".html"));
        if (files != null) for (File file : files) file.delete();
    }

    private void discardStaged() {
        if (stagedFile != null) stagedFile.delete();
        stagedFile = null;
        stagedToken = null;
    }

    @PluginMethod
    public synchronized void begin(PluginCall call) {
        discardStaged();
        try {
            stagedFile = File.createTempFile(CACHE_PREFIX, ".html", getContext().getCacheDir());
            stagedToken = UUID.randomUUID().toString();
            JSObject result = new JSObject();
            result.put("token", stagedToken);
            call.resolve(result);
        } catch (IOException error) {
            call.reject("无法创建网页预览缓存", error);
        }
    }

    @PluginMethod
    public synchronized void append(PluginCall call) {
        String chunk = call.getString("chunk");
        if (stagedToken == null || !stagedToken.equals(call.getString("token"))
            || chunk == null || chunk.length() > 96_000) {
            call.reject("网页预览缓存已失效");
            return;
        }
        byte[] bytes = chunk.getBytes(StandardCharsets.UTF_8);
        try (FileOutputStream stream = new FileOutputStream(stagedFile, true)) {
            stream.write(bytes);
        } catch (IOException error) {
            discardStaged();
            call.reject("无法写入网页预览缓存", error);
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public synchronized void discard(PluginCall call) {
        if (stagedToken != null && stagedToken.equals(call.getString("token"))) discardStaged();
        call.resolve();
    }

    @PluginMethod
    public synchronized void openStaged(PluginCall call) {
        if (stagedToken == null || !stagedToken.equals(call.getString("token")) || stagedFile.length() == 0) {
            call.reject("网页预览缓存已失效");
            return;
        }
        File file = stagedFile;
        stagedFile = null;
        stagedToken = null;
        showPreview(call, null, file);
    }

    @PluginMethod
    public void open(PluginCall call) {
        String html = call.getString("html");
        if (html == null) {
            call.reject("缺少 HTML 内容");
            return;
        }
        showPreview(call, html, null);
    }

    private void showPreview(PluginCall call, String html, File file) {
        getActivity().runOnUiThread(() -> {
            if (getActivity().isFinishing() || getActivity().isDestroyed()) {
                if (file != null) file.delete();
                call.reject("网页预览已关闭");
                return;
            }
            if (preview != null) preview.dismiss();
            Dialog dialog = new Dialog(getActivity(), android.R.style.Theme_DeviceDefault_Light_NoActionBar);
            preview = dialog;
            dialog.setTitle(call.getString("title", "HTML"));
            LinearLayout layout = new LinearLayout(getActivity());
            layout.setOrientation(LinearLayout.VERTICAL);
            layout.setFitsSystemWindows(true);
            Button close = new Button(getActivity());
            close.setText("返回文档");
            close.setOnClickListener(v -> dialog.dismiss());
            layout.addView(close);
            WebView web = new WebView(getActivity());
            WebSettings settings = web.getSettings();
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setBlockNetworkLoads(file == null);
            settings.setJavaScriptEnabled(true);
            web.setWebViewClient(new WebViewClient() {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    if (file == null || "data".equals(request.getUrl().getScheme()) || "blob".equals(request.getUrl().getScheme())) {
                        return null;
                    }
                    if (request.isForMainFrame() && "GET".equals(request.getMethod())
                        && DOCUMENT_URL.equals(request.getUrl().toString())) {
                        try {
                            return new WebResourceResponse("text/html", "UTF-8", 200, "OK",
                                Collections.singletonMap("Cache-Control", "no-store"), new FileInputStream(file));
                        } catch (IOException ignored) {
                            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, null);
                        }
                    }
                    return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", null, null);
                }

                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    return !request.isForMainFrame() || !request.getUrl().toString().startsWith(DOCUMENT_URL + "#");
                }

                @Override
                public boolean shouldOverrideUrlLoading(WebView view, String url) {
                    return !url.startsWith(DOCUMENT_URL + "#");
                }
            });
            layout.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
            dialog.setContentView(layout);
            dialog.setOnDismissListener(ignored -> {
                layout.removeView(web);
                web.destroy();
                if (file != null) file.delete();
                if (preview == dialog) preview = null;
            });
            dialog.show();
            if (file == null) web.loadDataWithBaseURL(DOCUMENT_URL, html, "text/html", "UTF-8", DOCUMENT_URL);
            else web.loadUrl(DOCUMENT_URL);
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (this) { discardStaged(); }
        if (preview != null) preview.dismiss();
        super.handleOnDestroy();
    }
}
