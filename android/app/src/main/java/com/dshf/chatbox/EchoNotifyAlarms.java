package com.dshf.chatbox;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * v1.2.0：EchoNotify 的原生投递核心——通道、闹钟、通知。
 *
 * 华为卓易通兼容层里 App 退后台约 3 秒被冻结，WebView 不跑；所以「到点生成再推」
 * 不可行。JS 在前台把正文预生成好并写进 EchoNotifyStore，这里只负责：
 * - AlarmManager 到点唤醒（精确优先，不可用降级 allowWhileIdle）；
 * - 接收器里用 NotificationCompat 直接 post（不依赖 JS）；
 * - 点通知 → MainActivity 带 extras，冷启动由 Store 的 launch_action 兜住。
 */
final class EchoNotifyAlarms {

    static final String CHANNEL_ID = "echo-notify";
    static final String GUARD_CHANNEL_ID = "echo-notify-guard";
    static final String ACTION_ALARM = "com.dshf.chatbox.NOTIFY_ALARM";

    private static final int GUARD_NOTIFICATION_ID = 889900;

    private EchoNotifyAlarms() {}

    private static int pendingFlags() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                : PendingIntent.FLAG_UPDATE_CURRENT;
    }

    /** 创建/确保两个通知通道（幂等；同名通道已存在时系统保留用户设置） */
    static void ensureChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) {
            return;
        }
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "定时消息",
                NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription("角色到点主动发来的消息");
        channel.enableLights(true);
        channel.setLightColor(0xFF4C8DFF);
        channel.enableVibration(true);
        Uri sound = Uri.parse("android.resource://" + context.getPackageName() + "/" + R.raw.echo_notify);
        AudioAttributes attributes = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
        channel.setSound(sound, attributes);
        manager.createNotificationChannel(channel);

        NotificationChannel guard = new NotificationChannel(
                GUARD_CHANNEL_ID,
                "通知守护",
                NotificationManager.IMPORTANCE_LOW
        );
        guard.setDescription("常驻低优先级通知：通知守护运行中");
        guard.setShowBadge(false);
        guard.setSound(null, null);
        manager.createNotificationChannel(guard);
    }

    /** 构造闹钟 PendingIntent（显式指向接收器；requestCode=通知 id，保证一一对应） */
    static PendingIntent alarmPendingIntent(Context context, int id) {
        Intent intent = new Intent(context, EchoNotifyAlarmReceiver.class);
        intent.setAction(ACTION_ALARM);
        intent.putExtra("plan_id", id);
        return PendingIntent.getBroadcast(context, id, intent, pendingFlags());
    }

    static void cancelAlarm(Context context, int id) {
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (manager == null) {
            return;
        }
        try {
            PendingIntent pendingIntent = alarmPendingIntent(context, id);
            manager.cancel(pendingIntent);
            pendingIntent.cancel();
        } catch (Exception ignored) {
            // 取消失败只是多响一次，不影响主链路
        }
    }

    /** 排一条原生闹钟；目标时刻已过则直接投递 */
    static void schedule(Context context, JSONObject plan) {
        if (plan == null) {
            return;
        }
        ensureChannels(context);
        int id = plan.optInt("id");
        long at = plan.optLong("at", 0L);
        if (id <= 0) {
            return;
        }
        long now = System.currentTimeMillis();
        if (at <= now + 1500L) {
            post(context, plan);
            return;
        }
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (manager == null) {
            return;
        }
        PendingIntent pendingIntent = alarmPendingIntent(context, id);
        try {
            manager.cancel(pendingIntent);
        } catch (Exception ignored) {
            // 旧闹钟不存在也正常
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !manager.canScheduleExactAlarms()) {
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pendingIntent);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pendingIntent);
            } else {
                manager.setExact(AlarmManager.RTC_WAKEUP, at, pendingIntent);
            }
        } catch (SecurityException error) {
            // Android 12+ 精确闹钟未授权：降级为不精确（可能延迟几分钟），但不丢投递
            try {
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pendingIntent);
            } catch (Exception ignored) {
                // 连降级都排不上：回前台补投兜底
            }
        }
    }

    /** 立即 post 一条通知（接收器/守护/测试/补发共用）；已投递则跳过 */
    static boolean post(Context context, JSONObject plan) {
        if (plan == null) {
            return false;
        }
        int id = plan.optInt("id");
        long deliveredAt = plan.optLong("deliveredAt", 0L);
        if (id <= 0 || deliveredAt > 0) {
            return false;
        }
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            return false;
        }
        ensureChannels(context);
        String title = plan.optString("title", "定时消息");
        String body = plan.optString("body", "");
        String skillId = plan.optString("skillId", "");
        String dateKey = plan.optString("dateKey", "");
        String channelId = plan.optString("channelId", CHANNEL_ID);
        if (channelId == null || channelId.isEmpty()) {
            channelId = CHANNEL_ID;
        }

        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        intent.putExtra("echo_notify_id", id);
        intent.putExtra("echo_skill_id", skillId);
        intent.putExtra("echo_date_key", dateKey);
        PendingIntent contentIntent = PendingIntent.getActivity(context, id, intent, pendingFlags());

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, channelId)
                .setSmallIcon(R.drawable.ic_stat_echo)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setColor(0xFF4C8DFF);
        // 设置页的测试通知没有对应会话记录：不加点击跳转，避免点开是「记录不存在」
        if (!"custom-test".equals(skillId)) {
            builder.setContentIntent(contentIntent);
        }
        Notification notification = builder.build();
        try {
            NotificationManagerCompat.from(context).notify(id, notification);
        } catch (SecurityException error) {
            return false;
        }
        EchoNotifyStore.markDelivered(context, id, System.currentTimeMillis());
        cancelAlarm(context, id);
        return true;
    }

    /** 开机重排：只排未来计划；已过点交给 JS 回前台补投 */
    static void rescheduleAll(Context context) {
        JSONArray plans = EchoNotifyStore.readPlans(context);
        long now = System.currentTimeMillis();
        for (int i = 0; i < plans.length(); i++) {
            JSONObject plan = plans.optJSONObject(i);
            if (plan == null) {
                continue;
            }
            if (plan.optLong("deliveredAt", 0L) > 0) {
                continue;
            }
            if (plan.optLong("at", 0L) > now + 1500L) {
                schedule(context, plan);
            }
        }
    }

    /** 精确闹钟状态：granted / denied（UI 据此引导） */
    static String exactAlarmState(AlarmManager manager) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return "granted";
        }
        if (manager == null) {
            return "denied";
        }
        try {
            return manager.canScheduleExactAlarms() ? "granted" : "denied";
        } catch (Exception error) {
            return "denied";
        }
    }

    /** 常驻守护的ongoing通知 */
    static Notification guardNotification(Context context) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pendingIntent = PendingIntent.getActivity(
                context,
                GUARD_NOTIFICATION_ID,
                intent,
                pendingFlags()
        );
        return new NotificationCompat.Builder(context, GUARD_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_echo)
                .setContentTitle("通知守护运行中")
                .setContentText("到点自动提醒；可在 设置 → 通知 里关闭")
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setContentIntent(pendingIntent)
                .build();
    }

    static int guardNotificationId() {
        return GUARD_NOTIFICATION_ID;
    }
}
