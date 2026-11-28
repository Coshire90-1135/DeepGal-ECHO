package com.dshf.chatbox;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * v1.2.0：EchoNotify 的持久化层。
 *
 * 为什么不用 JS 的 IndexedDB：卓易通把 App 冻结后 WebView 不再运行，到点投递时
 * 原生必须自己拿到标题/正文。JS 在前台预生成后，通过 EchoNotify.schedule 把
 * 「最小投递载荷」写进 SharedPreferences；闹钟接收器只读这里。
 *
 * 存储：
 * - plans：JSONArray，元素 {id, skillId, dateKey, title, body, at, channelId, deliveredAt?}；
 *   deliveredAt>0 表示已投递但保留一段时间给 JS 回执；
 * - guard：常驻守护开关；
 * - launch_action：冷启动点通知的载荷（consumeLaunchAction 取走即清）。
 *
 * 所有读写 synchronized；坏 JSON 一律当空数组，绝不让通知链路崩。
 */
final class EchoNotifyStore {

    private static final String PREFS = "echo_notify";
    private static final String KEY_PLANS = "plans";
    private static final String KEY_GUARD = "guard";
    private static final String KEY_LAUNCH = "launch_action";

    /** 已投递计划保留 7 天（给 JS 回执），未投递的过期计划也保留 7 天便于排查 */
    private static final long PLAN_KEEP_MS = 7L * 24 * 3600 * 1000;
    /** 冷启动载荷保留 1 天，避免长期占着 */
    private static final long LAUNCH_KEEP_MS = 24L * 3600 * 1000;

    private EchoNotifyStore() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static JSONArray parseArray(String raw) {
        try {
            return raw == null ? new JSONArray() : new JSONArray(raw);
        } catch (JSONException e) {
            return new JSONArray();
        }
    }

    static synchronized JSONArray readPlans(Context context) {
        return parseArray(prefs(context).getString(KEY_PLANS, "[]"));
    }

    private static synchronized void writePlans(Context context, JSONArray plans) {
        prefs(context).edit().putString(KEY_PLANS, plans.toString()).apply();
    }

    static synchronized JSONObject findPlan(Context context, int id) {
        JSONArray plans = readPlans(context);
        for (int i = 0; i < plans.length(); i++) {
            JSONObject plan = plans.optJSONObject(i);
            if (plan != null && plan.optInt("id") == id) {
                return plan;
            }
        }
        return null;
    }

    /** 写入/覆盖一条计划（同 id 覆盖，deliveredAt 清空） */
    static synchronized void upsertPlan(Context context, JSONObject plan) {
        JSONArray plans = readPlans(context);
        int id = plan.optInt("id");
        JSONArray next = new JSONArray();
        for (int i = 0; i < plans.length(); i++) {
            JSONObject item = plans.optJSONObject(i);
            if (item == null || item.optInt("id") == id) {
                continue;
            }
            next.put(item);
        }
        next.put(plan);
        writePlans(context, next);
    }

    static synchronized void removePlan(Context context, int id) {
        JSONArray plans = readPlans(context);
        JSONArray next = new JSONArray();
        for (int i = 0; i < plans.length(); i++) {
            JSONObject item = plans.optJSONObject(i);
            if (item == null || item.optInt("id") == id) {
                continue;
            }
            next.put(item);
        }
        writePlans(context, next);
    }

    /** 标记已投递（保留计划给 JS 回执；重复调用取更早时间） */
    static synchronized void markDelivered(Context context, int id, long at) {
        JSONObject plan = findPlan(context, id);
        if (plan == null) {
            return;
        }
        long previous = plan.optLong("deliveredAt", 0L);
        try {
            plan.put("deliveredAt", previous > 0 && previous < at ? previous : at);
        } catch (JSONException e) {
            return;
        }
        upsertPlan(context, plan);
        // upsertPlan 会保留 deliveredAt 字段（读取的是同一份 plan）
    }

    /** id → 已投递时刻（epoch ms），给 getPlans 的 delivered 回执用 */
    static synchronized JSONObject deliveredJson(Context context) {
        JSONObject out = new JSONObject();
        JSONArray plans = readPlans(context);
        for (int i = 0; i < plans.length(); i++) {
            JSONObject plan = plans.optJSONObject(i);
            if (plan == null) {
                continue;
            }
            long deliveredAt = plan.optLong("deliveredAt", 0L);
            if (deliveredAt > 0) {
                try {
                    out.put(String.valueOf(plan.optInt("id")), deliveredAt);
                } catch (JSONException ignored) {
                    // 单个 id 写不进去不影响其他
                }
            }
        }
        return out;
    }

    /** 到点未投递的计划（守护服务/开机补投用） */
    static synchronized JSONArray duePlans(Context context, long now) {
        JSONArray out = new JSONArray();
        JSONArray plans = readPlans(context);
        for (int i = 0; i < plans.length(); i++) {
            JSONObject plan = plans.optJSONObject(i);
            if (plan == null) {
                continue;
            }
            if (plan.optLong("deliveredAt", 0L) > 0) {
                continue;
            }
            if (plan.optLong("at", 0L) <= now) {
                out.put(plan);
            }
        }
        return out;
    }

    /** 清理过期计划（已投递超 7 天 / 未投递且时刻超 7 天） */
    static synchronized void prune(Context context, long now) {
        JSONArray plans = readPlans(context);
        JSONArray next = new JSONArray();
        boolean changed = false;
        for (int i = 0; i < plans.length(); i++) {
            JSONObject plan = plans.optJSONObject(i);
            if (plan == null) {
                changed = true;
                continue;
            }
            long deliveredAt = plan.optLong("deliveredAt", 0L);
            long at = plan.optLong("at", 0L);
            boolean expired = deliveredAt > 0 ? deliveredAt < now - PLAN_KEEP_MS : at < now - PLAN_KEEP_MS;
            if (expired) {
                changed = true;
                continue;
            }
            next.put(plan);
        }
        if (changed) {
            writePlans(context, next);
        }
    }

    static synchronized void setGuard(Context context, boolean enabled) {
        prefs(context).edit().putBoolean(KEY_GUARD, enabled).apply();
    }

    static synchronized boolean guardEnabled(Context context) {
        return prefs(context).getBoolean(KEY_GUARD, false);
    }

    /** 冷启动点通知载荷（同一时间只保留最后一条） */
    static synchronized void saveLaunchAction(Context context, JSONObject action) {
        try {
            JSONObject wrapper = new JSONObject();
            wrapper.put("action", action);
            wrapper.put("savedAt", System.currentTimeMillis());
            prefs(context).edit().putString(KEY_LAUNCH, wrapper.toString()).apply();
        } catch (JSONException ignored) {
            // 写不进去只影响这一次直达
        }
    }

    /** 取走冷启动载荷（只返回一次；超过 1 天丢弃） */
    static synchronized JSONObject consumeLaunchAction(Context context) {
        SharedPreferences preferences = prefs(context);
        String raw = preferences.getString(KEY_LAUNCH, null);
        if (raw == null) {
            return null;
        }
        preferences.edit().remove(KEY_LAUNCH).apply();
        try {
            JSONObject wrapper = new JSONObject(raw);
            if (System.currentTimeMillis() - wrapper.optLong("savedAt", 0L) > LAUNCH_KEEP_MS) {
                return null;
            }
            return wrapper.optJSONObject("action");
        } catch (JSONException e) {
            return null;
        }
    }
}
