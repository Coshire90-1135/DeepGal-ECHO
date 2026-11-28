import { useState } from 'react'
import {
  useSettings,
  setProviders,
  setTextProviderId,
  setApiKey,
  setSearchEngine,
  setBaiduKey,
  resolveTextProvider,
  type ProviderConfig,
  type SearchEngineSetting,
} from '../../services/settings.js'
import { CODING_PLAN_PRESETS, OPENAI_PRESETS } from '../../services/api/providers/types.js'
import { verifyProvider } from '../../services/api/providers/service.js'
import { resolveSearchRoute, verifyBaiduKey, type SearchRoute } from '../../services/websearch.js'
import { createId } from '../../utils/id.js'
import { useTranslate } from '../../i18n/index.js'
import { showToast } from '../base/toastState.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import styles from './ProviderSection.module.css'

/** 文字模型供应商配置：选用、新增（OpenAI 兼容）、编辑、删除、测试连通性 */
export const ProviderSection = () => {
  const t = useTranslate()
  const providers = useSettings((state) => state.providers)
  const activeId = useSettings((state) => state.textProviderId)
  const apiKey = useSettings((state) => state.apiKey)
  const [editing, setEditing] = useState<ProviderConfig | null>(null)
  const [editingKey, setEditingKey] = useState(false)
  /** 正在测试连通性的供应商，按钮禁用防连点 */
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const searchEngine = useSettings((state) => state.searchEngine)
  const baiduKey = useSettings((state) => state.baiduKey)
  const [testingBaidu, setTestingBaidu] = useState(false)

  /** 当前搜索路线（随设置与供应商实时变化，设置页直接看见生效路线） */
  const searchRoute = resolveSearchRoute(searchEngine, resolveTextProvider(useSettings.getState()), {
    deepseekKey: useSettings.getState().apiKey ?? '',
    baiduKey,
  })

  const save = (config: ProviderConfig) => {
    const next = providers.some((p) => p.id === config.id)
      ? providers.map((p) => (p.id === config.id ? config : p))
      : [...providers, config]
    setProviders(next)
    setEditing(null)
  }

  const remove = (id: string) => {
    const next = providers.filter((p) => p.id !== id)
    setProviders(next)
    if (activeId === id) {
      setTextProviderId('deepseek')
    }
  }

  const runTest = async (provider: ProviderConfig) => {
    setTesting((current) => ({ ...current, [provider.id]: true }))
    try {
      await verifyProvider(provider, useSettings.getState().apiKey ?? '')
      showToast({ key: 'providerTestOk' })
    } catch (error) {
      const reason = error instanceof Error ? error.message : ''
      const detail =
        reason === 'missing-key'
          ? t('providerErrMissingKey')
          : reason === 'missing-base-url'
            ? t('providerErrMissingBaseUrl')
            : reason || t('unknownError')
      showToast({ key: 'providerTestFail', params: { message: detail } })
    } finally {
      setTesting((current) => {
        const next = { ...current }
        delete next[provider.id]
        return next
      })
    }
  }

  /** Key 填写状态：deepseek 用设置里的 DeepSeek Key，openai 用各自配置里的 Key */
  const keyStatus = (provider: ProviderConfig): string | null => {
    if (provider.kind === 'demo') {
      return null
    }
    const filled = provider.kind === 'deepseek' ? !!apiKey : !!provider.apiKey
    return filled ? t('providerKeySet') : t('providerKeyMissing')
  }

  const runBaiduTest = async () => {
    setTestingBaidu(true)
    try {
      await verifyBaiduKey(baiduKey)
      showToast({ key: 'providerTestOk' })
    } catch (error) {
      const detail = error instanceof Error ? error.message : t('unknownError')
      showToast({ key: 'providerTestFail', params: { message: detail } })
    } finally {
      setTestingBaidu(false)
    }
  }

  const searchRouteLabel = (route: SearchRoute): string => {
    switch (route) {
      case 'deepseek-native':
        return t('searchRouteNative')
      case 'deepseek-proxy':
        return t('searchRouteProxy')
      case 'openrouter':
        return t('searchRouteOpenrouter')
      case 'baidu':
        return t('searchRouteBaidu')
      default:
        return ''
    }
  }

  return (
    <div className={styles.section}>
      {/* v0.1.11 整理：模型区按 API 用途三分——文字模型 / 语音多模态 / 网页搜索 */}
      <div className={styles.groupTitle}>{t('apiGroupText')}</div>
      <div className={styles.hint}>{t('providerHint')}</div>
      <div className={styles.list}>
        {providers.map((provider) => {
          const status = keyStatus(provider)
          return (
            <div
              key={provider.id}
              className={styles.row}
              role="button"
              tabIndex={0}
              aria-pressed={provider.id === activeId}
              onClick={() => setTextProviderId(provider.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  setTextProviderId(provider.id)
                }
              }}
            >
              <div className={styles.rowMain}>
                <div className={styles.rowName}>
                  <span
                    className={provider.id === activeId ? styles.dotActive : styles.dot}
                    aria-hidden
                  />
                  {provider.name || provider.id}
                </div>
                <div className={styles.rowMeta}>
                  {provider.kind === 'demo'
                    ? t('providerKindDemo')
                    : [
                        provider.kind === 'anthropic' ? t('providerKindAnthropic') : null,
                        provider.model,
                        status,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                </div>
              </div>
              <div className={styles.rowActions}>
                {provider.kind === 'deepseek' ? (
                  <Button
                    size="s"
                    variant="outlined"
                    onClick={(event) => {
                      event.stopPropagation()
                      setEditingKey(true)
                    }}
                  >
                    {t('providerEditKey')}
                  </Button>
                ) : null}
                {provider.kind === 'openai' || provider.kind === 'anthropic' ? (
                  <Button
                    size="s"
                    variant="outlined"
                    onClick={(event) => {
                      event.stopPropagation()
                      setEditing(provider)
                    }}
                  >
                    {t('providerEdit')}
                  </Button>
                ) : null}
                <Button
                  size="s"
                  variant="outlined"
                  disabled={!!testing[provider.id]}
                  onClick={(event) => {
                    event.stopPropagation()
                    void runTest(provider)
                  }}
                >
                  {t('providerTest')}
                </Button>
                {provider.kind === 'openai' || provider.kind === 'anthropic' ? (
                  <Button
                    size="s"
                    variant="dangerOutlined"
                    onClick={(event) => {
                      event.stopPropagation()
                      remove(provider.id)
                    }}
                  >
                    {t('providerDelete')}
                  </Button>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>
      <Button
        size="m"
        onClick={() =>
          setEditing({ id: createId(), kind: 'openai', name: '', baseUrl: '', apiKey: '', model: '' })
        }
      >
        {t('providerAdd')}
      </Button>

      {/* 语音与多模态：TTS/ASR 恒走 DeepSeek Key（speech.ts 未动），Key 随上方 DeepSeek 行 */}
      <div className={styles.groupTitle}>{t('apiGroupVoice')}</div>
      <div className={styles.searchBox}>
        <div className={styles.hint}>{t('apiVoiceHint')}</div>
        <div className={styles.hint}>
          {t('apiVoiceKeyStatus', {
            status: apiKey ? t('providerKeySet') : t('providerKeyMissing'),
          })}
        </div>
      </div>

      {/* 网页搜索路线（统一搜索层）：方式选择 + 百度 Key + 实时生效路线 */}
      <div className={styles.groupTitle}>{t('apiGroupSearch')}</div>
      <div className={styles.searchBox}>
        <div className={styles.searchTitle}>{t('searchSectionTitle')}</div>
        <label className={styles.field}>
          <span>{t('searchEngineLabel')}</span>
          <Select
            variant="field"
            block
            ariaLabel={t('searchEngineLabel')}
            value={searchEngine}
            options={[
              { value: 'auto', label: t('searchEngineAuto') },
              { value: 'deepseek', label: t('searchEngineDeepseek') },
              { value: 'provider', label: t('searchEngineProvider') },
              { value: 'baidu', label: t('searchEngineBaidu') },
            ]}
            onChange={(value) => setSearchEngine(value as SearchEngineSetting)}
          />
        </label>
        <label className={styles.field}>
          <span>{t('baiduKeyLabel')}</span>
          <div className={styles.keyRow}>
            <input
              type="password"
              value={baiduKey}
              onChange={(event) => setBaiduKey(event.target.value)}
              placeholder="bce-v3/ALTAK-…"
            />
            <Button
              size="m"
              variant="outlined"
              disabled={!baiduKey.trim() || testingBaidu}
              onClick={() => void runBaiduTest()}
            >
              {t('providerTest')}
            </Button>
          </div>
        </label>
        <div className={styles.hint}>
          {searchRoute === 'none'
            ? t('searchRouteUnavailable')
            : t('searchRouteActive', { route: searchRouteLabel(searchRoute) })}
        </div>
        <div className={styles.hint}>{t('baiduKeyHint')}</div>
        <div className={styles.hint}>{t('searchHint')}</div>
      </div>

      {editing ? (
        <ProviderEditor
          initial={editing}
          onCancel={() => setEditing(null)}
          onSave={(config) => {
            if (!config.baseUrl.trim() || !config.model.trim()) {
              showToast({ key: 'providerInvalid' })
              return
            }
            save(config)
          }}
        />
      ) : null}

      {editingKey ? (
        <ApiKeyEditor
          initial={apiKey ?? ''}
          onCancel={() => setEditingKey(false)}
          onSave={(value) => {
            setApiKey(value.trim() || null)
            setEditingKey(false)
          }}
        />
      ) : null}
    </div>
  )
}

/** DeepSeek API Key 编辑弹窗；清空保存即移除 Key */
const ApiKeyEditor = ({
  initial,
  onCancel,
  onSave,
}: {
  initial: string
  onCancel: () => void
  onSave: (value: string) => void
}) => {
  const t = useTranslate()
  const [value, setValue] = useState(initial)

  return (
    <Modal title={t('providerKeyEditorTitle')} onClose={onCancel}>
      <div className={styles.form}>
        <label className={styles.field}>
          <span>API Key</span>
          <input
            type="password"
            value={value}
            autoFocus
            onChange={(event) => setValue(event.target.value)}
            placeholder={t('apiKeyPlaceholder')}
          />
        </label>
        <div className={styles.formActions}>
          <Button size="m" onClick={onCancel}>
            {t('cancel')}
          </Button>
          <Button size="m" variant="primary" onClick={() => onSave(value)}>
            {t('confirm')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

const ProviderEditor = ({
  initial,
  onCancel,
  onSave,
}: {
  initial: ProviderConfig
  onCancel: () => void
  onSave: (config: ProviderConfig) => void
}) => {
  const t = useTranslate()
  const [config, setConfig] = useState<ProviderConfig>(initial)
  /* v0.2.3：两类自定义供应商——OpenAI 兼容（chat/completions）与 Anthropic 兼容
     （Messages；各厂商 Coding Plan 走这条）。预设列表随类型切换。 */
  const isAnthropic = config.kind === 'anthropic'
  const presets = isAnthropic ? CODING_PLAN_PRESETS : OPENAI_PRESETS
  /* 预设回显：按 baseUrl 匹配（忽略尾部斜杠差异）。没匹配到任何预设时回落「自定义」
     占位项——此前 value='' 落不到任何 option，浏览器把第一项（OpenRouter）顶出来显示，
     自定义供应商明明不是 OpenRouter 也被显示成 OpenRouter（v1.0.1 用户实测） */
  const preset = presets.find(
    (item) => item.baseUrl && item.baseUrl.replace(/\/$/, '') === config.baseUrl.replace(/\/$/, '')
  )
  // 兜底项必须是本列表里真实存在的 option，否则浏览器会把第一项（智谱）顶出来显示
  // ——历史上「自定义供应商被显示成 OpenRouter」就是同一类 bug（v1.0.1 实测）
  const customPresetName = isAnthropic ? '自定义（Anthropic 兼容）' : '自定义'
  const presetValue = preset?.name ?? customPresetName

  return (
    <Modal title={t('providerEditorTitle')} onClose={onCancel}>
      <div className={styles.form}>
        <label className={styles.field}>
          <span>{t('providerTypeLabel')}</span>
          <Select
            variant="field"
            block
            ariaLabel={t('providerTypeLabel')}
            value={config.kind === 'anthropic' ? 'anthropic' : 'openai'}
            options={[
              { value: 'openai', label: t('providerTypeOpenai') },
              { value: 'anthropic', label: t('providerTypeAnthropic') },
            ]}
            onChange={(value) => {
              // 切换协议类型时清空地址与模型：两套预设/端点口径不同，保留旧值最容易踩坑
              const kind = value === 'anthropic' ? 'anthropic' : 'openai'
              setConfig((current) => ({ ...current, kind, baseUrl: '', model: '' }))
            }}
          />
        </label>
        <label className={styles.field}>
          <span>{t('providerPreset')}</span>
          <Select
            variant="field"
            block
            ariaLabel={t('providerPreset')}
            value={presetValue}
            options={presets.map((item) => ({ value: item.name, label: item.name }))}
            onChange={(value) => {
              const item = presets.find((option) => option.name === value)
              if (item) {
                setConfig((current) => ({
                  ...current,
                  name: item.name === '自定义' || item.name.startsWith('自定义') ? current.name || item.name : item.name,
                  baseUrl: item.baseUrl,
                  model: item.model || current.model,
                }))
              }
            }}
          />
        </label>
        {preset?.hint ? <div className={styles.hint}>{preset.hint}</div> : null}
        {isAnthropic ? <div className={styles.hint}>{t('providerAnthropicHint')}</div> : null}
        <label className={styles.field}>
          <span>{t('providerName')}</span>
          <input
            value={config.name}
            onChange={(event) => setConfig((current) => ({ ...current, name: event.target.value }))}
            placeholder="OpenRouter"
          />
        </label>
        <label className={styles.field}>
          <span>Base URL</span>
          <input
            value={config.baseUrl}
            onChange={(event) => setConfig((current) => ({ ...current, baseUrl: event.target.value }))}
            placeholder={
              isAnthropic
                ? 'https://open.bigmodel.cn/api/anthropic'
                : 'https://openrouter.ai/api/v1'
            }
          />
        </label>
        <label className={styles.field}>
          <span>API Key</span>
          <input
            type="password"
            value={config.apiKey}
            onChange={(event) => setConfig((current) => ({ ...current, apiKey: event.target.value }))}
          />
        </label>
        <label className={styles.field}>
          <span>{t('providerModel')}</span>
          <input
            value={config.model}
            onChange={(event) => setConfig((current) => ({ ...current, model: event.target.value }))}
            placeholder={isAnthropic ? 'glm-4.6' : 'openai/gpt-4o-mini'}
          />
        </label>
        <label className={styles.field}>
          <span>{t('providerSupportsTools')}</span>
          <input
            type="checkbox"
            aria-label={t('providerSupportsTools')}
            checked={config.supportsTools !== false}
            onChange={(event) =>
              setConfig((current) => ({ ...current, supportsTools: event.target.checked }))
            }
          />
        </label>
        <div className={styles.hint}>{t('providerSupportsToolsHint')}</div>
        <div className={styles.formActions}>
          <Button size="m" onClick={onCancel}>
            {t('cancel')}
          </Button>
          <Button size="m" variant="primary" onClick={() => onSave(config)}>
            {t('confirm')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
