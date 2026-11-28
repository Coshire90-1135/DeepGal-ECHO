package com.dshf.chatbox;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * v1.2.0：开机后恢复通知排程（闹钟在重启后全部丢失）。
 * 只重排未来计划；错过点交给 JS 回前台补投，避免开机瞬间刷一堆旧通知。
 */
public class EchoNotifyBootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !"android.intent.action.QUICKBOOT_POWERON".equals(action)) {
            return;
        }
        EchoNotifyAlarms.ensureChannels(context);
        EchoNotifyStore.prune(context, System.currentTimeMillis());
        EchoNotifyAlarms.rescheduleAll(context);
        if (EchoNotifyStore.guardEnabled(context)) {
            try {
                EchoNotifyGuardService.start(context);
            } catch (Exception ignored) {
                // Android 14+ 后台启动前台服务可能被拒：用户下次打开 App 时再拉起
            }
        }
    }
}
