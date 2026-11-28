import { create } from 'zustand'
import { resolveTextProvider, useSettings } from '../../services/settings.js'

/**
 * 设置弹窗的分组：通用设置 / 模型 / 演出 / 记忆 / 监控台 / 数据管理 / 人设（v0.1.11 七区）；
 * v1.1.0 增「通知」（仅 APK 原生环境渲染该 tab，桌面端由界面层过滤不出现）；
 * 「致谢」放最后（开源基础项目 / 灵感来源 / 协议说明）。
 */
export type SettingsSection =
  | 'general'
  | 'model'
  | 'playback'
  | 'memory'
  | 'monitor'
  | 'data'
  | 'persona'
  | 'notify'
  | 'ack'

/** 设置弹窗：侧边栏底部、没有 API Key 时的操作与 401 提示都可以打开；section 为打开时选中的分组 */
export const useSettingsDialog = create(() => ({
  open: false,
  section: 'general' as SettingsSection,
}))

export const openSettings = (section: SettingsSection) =>
  useSettingsDialog.setState({ open: true, section })

export const closeSettings = () => useSettingsDialog.setState({ open: false })

/**
 * 没有 API Key 时打开设置并选中 API Key 所在的「模型」区（v0.1.11 起 Key 输入
 * 剪贴到模型区顶部），返回是否已有 Key。
 * 仅 DeepSeek 供应商需要 Key；演示模式及其他自带 Key 的供应商直接放行。
 */
export const ensureApiKey = () => {
  const settings = useSettings.getState()
  if (settings.apiKey || resolveTextProvider(settings).kind !== 'deepseek') {
    return true
  }
  openSettings('model')
  return false
}
