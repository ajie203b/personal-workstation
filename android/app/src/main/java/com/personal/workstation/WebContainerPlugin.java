package com.personal.workstation;

import android.app.AlertDialog;
import android.app.Dialog;
import android.app.DownloadManager;
import android.os.Environment;
import android.webkit.URLUtil;
import android.content.Context;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.PopupMenu;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.widget.TooltipCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * 独立隔离的订阅源 / 轻应用 WebView 容器（不挂载 Capacitor Bridge，禁本地文件访问）。
 */
@CapacitorPlugin(name = "WebContainer")
public class WebContainerPlugin extends Plugin {
    private static final int MAX_FETCH_BYTES = 5 * 1024 * 1024;
    private static final int MAX_REDIRECTS = 5;
    private static final int MAX_SCRIPT_CHARS = 128_000;
    private static final String DEFAULT_UA =
        "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

    private static final Set<String> BLOCKED_EXTS = new HashSet<>(Arrays.asList(
        ".apk", ".exe", ".msi", ".bat", ".cmd", ".com", ".scr", ".dll",
        ".sh", ".vbs", ".js", ".jar", ".ps1", ".pif", ".reg", ".lnk"
    ));

    private static final ExecutorService NET_EXECUTOR = Executors.newCachedThreadPool();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final OkHttpClient HTTP = new OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .callTimeout(20, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build();

    private Dialog dialog;
    private WebView web;
    private TextView titleView;
    private String currentUrl;

    private static boolean isPublicIp(InetAddress addr, boolean allowTunFakeIp) {
        if (addr.isAnyLocalAddress()
            || addr.isLoopbackAddress()
            || addr.isLinkLocalAddress()
            || addr.isSiteLocalAddress()
            || addr.isMulticastAddress()) {
            return false;
        }
        if (addr instanceof Inet4Address) {
            byte[] b = addr.getAddress();
            int b0 = b[0] & 0xFF;
            int b1 = b[1] & 0xFF;
            if (allowTunFakeIp && b0 == 198 && (b1 == 18 || b1 == 19)) return true;
            if (b0 == 0 || b0 == 10 || b0 == 127 || b0 >= 224) return false;
            if (b0 == 100 && b1 >= 64 && b1 <= 127) return false;
            if (b0 == 169 && b1 == 254) return false;
            if (b0 == 172 && b1 >= 16 && b1 <= 31) return false;
            if (b0 == 192 && b1 == 168) return false;
            if (b0 == 198 && (b1 == 18 || b1 == 19)) return false;
            return true;
        }
        if (addr instanceof Inet6Address) {
            byte[] b = addr.getAddress();
            int first = b[0] & 0xFF;
            return first >= 0x20 && first <= 0x3F;
        }
        return false;
    }

    private static boolean isSafeHttpUrl(String raw) {
        if (TextUtils.isEmpty(raw)) return false;
        try {
            URI uri = URI.create(raw.trim());
            String scheme = uri.getScheme();
            if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) return false;
            if (!TextUtils.isEmpty(uri.getUserInfo())) return false;
            String host = uri.getHost();
            if (TextUtils.isEmpty(host)) return false;
            String lower = host.toLowerCase(Locale.ROOT);
            if ("localhost".equals(lower)
                || lower.endsWith(".localhost")
                || lower.endsWith(".local")
                || lower.endsWith(".internal")) {
                return false;
            }
            return lower.contains(".") || lower.contains(":");
        } catch (IllegalArgumentException ignored) {
            return false;
        }
    }

    private static boolean hasSystemProxy() {
        return !TextUtils.isEmpty(System.getProperty("http.proxyHost"))
            || !TextUtils.isEmpty(System.getProperty("https.proxyHost"));
    }

    private static void verifyDnsPublic(String rawUrl) throws IOException {
        if (!isSafeHttpUrl(rawUrl)) {
            throw new IOException("仅允许访问公网 HTTP/HTTPS 地址");
        }
        if (hasSystemProxy()) return;
        URI uri = URI.create(rawUrl.trim());
        InetAddress[] addrs = InetAddress.getAllByName(uri.getHost());
        if (addrs == null || addrs.length == 0) {
            throw new IOException("无法解析目标域名");
        }
        boolean literalIp = uri.getHost().matches("^[0-9.]+$") || uri.getHost().contains(":");
        for (InetAddress addr : addrs) {
            if (!isPublicIp(addr, !literalIp)) {
                throw new IOException("已拦截对本机或内网地址的访问");
            }
        }
    }

