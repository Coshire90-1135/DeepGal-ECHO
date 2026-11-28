import {
  IMAGE_GEN_SIZES,
  setImageGenApiKey,
  setImageGenBaseUrl,
  setImageGenEnabled,
  setImageGenModel,
  setImageGenProtocol,
  setImageGenSize,
  setImageAutoGenerate,
  setImageToolMode,
  useSettings,
  type ImageGenProtocol,
  type ImageGenSize,
  type ImageToolMode,
} from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'
import { Select } from '../base/Select.js'
import providerStyles from './ProviderSection.module.css'
import { isMosiBase } from '../../services/api/imageGen.js'

/**
 * 生图渠道（测试版）设置卡：模型区（ProviderSection 之后）追加——
 * enabled 开关 + Base URL + API Key + 模型 + 尺寸下拉 + 协议下拉。
 * 风格对齐供应商卡（复用 ProviderSection 的 section/field/hint 样式）。
 * 只有 enabled 且 baseUrl/model 非空时，Gal 人设协议才注入「生图协议」段。
 */
export const ImageGenSection = () => {
  const t = useTranslate()
  const enabled = useSettings((state) => state.imageGenEnabled)
  const baseUrl = useSettings((state) => state.imageGenBaseUrl)
  const apiKey = useSettings((state) => state.imageGenApiKey)
  const model = useSettings((state) => state.imageGenModel)
  const size = useSettings((state) => state.imageGenSize)
  const protocol = useSettings((state) => state.imageGenProtocol)
  const toolMode = useSettings((state) => state.imageToolMode)
  const autoGenerate = useSettings((state) => state.imageAutoGenerate)
  const sizeLabel = (value: ImageGenSize): string => {
    switch (value) {
      case '1024x1024':
        return t('settingsImageGenSizeSquare')
      case '1024x1536':
        return t('settingsImageGenSizePortrait')
      case '1536x1024':
        return t('settingsImageGenSizeLandscape')
      default:
        return t('settingsImageGenSizeAuto')
    }
  }
  const protocolLabel = (value: ImageGenProtocol): string => {
    switch (value) {
      case 'images':
        return t('settingsImageGenProtocolImages')
      case 'responses':
        return t('settingsImageGenProtocolResponses')
      default:
        return t('settingsImageGenProtocolAuto')
    }
  }
  const toolModeLabel = (value: ImageToolMode): string => {
    switch (value) {
      case 'tool':
        return t('settingsImageGenToolModeTool')
      case 'tag':
        return t('settingsImageGenToolModeTag')
      default:
        return t('settingsImageGenToolModeAuto')
    }
  }
  return (
    <div className={providerStyles.section}>
      <div className={providerStyles.groupTitle}>{t('settingsImageGenTitle')}</div>
      <div className={providerStyles.hint}>{t('settingsImageGenHint')}</div>
      <label className={providerStyles.field}>
        <span>{t('settingsImageGenEnable')}</span>
        <input
          type="checkbox"
          aria-label={t('settingsImageGenEnable')}
          checked={enabled}
          onChange={(event) => setImageGenEnabled(event.target.checked)}
        />
      </label>
      {enabled ? (
        <>
          <label className={providerStyles.field}>
            <span>Base URL</span>
            <input
              value={baseUrl}
              onChange={(event) => setImageGenBaseUrl(event.target.value)}
              placeholder="https://api.example.com/v1"
            />
          </label>
          <label className={providerStyles.field}>
            <span>API Key</span>
            <input
              type="password"
              value={apiKey}
              onChange={(event) => setImageGenApiKey(event.target.value)}
            />
          </label>
          <label className={providerStyles.field}>
            <span>{t('settingsImageGenModel')}</span>
            <input
              value={model}
              onChange={(event) => setImageGenModel(event.target.value)}
              placeholder="gpt-image-1"
            />
          </label>
          <label className={providerStyles.field}>
            <span>{t('settingsImageGenSize')}</span>
            <Select
              variant="field"
              block
              ariaLabel={t('settingsImageGenSize')}
              value={size}
              options={IMAGE_GEN_SIZES.map((value) => ({ value, label: sizeLabel(value) }))}
              onChange={(value) => setImageGenSize(value as ImageGenSize)}
            />
          </label>
          <label className={providerStyles.field}>
            <span>{t('settingsImageGenProtocol')}</span>
            <Select
              variant="field"
              block
              ariaLabel={t('settingsImageGenProtocol')}
              value={protocol}
              options={(['auto', 'images', 'responses'] as ImageGenProtocol[]).map((value) => ({
                value,
                label: protocolLabel(value),
              }))}
              onChange={(value) => setImageGenProtocol(value as ImageGenProtocol)}
            />
          </label>
          <label className={providerStyles.field}>
            <span>{t('settingsImageGenToolMode')}</span>
            <Select
              variant="field"
              block
              ariaLabel={t('settingsImageGenToolMode')}
              value={toolMode}
              options={(['auto', 'tool', 'tag'] as ImageToolMode[]).map((value) => ({
                value,
                label: toolModeLabel(value),
              }))}
              onChange={(value) => setImageToolMode(value as ImageToolMode)}
            />
          </label>
          <label className={providerStyles.field}>
            <span>{t('settingsImageGenAutoGenerate')}</span>
            <input
              type="checkbox"
              aria-label={t('settingsImageGenAutoGenerate')}
              checked={autoGenerate}
              onChange={(event) => setImageAutoGenerate(event.target.checked)}
            />
          </label>
          <div className={providerStyles.hint}>{t('settingsImageGenAutoGenerateHint')}</div>
          <div className={providerStyles.hint}>{t('settingsImageGenReferenceHint')}</div>
          {isMosiBase(baseUrl) ? (
            <div className={providerStyles.hint}>{t('settingsImageGenMosiHint')}</div>
          ) : null}
          <div className={providerStyles.hint}>{t('settingsImageGenApkHint')}</div>
          <div className={providerStyles.hint}>
            {baseUrl.trim() && model.trim()
              ? t('settingsImageGenReady')
              : t('settingsImageGenIncomplete')}
          </div>
        </>
      ) : null}
    </div>
  )
}
