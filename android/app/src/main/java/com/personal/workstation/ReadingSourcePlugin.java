package com.personal.workstation;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLException;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

@CapacitorPlugin(name = "ReadingSource")
public class ReadingSourcePlugin extends Plugin {
    private static final int MAX_BYTES = 3 * 1024 * 1024;
    private static final MediaType FORM = MediaType.get("application/x-www-form-urlencoded");
    private static final String BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
    private static final OkHttpClient HTTP = new OkHttpClient.Builder()
        // 跟随系统网络/VPN 配置；只跟随 HTTPS 重定向，继续经过下面的公网 DNS 校验。
        .followRedirects(true)
        .followSslRedirects(false)
        .callTimeout(12, TimeUnit.SECONDS)
        .dns(host -> {
            List<InetAddress> addresses = Arrays.asList(InetAddress.getAllByName(host));
            if (addresses.isEmpty() || addresses.stream().anyMatch(address -> !publicAddress(address))) {
                throw new UnknownHostException("书源解析到了非公网地址");
            }
            return addresses;
        })
        .build();

    private static boolean publicAddress(InetAddress address) {
        if (address.isAnyLocalAddress() || address.isLoopbackAddress() || address.isLinkLocalAddress()
            || address.isSiteLocalAddress() || address.isMulticastAddress()) return false;
        byte[] bytes = address.getAddress();
        int a = bytes[0] & 255;
        int b = bytes[1] & 255;
        int c = bytes[2] & 255;
        if (bytes.length == 4) {
            return !(a == 0 || a >= 224 || (a == 100 && b >= 64 && b <= 127)
                || (a == 192 && (b == 0 && (c == 0 || c == 2) || b == 88 && c == 99))
                || (a == 198 && (b == 18 || b == 19 || b == 51 && c == 100))
                || (a == 203 && b == 0 && c == 113));
        }
        return (a & 0xe0) == 0x20 && !(a == 0x20 && b == 0x02)
            && !(a == 0x20 && b == 0x01 && (c <= 1 || c == 0x0d && (bytes[3] & 255) == 0xb8))
            && !(a == 0x3f && b == 0xff);
    }

    @PluginMethod
    public void request(PluginCall call) {
        String raw = call.getString("url", "");
        String form = call.getString("body");
        HttpUrl url = raw.length() <= 4096 ? HttpUrl.parse(raw) : null;
        if (url == null || !url.isHttps() || url.port() != 443 || !url.username().isEmpty() || !url.password().isEmpty()
            || !url.host().matches("[a-z0-9.-]+\\.[a-z][a-z0-9-]*")
            || url.host().matches(".*\\.(localhost|local|internal|lan|home|onion)$")
            || form != null && (form.isEmpty() || form.length() > 4096)) {
            call.reject("书源请求地址或参数无效");
            return;
        }
        Request.Builder request = new Request.Builder().url(url)
            .header("User-Agent", BROWSER_UA)
            .header("Accept", "text/html,application/xhtml+xml,*/*;q=0.8");
        if (form != null) request.post(RequestBody.create(form, FORM));
        HTTP.newCall(request.build()).enqueue(new Callback() {
            @Override public void onFailure(Call request, IOException error) {
                String message;
                if (error instanceof UnknownHostException) {
                    message = "书源域名解析失败：" + error.getMessage();
                } else if (error instanceof SSLException) {
                    message = "书源安全连接失败：" + error.getMessage();
                } else if (error instanceof SocketTimeoutException) {
                    message = "书源请求超时";
                } else if (error instanceof InterruptedIOException) {
                    message = "书源连接超时或响应中断：" + error.getMessage();
                } else {
                    message = "书源连接失败：" + error.getClass().getSimpleName() + "，" + error.getMessage();
                }
                call.reject(message);
            }

            @Override public void onResponse(Call request, Response response) {
                try (response) {
                    if (!response.isSuccessful()) {
                        call.reject("书源请求失败（HTTP " + response.code() + "）");
                        return;
                    }
                    ResponseBody body = response.body();
                    if (body == null || body.contentLength() > MAX_BYTES) throw new IOException();
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    try (InputStream in = body.byteStream()) {
                        byte[] buffer = new byte[16 * 1024];
                        int count;
                        while ((count = in.read(buffer)) != -1) {
                            if (out.size() + count > MAX_BYTES) throw new IOException();
                            out.write(buffer, 0, count);
                        }
                    }
                    call.resolve(new JSObject().put("bytes", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP))
                        .put("contentType", response.header("Content-Type")));
                } catch (IOException error) {
                    call.reject("书源响应中断或过大");
                }
            }
        });
    }
}
