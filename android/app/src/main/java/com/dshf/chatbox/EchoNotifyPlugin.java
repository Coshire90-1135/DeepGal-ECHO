package com.dshf.chatbox;

import android.app.AlarmManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Locale;

/**
 * v1.2.0：EchoNotify 原生通知桥（TS 侧见 src/services/notify/echoNotify.ts）。
 *
 * 职责：
 * - schedule / cancel / getPlans：把 JS 预生成的正文写入 SharedPreferences 并排原生闹钟；
 * - postNow：立即投递（回前台补发 / 设置页测试）；
 * - consumeLaunchAction：冷启动点通知的载荷（只取一次）；
 * - getCapabilities：通知权限 / 精确闹钟 / 电池白名单 / 守护状态 / 厂商；
 * - startGuard / stopGuard：常驻守护前台服务；
 * - notificationAction 事件：App 热启动时点通知 → JS 打开对应会话。
 *
 * 注册：MainActivity.onCreate 里 super.onCreate() 之前 registerPlugin(EchoNotifyPlugin.class)。
 * 冷启动：BridgeActivity.onCreate 末尾会走 onNewIntent → Capacitor 调 handleOnNewIntent，
 * 此时 JS 还没订阅事件，所以载荷先落到 Store，JS 初始化时 consumeLaunchAction 取走。
 */
@CapacitorPlugin(name = "EchoNotify")
public class EchoNotifyPlugin extends Plugin {

    @Override
    public void load() {
        EchoNotifyAlarms.ensureChannels(getContext());
    }

