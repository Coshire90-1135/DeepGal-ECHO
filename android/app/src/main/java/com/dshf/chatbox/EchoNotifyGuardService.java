package com.dshf.chatbox;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * v1.2.0：常驻通知守护（可选，设置里开启）。
 *
 * 作用：前台服务让进程优先级更高，并用原生 Handler 每 30 秒兜底检查 due 计划。
 * 华为卓易通会冻结普通后台进程；守护是「不依赖系统闹钟也能投递」的保险。
 * 通知栏会常驻一条低优先级通知，用户可在 设置 → 通知 里关闭。
 */
public class EchoNotifyGuardService extends Service {

    public static volatile boolean isRunning = false;

    private static final long TICK_MS = 30_000L;
    private Handler handler;

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            deliverDue();
            if (handler != null) {
                handler.postDelayed(this, TICK_MS);
            }
        }
    };

    /** 启动守护（O+ 必须 startForegroundService） */
    public static void start(Context context) {
        Intent intent = new Intent(context, EchoNotifyGuardService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ContextCompat.startForegroundService(context, intent);
        } else {
            context.startService(intent);
        }
    }

    public static void stop(Context context) {
        context.stopService(new Intent(context, EchoNotifyGuardService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        EchoNotifyAlarms.ensureChannels(this);
        handler = new Handler(Looper.getMainLooper());
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(
                        EchoNotifyAlarms.guardNotificationId(),
                        EchoNotifyAlarms.guardNotification(this),
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                );
            } else {
                startForeground(
                        EchoNotifyAlarms.guardNotificationId(),
                        EchoNotifyAlarms.guardNotification(this)
                );
            }
        } catch (Exception ignored) {
            // 个别系统拒绝前台服务：进程内仍尽量跑，失败也不崩
        }
        isRunning = true;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        EchoNotifyStore.setGuard(this, true);
        isRunning = true;
        if (handler != null) {
            handler.removeCallbacks(tick);
            handler.post(tick);
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        isRunning = false;
        if (handler != null) {
            handler.removeCallbacks(tick);
        }
        super.onDestroy();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // 用户从最近任务划掉 App：守护按设计继续（stopWithTask=false）
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    /** 兜底投递：到点未投递的计划直接 post（与系统闹钟互为保险，已投递自动跳过） */
    private void deliverDue() {
        try {
            JSONArray due = EchoNotifyStore.duePlans(this, System.currentTimeMillis());
            for (int i = 0; i < due.length(); i++) {
                JSONObject plan = due.optJSONObject(i);
                if (plan != null) {
                    EchoNotifyAlarms.post(this, plan);
                }
            }
        } catch (Exception ignored) {
            // 单次兜底失败不影响下一轮
        }
    }
}