    private static String extractLegadoSrc(Uri uri) {
        if (uri == null) return null;
        String scheme = uri.getScheme();
        if (!"legado".equalsIgnoreCase(scheme) && !"yuedu".equalsIgnoreCase(scheme)) return null;
        String src = uri.getQueryParameter("src");
        if (TextUtils.isEmpty(src)) src = uri.getQueryParameter("url");
        return isSafeHttpUrl(src) ? src.trim() : null;
    }

    private static boolean isBlockedDownloadUrl(String raw) {
        if (TextUtils.isEmpty(raw)) return false;
        try {
            String path = URI.create(raw).getPath();
            if (TextUtils.isEmpty(path)) return false;
            String lower = path.toLowerCase(Locale.ROOT);
            for (String ext : BLOCKED_EXTS) {
                if (lower.endsWith(ext)) return true;
            }
            return false;
        } catch (IllegalArgumentException ignored) {
            return false;
        }
    }

    private void emitLegadoImport(String src, String rawLink) {
        JSObject payload = new JSObject();
        payload.put("src", src);
        payload.put("rawLink", rawLink);
        notifyListeners("legadoImport", payload);
    }

    private void dismissDialog() {
        if (dialog != null) {
            dialog.dismiss();
            dialog = null;
        }
        if (web != null) {
            web.stopLoading();
            web.destroy();
            web = null;
        }
        titleView = null;
    }

