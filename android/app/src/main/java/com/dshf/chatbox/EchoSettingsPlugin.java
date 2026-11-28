package com.dshf.chatbox;

import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * v1.1.1：EchoSettings 原生小插件——打开系统通知设置页。
 *
 * 背景：通知权限被系统拒绝后，Capacitor 的 requestPermissions() 在 Android 上
 * 只会原样返回 denied（不再弹系统对话框），没有任何「跳系统设置」的官方 Web API；
 * 设置里的「去授权」按钮需要一个原生桥把用户带到该应用的通知设置页。
 *
 * 注册方式：MainActivity.onCreate 里在 super.onCreate 之前 registerPlugin()。
 */
@CapacitorPlugin(name = "EchoSettings")
public class EchoSettingsPlugin extends Plugin {

    /**
     * 打开本应用的系统通知设置页（Android 8.0+ 支持 ACTION_APP_NOTIFICATION_SETTINGS，
     * 8.0 以下没有按应用维度的通知设置页，直接 unavailable 让 JS 侧走降级提示）。
     */
    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            call.unavailable("Android 8.0 以下不支持应用级通知设置页跳转");
            return;
        }
        Activity activity = getActivity();
        if (activity == null) {
            call.unavailable("Activity 不可用，无法跳转系统设置");
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            activity.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            // 个别 ROM 裁剪了该 action（intent 无法解析）时兜底报错，不崩
            call.reject("打开系统通知设置失败", e);
        }
    }
}
