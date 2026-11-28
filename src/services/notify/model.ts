/**
 * v1.2.0：通知生成模型解析。
 *
 * 设置 → 通知 → 生成模型 里可单独指定供应商与模型：
 * - providerId 空串 → 跟随主聊天当前文字供应商；
 * - model 空串 → 用该供应商自己的模型名（与主聊天同口径，缺省 deepseek-flash）；
 * - 供应商 Key 复用「设置 → 模型」里的配置，通知不单独存 Key。
 */
import { resolveTextProvider, useSettings, type ProviderConfig } from '../settings.js'
import { useNotifyConfig } from './config.js'

/** 实际生效的通知供应商（已应用 model 覆盖） */
export const resolveNotifyProvider = (): ProviderConfig => {
  const settings = useSettings.getState()
  const { providerId, model } = useNotifyConfig.getState().config.model
  const base =
    (providerId ? settings.providers.find((item) => item.id === providerId) : undefined) ??
    resolveTextProvider(settings)
  const explicit = model.trim()
  return explicit ? { ...base, model: explicit } : base
}

/** 通知请求实际使用的模型名（与主聊天同口径：供应商没配模型回 deepseek-flash） */
export const notifyModelName = (provider: ProviderConfig): string =>
  provider.model.trim() || 'deepseek-flash'

/** 设置页展示用：当前生效供应商名 + 模型名 */
export const describeNotifyModel = (): { providerName: string; model: string } => {
  const provider = resolveNotifyProvider()
  return { providerName: provider.name || provider.id, model: notifyModelName(provider) }
}