    private int dp(float value) {
        return Math.round(TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP, value, getContext().getResources().getDisplayMetrics()));
    }

    private ImageButton makeBarButton(Context context, int icon, String label, int color) {
        ImageButton button = new ImageButton(context);
        int rgb = color & 0x00ffffff;
        GradientDrawable mask = new GradientDrawable();
        mask.setShape(GradientDrawable.OVAL);
        mask.setColor(Color.WHITE);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x22000000 | rgb), null, mask));
        button.setImageResource(icon);
        button.setImageTintList(new ColorStateList(
            new int[][] {new int[] {-android.R.attr.state_enabled}, new int[0]},
            new int[] {0x66000000 | rgb, color}));
        button.setScaleType(ImageView.ScaleType.CENTER);
        button.setPadding(0, 0, 0, 0);
        button.setContentDescription(label);
        TooltipCompat.setTooltipText(button, label);
        return button;
    }

    @PluginMethod
    public void open(PluginCall call) {
        String url = call.getString("url", "").trim();
        if (!isSafeHttpUrl(url)) {
            call.reject("仅支持打开公网 HTTP/HTTPS 网址");
            return;
        }
        String initialTitle = call.getString("title", "轻应用");
        String userAgent = call.getString("userAgent", null);
        boolean enableJs = Boolean.TRUE.equals(call.getBoolean("enableJs", true));
        String injectJs = call.getString("injectJs", null);
        String safeInjectJs = (injectJs != null && injectJs.length() <= MAX_SCRIPT_CHARS) ? injectJs : null;

        getActivity().runOnUiThread(() -> {
            if (getActivity().isFinishing() || getActivity().isDestroyed()) {
                call.reject("当前页面已关闭");
                return;
            }
            dismissDialog();

            boolean systemNight = (getContext().getResources().getConfiguration().uiMode
                & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
            boolean night = Boolean.TRUE.equals(call.getBoolean("dark", systemNight));
            int barColor = getContext().getColor(night ? R.color.app_canvas_dark : R.color.app_canvas_light);
            int fgColor = night ? Color.parseColor("#F1F5F9") : Color.parseColor("#0F172A");

            Dialog d = new Dialog(getActivity(), night ? android.R.style.Theme_DeviceDefault_NoActionBar
                : android.R.style.Theme_DeviceDefault_Light_NoActionBar);
            dialog = d;
            currentUrl = url;

            LinearLayout root = new LinearLayout(getActivity());
            root.setOrientation(LinearLayout.VERTICAL);
            root.setBackgroundColor(barColor);

            LinearLayout bar = new LinearLayout(getActivity());
            bar.setOrientation(LinearLayout.HORIZONTAL);
            bar.setGravity(Gravity.CENTER_VERTICAL);
            bar.setBackgroundColor(barColor);
            bar.setMinimumHeight(dp(56));
            bar.setPaddingRelative(dp(4), dp(4), dp(4), dp(4));
            int touchSize = dp(48);

            Context chromeContext = d.getContext();
            ImageButton closeBtn = makeBarButton(chromeContext, R.drawable.ic_web_close, "关闭网页", fgColor);
            ImageButton backBtn = makeBarButton(chromeContext, R.drawable.ic_web_back, "后退", fgColor);
            ImageButton reloadBtn = makeBarButton(chromeContext, R.drawable.ic_web_refresh, "刷新", fgColor);
            ImageButton moreBtn = makeBarButton(chromeContext, R.drawable.ic_web_more, "更多网页操作", fgColor);
            backBtn.setEnabled(false);

            TextView title = new TextView(chromeContext);
            title.setText(initialTitle);
            title.setTextColor(fgColor);
            title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
            title.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
            title.setMaxLines(2);
            title.setEllipsize(TextUtils.TruncateAt.END);
            titleView = title;

            bar.addView(closeBtn, new LinearLayout.LayoutParams(touchSize, touchSize));
            bar.addView(backBtn, new LinearLayout.LayoutParams(touchSize, touchSize));
            LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            titleLp.setMargins(dp(6), 0, dp(6), 0);
            bar.addView(title, titleLp);
            bar.addView(reloadBtn, new LinearLayout.LayoutParams(touchSize, touchSize));
            bar.addView(moreBtn, new LinearLayout.LayoutParams(touchSize, touchSize));

            ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
                int barsAndCutout = WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout();
                Insets safe = insets.getInsets(barsAndCutout | WindowInsetsCompat.Type.ime());
                v.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return new WindowInsetsCompat.Builder(insets).setInsets(barsAndCutout, Insets.NONE).build();
            });

            WebView wv = new WebView(getActivity());
            web = wv;
            WebSettings settings = wv.getSettings();
            settings.setJavaScriptEnabled(enableJs);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setAllowFileAccessFromFileURLs(false);
            settings.setAllowUniversalAccessFromFileURLs(false);
            settings.setSupportMultipleWindows(false);
            settings.setUseWideViewPort(true);
            settings.setLoadWithOverviewMode(true);
            settings.setUserAgentString(!TextUtils.isEmpty(userAgent) ? userAgent : DEFAULT_UA);

            ProgressBar progressBar = new ProgressBar(getActivity(), null, android.R.attr.progressBarStyleHorizontal);
            progressBar.setMax(100);
            progressBar.setProgress(10);
            progressBar.getProgressDrawable().setColorFilter(
                Color.parseColor("#2C55B8"), android.graphics.PorterDuff.Mode.SRC_IN);
            int progHeight = Math.max(4, dp(2.5f));

            wv.setWebChromeClient(new WebChromeClient() {
                @Override
                public void onReceivedTitle(WebView view, String pageTitle) {
                    if (!TextUtils.isEmpty(pageTitle) && titleView != null) {
                        titleView.setText(pageTitle);
                    }
                }

                @Override
                public void onProgressChanged(WebView view, int newProgress) {
                    progressBar.setProgress(newProgress);
                    progressBar.setVisibility(newProgress >= 100 ? android.view.View.GONE : android.view.View.VISIBLE);
                }
            });

            wv.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    Uri target = request.getUrl();
                    String targetStr = target != null ? target.toString() : "";
                    String legadoSrc = extractLegadoSrc(target);
                    if (legadoSrc != null) {
                        dismissDialog();
                        emitLegadoImport(legadoSrc, targetStr);
                        return true;
                    }
                    if (isSafeHttpUrl(targetStr)) {
                        if (isBlockedDownloadUrl(targetStr)) {
                            Toast.makeText(getContext(), "已拦截高风险文件下载", Toast.LENGTH_SHORT).show();
                            return true;
                        }
                        if (targetStr.toLowerCase(Locale.ROOT).endsWith(".json")) {
                            dismissDialog();
                            emitLegadoImport(targetStr, targetStr);
                            return true;
                        }
                        currentUrl = targetStr;
                        return false;
                    }
                    // 非 HTTP 协议（如 intent://）弹出二次确认，禁止静默拉起其他应用
                    new AlertDialog.Builder(getActivity())
                        .setTitle("拦截到外部应用跳转")
                        .setMessage("网页尝试打开外部链接：\n" + targetStr)
                        .setNegativeButton("取消", null)
                        .setPositiveButton("允许打开", (dlg, which) -> {
                            try {
                                Intent intent = new Intent(Intent.ACTION_VIEW, target);
                                getActivity().startActivity(intent);
                            } catch (RuntimeException ignored) {
                                Toast.makeText(getContext(), "未找到可打开此链接的应用", Toast.LENGTH_SHORT).show();
                            }
                        })
                        .show();
                    return true;
                }

                @Override
                public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                    backBtn.setEnabled(view.canGoBack());
                }

                @Override
                public void onPageFinished(WebView view, String finishedUrl) {
                    backBtn.setEnabled(view.canGoBack());
                    currentUrl = finishedUrl;
                    JSObject nav = new JSObject();
                    nav.put("url", finishedUrl);
                    notifyListeners("nav", nav);
                    if (enableJs && !TextUtils.isEmpty(safeInjectJs) && isSafeHttpUrl(finishedUrl)) {
                        view.evaluateJavascript("try{" + safeInjectJs + "}catch(_){}", null);
                    }
                }
            });

            wv.setDownloadListener((dlUrl, ua, disposition, mime, len) -> {
                if (dlUrl != null && dlUrl.toLowerCase(Locale.ROOT).endsWith(".json") && isSafeHttpUrl(dlUrl)) {
                    dismissDialog();
                    emitLegadoImport(dlUrl, dlUrl);
                    return;
                }
                if (!isSafeHttpUrl(dlUrl) || isBlockedDownloadUrl(dlUrl)) {
                    Toast.makeText(getContext(), "不支持此下载地址", Toast.LENGTH_SHORT).show();
                    return;
                }
                String name = URLUtil.guessFileName(dlUrl, disposition, mime).replaceAll("[/\\\\\\p{Cntrl}]", "_");
                if (BLOCKED_EXTS.stream().anyMatch(ext -> name.toLowerCase(Locale.ROOT).endsWith(ext))) {
                    Toast.makeText(getContext(), "已拦截高风险文件下载", Toast.LENGTH_SHORT).show();
                    return;
                }
                try {
                    DownloadManager.Request request = new DownloadManager.Request(Uri.parse(dlUrl));
                    if (!TextUtils.isEmpty(ua)) request.addRequestHeader("User-Agent", ua);
                    if (!TextUtils.isEmpty(currentUrl)) request.addRequestHeader("Referer", currentUrl);
                    request.setTitle(name);
                    request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    if (android.os.Build.VERSION.SDK_INT >= 29) {
                        request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
                    } else {
                        request.setDestinationInExternalFilesDir(getContext(), Environment.DIRECTORY_DOWNLOADS, name);
                    }
                    getContext().getSystemService(DownloadManager.class).enqueue(request);
                    Toast.makeText(getContext(), "已加入系统下载", Toast.LENGTH_SHORT).show();
                } catch (RuntimeException e) {
                    Toast.makeText(getContext(), "系统下载服务无法保存此文件", Toast.LENGTH_SHORT).show();
                }
            });

            backBtn.setOnClickListener(v -> {
                if (wv.canGoBack()) wv.goBack();
            });
            reloadBtn.setOnClickListener(v -> wv.reload());
            closeBtn.setOnClickListener(v -> dismissDialog());
            moreBtn.setOnClickListener(v -> {
                PopupMenu menu = new PopupMenu(chromeContext, moreBtn, Gravity.END);
                menu.getMenu().add("前进").setEnabled(wv.canGoForward()).setOnMenuItemClickListener(item -> {
                    if (wv.canGoForward()) wv.goForward();
                    return true;
                });
                menu.getMenu().add("用系统浏览器打开").setOnMenuItemClickListener(item -> {
                    if (isSafeHttpUrl(currentUrl)) {
                        try {
                            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(currentUrl)));
                        } catch (RuntimeException ignored) {
                            Toast.makeText(getContext(), "无法打开系统浏览器", Toast.LENGTH_SHORT).show();
                        }
                    }
                    return true;
                });
                menu.getMenu().add("清除订阅源容器 Cookie 与缓存").setOnMenuItemClickListener(item -> {
                    CookieManager.getInstance().removeAllCookies(null);
                    CookieManager.getInstance().flush();
                    wv.clearCache(true);
                    Toast.makeText(getContext(), "已清理容器 Cookie 与缓存", Toast.LENGTH_SHORT).show();
                    return true;
                });
                menu.show();
            });

            root.addView(bar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            root.addView(progressBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, progHeight));
            root.addView(wv, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

            d.setContentView(root);
            d.setOnKeyListener((dlg, keyCode, event) -> {
                if (keyCode == KeyEvent.KEYCODE_BACK && event.getAction() == KeyEvent.ACTION_UP) {
                    if (wv.canGoBack()) {
                        wv.goBack();
                        return true;
                    }
                    dismissDialog();
                    return true;
                }
                return false;
            });
            d.setOnDismissListener(ignored -> {
                if (dialog == d) {
                    dialog = null;
                    if (web == wv) {
                        wv.stopLoading();
                        wv.destroy();
                        web = null;
                    }
                }
                notifyListeners("closed", new JSObject());
            });

            Window window = d.getWindow();
            if (window != null) {
                WindowCompat.setDecorFitsSystemWindows(window, false);
                window.setStatusBarColor(Color.TRANSPARENT);
                window.setNavigationBarColor(Color.TRANSPARENT);
                window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
            }
            d.show();
            if (window != null) {
                window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
                WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, root);
                controller.setAppearanceLightStatusBars(!night);
                controller.setAppearanceLightNavigationBars(!night);
                ViewCompat.requestApplyInsets(root);
            }
            wv.loadUrl(url);
            call.resolve();
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            dismissDialog();
            call.resolve();
        });
    }

    @PluginMethod
    public void clearData(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            CookieManager.getInstance().removeAllCookies(null);
            CookieManager.getInstance().flush();
            if (web != null) {
                web.clearCache(true);
                web.clearHistory();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void fetchUrl(PluginCall call) {
        String rawUrl = call.getString("url", "").trim();
        String method = call.getString("method", "GET").trim().toUpperCase(Locale.ROOT);
        String bodyStr = call.getString("body", null);
        JSObject customHeaders = call.getObject("headers", new JSObject());
        if (!"GET".equals(method) && !"POST".equals(method)) {
            call.reject("仅支持 GET 或 POST 请求");
            return;
        }
        NET_EXECUTOR.execute(() -> {
            try {
                String current = rawUrl;
                boolean usePost = "POST".equals(method);
                String currentBody = bodyStr;
                for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
                    verifyDnsPublic(current);
                    Request.Builder reqBuilder = new Request.Builder().url(current);
                    boolean hasUa = false;
                    String contentTypeHeader = null;
                    if (customHeaders != null) {
                        Iterator<String> keys = customHeaders.keys();
                        while (keys.hasNext()) {
                            String k = keys.next();
                            String lower = k.toLowerCase(Locale.ROOT);
                            if ("cookie".equals(lower) || "authorization".equals(lower) || "host".equals(lower)) continue;
                            String v = customHeaders.getString(k);
                            if (v != null && !v.contains("\r") && !v.contains("\n")) {
                                if ("user-agent".equals(lower)) hasUa = true;
                                if ("content-type".equals(lower)) contentTypeHeader = v;
                                reqBuilder.header(k, v);
                            }
                        }
                    }
                    if (!hasUa) reqBuilder.header("User-Agent", DEFAULT_UA);
                    if (usePost) {
                        String payload = currentBody != null ? currentBody : "";
                        String ct = contentTypeHeader != null
                            ? contentTypeHeader
                            : (payload.trim().startsWith("{") || payload.trim().startsWith("[")
                                ? "application/json; charset=utf-8"
                                : "application/x-www-form-urlencoded; charset=utf-8");
                        reqBuilder.post(RequestBody.create(payload, MediaType.parse(ct)));
                    }

                    try (Response resp = HTTP.newCall(reqBuilder.build()).execute()) {
                        int code = resp.code();
                        if (code >= 300 && code < 400) {
                            if (hop == MAX_REDIRECTS) throw new IOException("重定向次数过多");
                            String loc = resp.header("Location");
                            if (TextUtils.isEmpty(loc)) throw new IOException("重定向缺少目标地址");
                            current = URI.create(current).resolve(loc).toString();
                            if ((code == 301 || code == 302 || code == 303) && usePost) {
                                usePost = false;
                                currentBody = null;
                            }
                            continue;
                        }
                        String contentType = resp.header("Content-Type", "");
                        ResponseBody body = resp.body();
                        ByteArrayOutputStream out = new ByteArrayOutputStream();
                        if (body != null) {
                            try (InputStream in = body.byteStream()) {
                                byte[] buf = new byte[16_384];
                                int read;
                                while ((read = in.read(buf)) != -1) {
                                    if (out.size() + read > MAX_FETCH_BYTES) {
                                        throw new IOException("返回内容超过 5 MB 上限");
                                    }
                                    out.write(buf, 0, read);
                                }
                            }
                        }
                        JSObject result = new JSObject();
                        result.put("status", code);
                        result.put("finalUrl", current);
                        result.put("contentType", contentType);
                        result.put("body", new String(out.toByteArray(), StandardCharsets.UTF_8));
                        MAIN.post(() -> call.resolve(result));
                        return;
                    }
                }
                MAIN.post(() -> call.reject("重定向次数过多"));
            } catch (Exception err) {
                String msg = err.getMessage() != null ? err.getMessage() : "网络请求失败";
                MAIN.post(() -> call.reject(msg));
            }
        });
    }

    @PluginMethod
    public void fetchImage(PluginCall call) {
        String rawUrl = call.getString("url", "").trim();
        String referer = call.getString("referer", null);
        NET_EXECUTOR.execute(() -> {
            try {
                String current = rawUrl;
                for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
                    verifyDnsPublic(current);
                    Request.Builder reqBuilder = new Request.Builder()
                        .url(current)
                        .header("User-Agent", DEFAULT_UA)
                        .header("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8");
                    if (!TextUtils.isEmpty(referer) && !referer.contains("\r") && !referer.contains("\n")) {
                        reqBuilder.header("Referer", referer.trim());
                    }
                    try (Response resp = HTTP.newCall(reqBuilder.build()).execute()) {
                        int code = resp.code();
                        if (code >= 300 && code < 400) {
                            if (hop == MAX_REDIRECTS) throw new IOException("图片重定向过多");
                            String loc = resp.header("Location");
                            if (TextUtils.isEmpty(loc)) throw new IOException("缺少跳转地址");
                            current = URI.create(current).resolve(loc).toString();
                            continue;
                        }
                        if (!resp.isSuccessful()) throw new IOException("图片返回 HTTP " + code);
                        String ct = resp.header("Content-Type", "image/jpeg");
                        String mime = ct != null ? ct.split(";")[0].trim().toLowerCase(Locale.ROOT) : "image/jpeg";
                        if (!mime.startsWith("image/")) mime = "image/jpeg";
                        ResponseBody body = resp.body();
                        ByteArrayOutputStream out = new ByteArrayOutputStream();
                        if (body != null) {
                            try (InputStream in = body.byteStream()) {
                                byte[] buf = new byte[16_384];
                                int read;
                                while ((read = in.read(buf)) != -1) {
                                    if (out.size() + read > 8 * 1024 * 1024) {
                                        throw new IOException("图片超过 8 MB 上限");
                                    }
                                    out.write(buf, 0, read);
                                }
                            }
                        }
                        String dataUrl = "data:" + mime + ";base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
                        JSObject result = new JSObject();
                        result.put("dataUrl", dataUrl);
                        MAIN.post(() -> call.resolve(result));
                        return;
                    }
                }
                MAIN.post(() -> call.reject("图片重定向过多"));
            } catch (Exception err) {
                String msg = err.getMessage() != null ? err.getMessage() : "图片加载失败";
                MAIN.post(() -> call.reject(msg));
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        dismissDialog();
        super.handleOnDestroy();
    }
}
