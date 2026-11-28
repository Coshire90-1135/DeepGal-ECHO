package com.dshf.chatbox;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import org.json.JSONObject;

/**
 * v1.2.0：通知闹钟接收器——到点由系统唤醒，直接 post 预生成正文。
 *
 * 这是「关闭 App / 卓易通冻结 WebView 后仍能收到通知」的关键：接收器不碰 JS，
 * 只读 EchoNotifyStore 里的计划，调 EchoNotifyAlarms.post 弹通知。
 */
public class EchoNotifyAlarmReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) {
            return;
        }
        int id = intent.getIntExtra("plan_id", 0);
        if (id <= 0) {
            return;
        }
        JSONObject plan = EchoNotifyStore.findPlan(context, id);
        if (plan == null) {
            return;
        }
        EchoNotifyAlarms.post(context, plan);
    }
}