    /** 点通知（热启动）：有 JS 监听就直发事件，没有就先存冷启动载荷 */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        handleNotificationIntent(intent);
    }

    private void handleNotificationIntent(Intent intent) {
        if (intent == null) {
            return;
        }
        String skillId = intent.getStringExtra("echo_skill_id");
        String dateKey = intent.getStringExtra("echo_date_key");
        int id = intent.getIntExtra("echo_notify_id", 0);
        if (skillId == null || skillId.isEmpty() || dateKey == null || dateKey.isEmpty()) {
            return;
        }
        JSObject action = new JSObject();
        action.put("id", id);
        action.put("skillId", skillId);
        action.put("dateKey", dateKey);
        action.put("recordId", skillId + ":" + dateKey);
        // 两条路都留：
        // - Store：冷启动（JS 未加载）时由 consumeLaunchAction 取走；
        // - retained 事件：JS 已加载但 WebView 刚解冻/还没订阅时，addListener 会自动补发。
        EchoNotifyStore.saveLaunchAction(getContext(), action);
        notifyListeners("notificationAction", action, true);
        // 同一 Intent 可能被 Activity 重建再次派发，消费后移除避免重复进页
        intent.removeExtra("echo_skill_id");
        intent.removeExtra("echo_date_key");
        intent.removeExtra("echo_notify_id");
    }

    /** 把 JS 计划归一成 Store 需要的字段（丢掉未知字段，避免把大对象写进 prefs） */
    private JSONObject normalizePlan(JSONObject raw) {
        if (raw == null) {
            return null;
        }
        int id = raw.optInt("id", 0);
        if (id <= 0) {
            return null;
        }
        try {
            JSONObject plan = new JSONObject();
            plan.put("id", id);
            plan.put("skillId", raw.optString("skillId", ""));
            plan.put("dateKey", raw.optString("dateKey", ""));
            plan.put("title", raw.optString("title", "定时消息"));
            plan.put("body", raw.optString("body", ""));
            plan.put("at", raw.optLong("at", System.currentTimeMillis()));
            plan.put("channelId", raw.optString("channelId", EchoNotifyAlarms.CHANNEL_ID));
            return plan;
        } catch (JSONException error) {
            return null;
        }
    }

    /** 覆盖式写入计划并排闹钟；到点已过的直接 post */
    @PluginMethod
    public void schedule(PluginCall call) {
        JSArray plans = call.getArray("plans");
        Context context = getContext();
        EchoNotifyAlarms.ensureChannels(context);
        int scheduled = 0;
        if (plans != null) {
            for (int i = 0; i < plans.length(); i++) {
                JSONObject raw = plans.optJSONObject(i);
                JSONObject plan = normalizePlan(raw);
                if (plan == null) {
                    continue;
                }
                EchoNotifyStore.upsertPlan(context, plan);
                EchoNotifyAlarms.schedule(context, plan);
                scheduled += 1;
            }
        }
        EchoNotifyStore.prune(context, System.currentTimeMillis());
        JSObject result = new JSObject();
        result.put("scheduled", scheduled);
        call.resolve(result);
    }

    /** 撤销计划与闹钟 */
    @PluginMethod
    public void cancel(PluginCall call) {
        JSArray ids = call.getArray("ids");
        Context context = getContext();
        if (ids != null) {
            for (int i = 0; i < ids.length(); i++) {
                int id = ids.optInt(i, 0);
                if (id > 0) {
                    EchoNotifyAlarms.cancelAlarm(context, id);
                    EchoNotifyStore.removePlan(context, id);
                }
            }
        }
        call.resolve();
    }

    /** 全部计划 + 已投递回执（JS 回填 deliveredAt，避免重复补投） */
    @PluginMethod
    public void getPlans(PluginCall call) {
        Context context = getContext();
        EchoNotifyStore.prune(context, System.currentTimeMillis());
        JSArray plans = new JSArray();
        org.json.JSONArray stored = EchoNotifyStore.readPlans(context);
        for (int i = 0; i < stored.length(); i++) {
            JSONObject plan = stored.optJSONObject(i);
            if (plan != null) {
                plans.put(plan);
            }
        }
        JSObject result = new JSObject();
        result.put("plans", plans);
        result.put("delivered", EchoNotifyStore.deliveredJson(context));
        call.resolve(result);
    }

    /** 立即投递一条（设置页测试 / 回前台补发） */
    @PluginMethod
    public void postNow(PluginCall call) {
        JSONObject plan = normalizePlan(call.getObject("plan"));
        if (plan == null) {
            call.reject("plan 无效");
            return;
        }
        Context context = getContext();
        EchoNotifyStore.upsertPlan(context, plan);
        EchoNotifyAlarms.post(context, plan);
        call.resolve();
    }

    /** 冷启动载荷（只返回一次） */
    @PluginMethod
    public void consumeLaunchAction(PluginCall call) {
        JSONObject action = EchoNotifyStore.consumeLaunchAction(getContext());
        JSObject result = new JSObject();
        result.put("action", action == null ? JSONObject.NULL : action);
        call.resolve(result);
    }

    /** 通知/闹钟/电池/守护状态 + 厂商标记 */
    @PluginMethod
    public void getCapabilities(PluginCall call) {
        Context context = getContext();
        AlarmManager alarmManager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        PowerManager powerManager = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        boolean batteryUnrestricted = false;
        if (powerManager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            batteryUnrestricted = powerManager.isIgnoringBatteryOptimizations(context.getPackageName());
        }
        String maker = ((Build.MANUFACTURER == null ? "" : Build.MANUFACTURER) + " "
                + (Build.BRAND == null ? "" : Build.BRAND)).toLowerCase(Locale.ROOT);
        boolean huawei = maker.contains("huawei") || maker.contains("honor");

        JSObject result = new JSObject();
        result.put("oem", Build.MANUFACTURER == null ? "" : Build.MANUFACTURER);
        result.put("sdkInt", Build.VERSION.SDK_INT);
        result.put("notificationsEnabled", NotificationManagerCompat.from(context).areNotificationsEnabled());
        result.put("exactAlarm", EchoNotifyAlarms.exactAlarmState(alarmManager));
        result.put("batteryUnrestricted", batteryUnrestricted);
        result.put("guardRunning", EchoNotifyGuardService.isRunning);
        result.put("container", huawei ? "harmony-compat" : "");
        call.resolve(result);
    }

    /** 拉起精确闹钟授权页（Android 12+） */
    @PluginMethod
    public void openExactAlarmSettings(PluginCall call) {
        Context context = getContext();
        AlarmManager alarmManager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                Intent intent = new Intent(
                        Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                        Uri.parse("package:" + context.getPackageName())
                );
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(intent);
            } catch (Exception ignored) {
                // 个别 ROM 裁剪了该 action
            }
        }
        JSObject result = new JSObject();
        result.put("exactAlarm", EchoNotifyAlarms.exactAlarmState(alarmManager));
        call.resolve(result);
    }

    /** 打开本应用通知设置页 */
    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Context context = getContext();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            call.unavailable("Android 8.0 以下不支持应用级通知设置页跳转");
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, context.getPackageName());
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject("打开系统通知设置失败", error);
        }
    }

    /** 请求忽略电池优化（华为需在系统设置里允许卓易通后台活动，这里只是系统白名单入口） */
    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        Context context = getContext();
        PowerManager powerManager = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        boolean unrestricted = false;
        if (powerManager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            unrestricted = powerManager.isIgnoringBatteryOptimizations(context.getPackageName());
        }
        if (!unrestricted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + context.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(intent);
            } catch (Exception ignored) {
                try {
                    Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(fallback);
                } catch (Exception ignoredAgain) {
                    // 系统没有这个页面：设置页只展示状态
                }
            }
        }
        JSObject result = new JSObject();
        result.put("batteryUnrestricted", unrestricted);
        call.resolve(result);
    }

    /** 启动常驻守护 */
    @PluginMethod
    public void startGuard(PluginCall call) {
        Context context = getContext();
        EchoNotifyStore.setGuard(context, true);
        try {
            EchoNotifyGuardService.start(context);
        } catch (Exception error) {
            call.reject("启动通知守护失败", error);
            return;
        }
        JSObject result = new JSObject();
        result.put("running", true);
        call.resolve(result);
    }

    /** 停止常驻守护 */
    @PluginMethod
    public void stopGuard(PluginCall call) {
        Context context = getContext();
        EchoNotifyStore.setGuard(context, false);
        try {
            EchoNotifyGuardService.stop(context);
        } catch (Exception ignored) {
            // 服务本来就没跑
        }
        JSObject result = new JSObject();
        result.put("running", false);
        call.resolve(result);
    }
}
