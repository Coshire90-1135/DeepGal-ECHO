/**
 * v1.1.1：EchoSettings 原生桥——打开系统通知设置页。
 *
 * 对应 Android 侧 EchoSettingsPlugin（MainActivity.onCreate 里 registerPlugin 注册）。
 * 通知权限被拒后 Capacitor 的 requestPermissions() 不再弹系统对话框，只能由原生
 * 侧把用户带到「应用通知设置」页手动开启；桌面/浏览器没有这个概念，直接静默 resolve。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'

/** EchoSettings 插件的 TS 侧接口定义（与 Java @PluginMethod 一一对应） */
const EchoSettings = registerPlugin<{ openNotificationSettings(): Promise<void> }>('EchoSettings')

/** 打开本应用的系统通知设置页；非原生平台（桌面/浏览器）直接 no-op resolve */
export const openNotificationSettings = async (): Promise<void> => {
  if (!Capacitor.isNativePlatform()) {
    return
  }
  await EchoSettings.openNotificationSettings()
}
