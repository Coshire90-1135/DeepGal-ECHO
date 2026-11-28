package com.dshf.chatbox;

import android.Manifest;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Message;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.webkit.DownloadListener;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.app.ActivityCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

public class MainActivity extends BridgeActivity {

    private static final int REQ_RECORD_AUDIO = 1001;
    private static final String TAG = "DshfMainActivity";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // v1.1.1：注册 EchoSettings 插件（打开系统通知设置页）。自定义插件必须在
        // super.onCreate 之前注册（Bridge 在 super.onCreate 里按注册表实例化插件）
        registerPlugin(EchoSettingsPlugin.class);
        // v1.2.0：注册 EchoNotify 插件（预生成正文 + 原生闹钟投递 + 常驻守护）
        registerPlugin(EchoNotifyPlugin.class);

        super.onCreate(savedInstanceState);

        // 麦克风运行时授权：首启即请求。
        // Capacitor WebView 的 onPermissionRequest 在 app 已持有权限时会自动放行 getUserMedia。
        ActivityCompat.requestPermissions(this,
                new String[]{Manifest.permission.RECORD_AUDIO}, REQ_RECORD_AUDIO);

        // 外链兜底（v1.0.1 审计修复）：Android WebView 默认丢弃 window.open 与
        // target="_blank" 的新窗口请求（Capacitor 的 BridgeWebChromeClient 未实现
        // onCreateWindow），APK 里全部外链（引用来源、说明文档、搜索结果）静默失效。
        // 用临时 WebView 接住 transport 拿到目标 URL，http(s) 转交系统浏览器打开；
        // 继承 BridgeWebChromeClient 保住 Capacitor 自身的权限请求等行为
        bridge.getWebView().setWebChromeClient(new BridgeWebChromeClient(bridge) {
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog,
                                          boolean isUserGesture, Message resultMsg) {
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                WebView temp = new WebView(view.getContext());
                temp.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, String url) {
                        if (url.startsWith("http://") || url.startsWith("https://")) {
                            try {
                                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                            } catch (Exception e) {
                                Log.e(TAG, "open external failed", e);
                            }
                        }
                        // blob:/data: 等内部对象不外抛（浏览器打不开 blob:），一律吞掉
                        return true;
                    }
                });
                transport.setWebView(temp);
                return true;
            }
        });

        // Blob 导出下载：WebView 默认对 <a download> + blob:/data: URL 静默失败。
        // 现覆盖 data: URL，解码后落到系统「下载」目录；blob: 支持为待办（需 JS 桥把
        // blob 转 base64 回传 native，涉及修改 web 层或注入脚本，见构建报告）。
        bridge.getWebView().setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimeType, long contentLength) {
                if (url.startsWith("data:")) {
                    saveDataUrl(url, mimeType);
                }
                // http(s) 与 blob: 暂不处理
            }
        });
    }

    private void saveDataUrl(String url, String fallbackMime) {
        try {
            int comma = url.indexOf(',');
            String meta = url.substring(5, comma);
            String data = url.substring(comma + 1);
            String mime = fallbackMime == null ? "" : fallbackMime;
            int semi = meta.indexOf(';');
            if (semi > 0) {
                mime = meta.substring(0, semi);
            }
            byte[] bytes;
            if (meta.contains("base64")) {
                bytes = Base64.decode(data, Base64.DEFAULT);
            } else {
                bytes = java.net.URLDecoder.decode(data, "UTF-8").getBytes(StandardCharsets.UTF_8);
            }
            saveBytes("chatbox_export_" + System.currentTimeMillis() + guessExt(mime), mime, bytes);
        } catch (Exception e) {
            Log.e(TAG, "saveDataUrl failed", e);
        }
    }

    private void saveBytes(String name, String mime, byte[] bytes) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = getContentResolver().insert(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri != null) {
                    try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                        os.write(bytes);
                    }
                }
            } else {
                File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (!dir.exists()) {
                    dir.mkdirs();
                }
                File file = new File(dir, name);
                try (FileOutputStream fos = new FileOutputStream(file)) {
                    fos.write(bytes);
                }
            }
            Log.i(TAG, "saved download: " + name);
        } catch (Exception e) {
            Log.e(TAG, "saveBytes failed", e);
        }
    }

    private static String guessExt(String mime) {
        if (mime == null) {
            return ".bin";
        }
        switch (mime) {
            case "application/json": return ".json";
            case "text/plain": return ".txt";
            case "text/markdown": return ".md";
            case "text/html": return ".html";
            case "application/zip": return ".zip";
            case "image/png": return ".png";
            case "image/jpeg": return ".jpg";
            case "application/pdf": return ".pdf";
            default: return ".bin";
        }
    }
}
