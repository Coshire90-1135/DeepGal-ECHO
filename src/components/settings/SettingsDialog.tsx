import clsx from 'clsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  IconDarkOutline16,
  IconDataOutline16,
  IconDownloadOutline16,
  IconFollowsystemOutline16,
  IconLightOutline16,
  IconLinkOutline16,
  IconPlayMediaOutline16,
  IconSettingsOutline16,
  IconThinkOutline16,
  IconUploadOutline14,
} from '../base/icons.js'
import {
  BackupError,
  clearHistory,
  exportHistory,
  importHistory,
} from '../../services/chat/backup.js'
import { useIsMobile } from '../../app/viewport.js'
import { useChatStore } from '../../services/chat/store.js'
import { downloadFile } from '../../services/download.js'
import { regionCodes, getRegionName, provinces } from '../../services/location.js'
import {
  isChineseBrowser,
  setGalAutoAdvance,
  setGalAutoClose,
  setGalAutoDelay,
  setGalAutoRead,
  setGalAutoSend,
  setGalCps,
  setGalgameView,
  setGalTestMode,
  setGalThinkSeconds,
  setGalTypewriter,
  setLocale,
  setSendCurrentDate,
  setSkipSplash,
  setThinking,
  setThinkingParams,
  setUploadSpriteOnFirst,
  setUserName,
  setUserBirthday,
  setLocation,
  setThemePreference,
  setTtsVoice,
  useSettings,
  type ThemePreference,
} from '../../services/settings.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { ApiKeyConfirm, ApiKeyField, useApiKeyEditor } from './ApiKeyField.js'
import { isValidThinkingParams } from '../../services/api/providers/types.js'
import { isValidBirthday } from '../../utils/birthday.js'
import { closeSettings, useSettingsDialog, type SettingsSection } from './settingsDialogState.js'
import { openMobileSim } from '../mobileSim/mobileSimState.js'
import { MonitorSection } from './MonitorSection.js'
import { MemorySection } from './MemorySection.js'
import { PersonaSection } from './PersonaSection.js'
import { ProviderSection } from './ProviderSection.js'
import { ImageGenSection } from './ImageGenSection.js'
import { NotifySection } from './NotifySection.js'
import { AckSection } from './AckSection.js'
import { ConfigBackupCell } from './ConfigBackupCell.js'
import { AdvancedGroup } from './AdvancedGroup.js'
import { initPersonas } from '../../services/persona/service.js'
import { isNativePlatform } from '../../services/notify/index.js'
import styles from './Settings.module.css'

/**
 * 设置弹窗：分「通用设置」（主题、语言、朗读音色、位置）、「数据管理」（API Key、导入、导出、删除）与「人设」。
 * 桌面端为居中弹窗、左侧导航；移动端为底部弹层、导航横排在内容上方
 */
export const SettingsDialog = () => {
  const open = useSettingsDialog((state) => state.open)
  // 人设列表从 IndexedDB 载入；幂等，内部有 ready 守卫
  useEffect(() => {
    void initPersonas()
  }, [])
  return open ? <SettingsContent /> : null
}

const sections: { value: SettingsSection; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'general',
    label: 'settingDialogAsideGeneralOptionLabel',
    icon: <IconSettingsOutline16 />,
  },
  { value: 'model', label: 'settingDialogAsideModelOptionLabel', icon: <IconDataOutline16 /> },
  /* v0.1.11：演出独立成区（Gal 演出卡从通用搬出）、记忆独立成区（权重记忆系统） */
  {
    value: 'playback',
    label: 'settingDialogAsidePlaybackOptionLabel',
    icon: <IconPlayMediaOutline16 />,
  },
  {
    value: 'memory',
    label: 'settingDialogAsideMemoryOptionLabel',
    icon: <IconThinkOutline16 />,
  },
  {
    value: 'monitor',
    label: 'settingDialogAsideMonitorOptionLabel',
    icon: <IconDataOutline16 />,
  },
  { value: 'data', label: 'settingDialogAsideDataOptionLabel', icon: <IconDataOutline16 /> },
  {
    value: 'persona',
    label: 'settingDialogAsidePersonaOptionLabel',
    icon: <IconPlayMediaOutline16 />,
  },
  /* v1.1.0：通知（APK 端定时消息）；tab 仅原生平台渲染，桌面端在导航处整体过滤 */
  {
    value: 'notify',
    label: 'settingDialogAsideNotifyOptionLabel',
    icon: <IconPlayMediaOutline16 />,
  },
  /* 致谢：开源基础项目 / 灵感来源 / 协议说明（导航最后一项） */
  {
    value: 'ack',
    label: 'settingDialogAsideAckOptionLabel',
    icon: <IconLinkOutline16 />,
  },
]

const SettingsContent = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  /* v1.1.1：四项开关收进通用区高级折叠、跳过开场动画留常用区——开关状态
     直接挂在弹窗内容组件上（勾选行渲染在下方 JSX 里） */
  const thinking = useSettings((state) => state.thinking)
  const sendCurrentDate = useSettings((state) => state.sendCurrentDate)
  const uploadSpriteOnFirst = useSettings((state) => state.uploadSpriteOnFirst)
  const skipSplash = useSettings((state) => state.skipSplash)
  // v1.1.0：通知 tab 仅 APK 原生环境出现；桌面端连入口都不渲染（sections 是全量常量，渲染处过滤）
  const nativePlatform = isNativePlatform()
  // 打开时按调用方指定的分组选中，之后在弹窗内切换
  const [section, setSection] = useState(() => useSettingsDialog.getState().section)
  // 切换分组不丢失正在输入的 API Key 与导入状态
  const apiKeyEditor = useApiKeyEditor()
  const historyImport = useHistoryImport()
  const historyDelete = useHistoryDelete()
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const historyBusy = historyImport.busy || historyDelete.busy || replacingHistory
  return (
    <>
      <Modal
        title={t('settings')}
        closable
        className={styles.dialog}
        mainClassName={styles.dialogMain}
        onClose={() => {
          if (!historyDelete.busy) {
            closeSettings()
          }
        }}
      >
        <div role="tablist" className={styles.navigation}>
          {sections
            .filter((item) => item.value !== 'notify' || nativePlatform)
            .map((item) => (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={section === item.value}
                className={clsx(styles.navItem, section === item.value && styles.navItemActive)}
                onClick={() => setSection(item.value)}
              >
                {item.icon}
                {t(item.label)}
              </button>
            ))}
        </div>
        <div role="tabpanel" className={styles.content} key={section}>
          {section === 'general' ? (
            <>
              <ThemeSetting />
              <LocaleSetting />
              <UserNameSetting />
              {/* v1.1.0：用户生日（通用设置字段，本任务只做字段；通知 skill 另行接入） */}
              <UserBirthdaySetting />
              {/* v1.1.1：舞台视图/TTS 语音/定位回到常用展示（原在高级折叠组里） */}
              <GalgameViewSetting />
              <TtsVoiceSetting />
              <LocationSetting />
              {/* v0.1.12：跳过开场动画——v1.1.1 其余四项开关收进高级折叠后，它仍留常用区 */}
              <ToggleSetting
                label={t('settingsSkipSplash')}
                description={t('settingsSkipSplashHint')}
                checked={skipSplash}
                onChange={setSkipSplash}
              />
              {/* v1.1.1：手机端模拟入口回归——应用内全屏浮层（web 专属；APK 原生、iframe 嵌套时不出现） */}
              <MobileSimEntry />
              {/* v1.0.2：次要设置收进「高级设置」折叠（默认收起，弹窗重开复位）；
                  v1.1.1：深度思考/思考参数/上传当前日期/首话立绘四项收进本折叠组 */}
              <AdvancedGroup>
                {/* v1.0.1：深度思考开关进设置——原版输入框的开关是全局同一个 settings.thinking，
                    舞台/原版都吃它；各家协议口径见 providers/types.ts 的 autoThinkingParamsFor */}
                <ToggleSetting
                  label={t('thinkingSwitch')}
                  description={t('settingsThinkingHint')}
                  checked={thinking}
                  onChange={setThinking}
                />
                <ThinkingParamsSetting />
                <ToggleSetting
                  label={t('settingsSendCurrentDate')}
                  description={t('settingsSendCurrentDateHint')}
                  checked={sendCurrentDate}
                  onChange={setSendCurrentDate}
                />
                <ToggleSetting
                  label={t('settingsUploadSpriteOnFirst')}
                  description={t('settingsUploadSpriteOnFirstHint')}
                  checked={uploadSpriteOnFirst}
                  onChange={setUploadSpriteOnFirst}
                />
              </AdvancedGroup>
            </>
          ) : section === 'model' ? (
            /* v0.1.11 整理：「输入 API Key 开始使用」从数据管理剪贴到模型区顶部，
               与供应商/语音/搜索 API 同区管理 */
            <>
              <ApiKeyField editor={apiKeyEditor} />
              <ProviderSection />
              {/* v1.1.1：生图渠道（测试版）恢复成普通 cell（v1.0.2 曾收进高级折叠）；
                  模型区不再有折叠组 */}
              <ImageGenSection />
              {isMobile ? <ApiKeyConfirm editor={apiKeyEditor} /> : null}
            </>
          ) : section === 'playback' ? (
            /* v0.1.11：Gal 演出卡独立成区（打字机/停顿/自动推进/自动收框/点选自动发送） */
            <GalPlaybackSetting />
          ) : section === 'memory' ? (
            /* v0.1.11：权重记忆系统（老插件 preview.5 全量搬入） */
            <MemorySection />
          ) : section === 'monitor' ? (
            <MonitorSection />
          ) : section === 'persona' ? (
            <PersonaSection />
          ) : section === 'notify' ? (
            /* v1.1.0：定时通知（APK 端；桌面端 tab 不出现，分支自然不可达） */
            <NotifySection />
          ) : section === 'ack' ? (
            /* 致谢：开源基础项目 / 灵感来源 / 协议说明 */
            <AckSection />
          ) : (
            <>
              {/* v0.2.5：一键导入/导出全部配置（设置/供应商 Key/提示词/人设/记忆） */}
              <ConfigBackupCell />
              <ImportHistory historyImport={historyImport} disabled={historyBusy} />
              <ExportHistory disabled={historyBusy} />
              <SettingCell
                label={t('deleteAllSessions')}
                status={null}
                action={
                  <Button
                    variant="dangerOutlined"
                    size="m"
                    className={styles.cellButton}
                    disabled={historyBusy}
                    onClick={historyDelete.open}
                  >
                    {t('delete')}
                  </Button>
                }
              />
            </>
          )}
        </div>
      </Modal>
      {historyImport.file ? <ImportConfirm historyImport={historyImport} /> : null}
      {historyDelete.opened ? <DeleteAllConfirm historyDelete={historyDelete} /> : null}
    </>
  )
}

/** 删除确认保留在设置之上；失败可重试，成功只关闭确认弹窗。 */
const DeleteAllConfirm = ({
  historyDelete,
}: {
  historyDelete: ReturnType<typeof useHistoryDelete>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('deleteAllSessionsModalTitle')}
      className={styles.deleteConfirm}
      onClose={historyDelete.cancel}
      footer={
        <div className={styles.deleteActions} aria-busy={historyDelete.busy}>
          <Button
            variant="outlined"
            autoFocus
            disabled={historyDelete.busy}
            onClick={historyDelete.cancel}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={historyDelete.busy}
            onClick={() => void historyDelete.confirm()}
          >
            {t(historyDelete.busy ? 'historyDeleting' : 'deleteAllSessions')}
          </Button>
        </div>
      }
    >
      {t('deleteAllSessionsModalDescription')}
    </Modal>
  )
}

const useHistoryDelete = () => {
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const deleting = useRef(false)

  const confirm = async () => {
    if (deleting.current) {
      return
    }
    deleting.current = true
    setBusy(true)
    try {
      await clearHistory()
      setOpened(false)
      showToast({ key: 'historyDeleted' })
    } catch {
      showToast({ key: 'historyDeleteFailed', type: 'error' })
    } finally {
      deleting.current = false
      setBusy(false)
    }
  }

  return {
    opened,
    busy,
    open: () => setOpened(true),
    cancel: () => {
      if (!deleting.current) {
        setOpened(false)
      }
    },
    confirm,
  }
}

/** v0.1.11：用户的称呼——开机 Splash 问候用它，并注入 system prompt 让模型记住怎么称呼你 */
const UserNameSetting = () => {
  const t = useTranslate()
  const userName = useSettings((state) => state.userName)
  // 本地草稿：受控值删空瞬间会被 setUserName('') 回填的默认名顶回去，改为失焦/回车才提交
  const [draft, setDraft] = useState(userName)
  useEffect(() => {
    setDraft(userName)
  }, [userName])
  const commit = () => {
    if (draft !== userName) {
      setUserName(draft)
    }
  }
  return (
    <SettingCell
      label={t('settingsUserName')}
      status={null}
      action={
        <input
          className={styles.userNameInput}
          value={draft}
          maxLength={20}
          placeholder={t('settingsUserNamePlaceholder')}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              commit()
            }
          }}
        />
      }
    />
  )
}

/** v1.1.0：用户生日（MM-DD）——通用设置字段（生日通知等功能读取）；即改即存，非法/空=未设置 */
const UserBirthdaySetting = () => {
  const t = useTranslate()
  const userBirthday = useSettings((state) => state.userBirthday)
  // 本地草稿：失焦/回车才提交，避免逐键校验把输入中的半截文本顶回去
  const [draft, setDraft] = useState(userBirthday)
  useEffect(() => {
    setDraft(userBirthday)
  }, [userBirthday])
  const commit = () => {
    const value = draft.trim()
    if (value === userBirthday) {
      return
    }
    // 空串=清除；非法非空不落盘，提示后回填已保存值
    if (value && !isValidBirthday(value)) {
      showToast({ key: 'settingsUserBirthdayInvalid', type: 'error' })
      setDraft(userBirthday)
      return
    }
    setUserBirthday(value)
  }
  return (
    <SettingCell
      label={t('settingsUserBirthday')}
      status={null}
      action={
        <input
          className={styles.userNameInput}
          value={draft}
          maxLength={5}
          placeholder={t('settingsUserBirthdayPlaceholder')}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              commit()
            }
          }}
        />
      }
    />
  )
}

/** 手机端模拟只在 web 页面出现（Electron 走内嵌 localhost，同样可用）；APK 原生与被 iframe 嵌套时不渲染入口 */
const isWebPage = () =>
  (location.protocol === 'http:' || location.protocol === 'https:') &&
  !isNativePlatform() &&
  window.self === window.top

/** 手机端模拟入口：打开应用内浮层（iframe 加载应用自身的手机布局视口） */
const MobileSimEntry = () => {
  const t = useTranslate()
  if (!isWebPage()) {
    return null
  }
  return (
    <SettingCell
      label={t('mobileSimEntry')}
      status={null}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          data-mobile-sim-entry=""
          onClick={openMobileSim}
        >
          {t('mobileSimOpen')}
        </Button>
      }
    />
  )
}

/** 通用开关行：右侧原生 checkbox，与 Gal 演出卡同款 accent 色 */
const ToggleSetting = ({
  label,
  description,
  checked,
  onChange,
}: {
  label: string
  description: string
  checked: boolean
  onChange: (value: boolean) => void
}) => (
  <SettingCell
    label={label}
    description={description}
    status={null}
    action={
      <input
        type="checkbox"
        className={styles.galCheck}
        checked={checked}
        aria-label={label}
        onChange={(event) => onChange(event.target.checked)}
      />
    }
  />
)

/**
 * 深度思考参数（高级）：JSON 合并覆盖按供应商自动发送的参数。
 * 自动映射只覆盖能可靠识别的 host（见 providers/types.ts），自建 vLLM/Ollama、
 * 中转代理等认不出的供应商就在这里补字段；留空 = 全自动。
 * 受控输入删空瞬间会被旧值回填顶回去，沿用「你的称呼」的失焦/回车提交口径。
 */
const ThinkingParamsSetting = () => {
  const t = useTranslate()
  const params = useSettings((state) => state.thinkingParams)
  const [draft, setDraft] = useState(params)
  const [invalid, setInvalid] = useState(false)
  useEffect(() => {
    setDraft(params)
    setInvalid(false)
  }, [params])
  const commit = () => {
    const next = draft.trim()
    if (!isValidThinkingParams(next)) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    if (next !== params) {
      setThinkingParams(next)
    }
  }
  return (
    <SettingCell
      label={t('settingsThinkingParams')}
      description={t('settingsThinkingParamsHint')}
      status={invalid ? { key: 'settingsThinkingParamsInvalid', error: true } : null}
      action={
        <input
          className={styles.userNameInput}
          style={{ width: 260, textAlign: 'left' }}
          value={draft}
          placeholder='{"enable_thinking": false}'
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              commit()
            }
          }}
        />
      }
    />
  )
}

const LocationSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const location = useSettings((state) => state.location)
  const province =
    location?.region === 'CN'
      ? provinces.find((item) => item.code === location.province)
      : undefined

  return (
    <SettingCell
      label={t('settingsLocation')}
      status={null}
      className={styles.locationCell}
      action={
        <div className={styles.locationSelectors}>
          {isChineseBrowser() ? (
            <>
              <Select
                ariaLabel={t('settingsLocationProvince')}
                className={styles.provinceSelect}
                value={province?.code ?? ''}
                placeholder={t('settingsLocationProvince')}
                options={provinces.map((item) => ({ value: item.code, label: item.name }))}
                onChange={(value) => {
                  if (value !== province?.code) {
                    setLocation({ region: 'CN', province: value })
                  }
                }}
              />
              <Select
                ariaLabel={t('settingsLocationCity')}
                className={styles.citySelect}
                value={province ? (location?.city ?? '') : ''}
                disabled={!province?.cities.length}
                placeholder={t('settingsLocationCity')}
                options={
                  province?.cities.map((item) => ({ value: item.code, label: item.name })) ?? []
                }
                onChange={(value) => {
                  if (province) {
                    setLocation({ region: 'CN', province: province.code, city: value })
                  }
                }}
              />
            </>
          ) : (
            <Select
              ariaLabel={t('settingsLocationRegion')}
              className={styles.regionSelect}
              value={location?.region ?? ''}
              placeholder={t('settingsLocationRegion')}
              options={regionCodes
                .map((code) => ({ value: code, label: getRegionName(code, locale) }))
                .sort((a, b) => a.label.localeCompare(b.label, locale))}
              onChange={(value) => setLocation({ region: value })}
            />
          )}
        </div>
      }
    />
  )
}

const LocaleSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return (
    <SettingCell
      label={t('settingsLocalePreference')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsLocalePreference')}
          value={locale}
          options={[
            { value: 'zh-CN', label: t('settingsLocaleZhCN'), lang: 'zh-CN' },
            { value: 'en-US', label: t('settingsLocaleEnUS'), lang: 'en' },
          ]}
          onChange={setLocale}
        />
      }
    />
  )
}

/** 朗读音色：stella（海星，女声）/ tide（暗潮，男声） */
/** Galgame 舞台视图开关：关掉就是原版聊天界面 */
const GalgameViewSetting = () => {
  const t = useTranslate()
  const galgameView = useSettings((state) => state.galgameView)
  return (
    <SettingCell
      label={t('settingsGalgameView')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsGalgameView')}
          value={galgameView ? 'on' : 'off'}
          options={[
            { value: 'on', label: t('settingsGalgameViewOn') },
            { value: 'off', label: t('settingsGalgameViewOff') },
          ]}
          onChange={(value) => setGalgameView(value === 'on')}
        />
      }
    />
  )
}

/** 舞台测试模式开关（v1.0.1）：与舞台 ⋯ 菜单双入口共用 settings.galTestMode */
const GalTestModeSetting = () => {
  const t = useTranslate()
  const galTestMode = useSettings((state) => state.galTestMode)
  return (
    <SettingCell
      label={t('settingsGalTestMode')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsGalTestMode')}
          value={galTestMode ? 'on' : 'off'}
          options={[
            { value: 'on', label: t('settingsGalTestModeOn') },
            { value: 'off', label: t('settingsGalTestModeOff') },
          ]}
          onChange={(value) => setGalTestMode(value === 'on')}
        />
      }
    />
  )
}

/**
 * Gal 演出：打字机/打字速度/推进停顿/自动推进/自动收框/点选自动发送（老插件「演出」卡同款）。
 * v1.0.2：拆常用/高级——常用=打字速度/打字机/自动推进；高级折叠=推进停顿/
 * 自动收框/点选自动发送/思考计时/自动朗读。
 */
const GalPlaybackSetting = () => {
  const t = useTranslate()
  const galCps = useSettings((state) => state.galCps)
  const galTypewriter = useSettings((state) => state.galTypewriter)
  const galAutoDelay = useSettings((state) => state.galAutoDelay)
  const galAutoAdvance = useSettings((state) => state.galAutoAdvance)
  const galAutoClose = useSettings((state) => state.galAutoClose)
  const galAutoSend = useSettings((state) => state.galAutoSend)
  const galAutoRead = useSettings((state) => state.galAutoRead)
  const hasApiKey = useSettings((state) => !!state.apiKey)
  const galThinkSeconds = useSettings((state) => state.galThinkSeconds)
  /** 演出勾选行：复用同一份 checkbox 行结构（常用/高级两处共用） */
  const galCheckRow = (key: TranslationKey, value: boolean, setter: (next: boolean) => void) => (
    <label className={styles.galCheckRow}>
      <input
        type="checkbox"
        className={styles.galCheck}
        checked={value}
        onChange={(event) => setter(event.target.checked)}
      />
      <span>{t(key)}</span>
    </label>
  )
  return (
    <div className={styles.galPlaybackWrap}>
      <div className={styles.galPlayback}>
        <div className={styles.galPlaybackTitle}>{t('settingsGalPlayback')}</div>
        <label className={styles.galSliderRow}>
          <span className={styles.galSliderLabel}>{t('settingsGalCps')}</span>
          <input
            className={styles.galSlider}
            type="range"
            min={8}
            max={80}
            step={1}
            value={galCps}
            onChange={(event) => setGalCps(Number(event.target.value))}
          />
          <span className={styles.galSliderVal}>
            {galCps} {t('settingsGalCpsUnit')}
          </span>
        </label>
        {galCheckRow('settingsGalTypewriter', galTypewriter, setGalTypewriter)}
        {galCheckRow('settingsGalAutoAdvance', galAutoAdvance, setGalAutoAdvance)}
      </div>
      <AdvancedGroup>
        <label className={styles.galSliderRow}>
          <span className={styles.galSliderLabel}>{t('settingsGalAutoDelay')}</span>
          <input
            className={styles.galSlider}
            type="range"
            min={0}
            max={3000}
            step={40}
            value={galAutoDelay}
            onChange={(event) => setGalAutoDelay(Number(event.target.value))}
          />
          <span className={styles.galSliderVal}>{galAutoDelay} ms</span>
        </label>
        {galCheckRow('settingsGalAutoClose', galAutoClose, setGalAutoClose)}
        {galCheckRow('settingsGalAutoSend', galAutoSend, setGalAutoSend)}
        {galCheckRow('settingsGalThinkSeconds', galThinkSeconds, setGalThinkSeconds)}
        {/* v0.2.5 自动朗读：逐句 TTS，念完才推进下一句；没有 DeepSeek Key 时不生效 */}
        {galCheckRow('settingsGalAutoRead', galAutoRead, setGalAutoRead)}
        <div className={styles.description}>
          {t('settingsGalAutoReadHint')}
          {galAutoRead && !hasApiKey ? `（${t('providerKeyMissing')}）` : null}
        </div>
        {/* v1.1.1：舞台测试模式开关从通用区挪到演出区高级折叠末尾（⋯ 菜单仍可用，双处同步） */}
        <GalTestModeSetting />
      </AdvancedGroup>
    </div>
  )
}

const TtsVoiceSetting = () => {
  const t = useTranslate()
  const ttsVoice = useSettings((state) => state.ttsVoice)
  return (
    <SettingCell
      label={t('settingsTtsVoice')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsTtsVoice')}
          value={ttsVoice}
          options={[
            { value: 'stella', label: t('settingsTtsVoiceStella') },
            { value: 'tide', label: t('settingsTtsVoiceTide') },
          ]}
          onChange={setTtsVoice}
        />
      }
    />
  )
}

/** 覆盖导入的二次确认，叠在设置弹窗上 */
const ImportConfirm = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('historyImportConfirmTitle')}
      className={styles.importConfirm}
      onClose={historyImport.cancel}
      footer={
        <>
          <Button variant="outlined" size="m" autoFocus onClick={historyImport.cancel}>
            {t('cancel')}
          </Button>
          <Button variant="dangerOutlined" size="m" onClick={() => void historyImport.confirm()}>
            {t('historyImportConfirm')}
          </Button>
        </>
      }
    >
      <div className={styles.importConfirmText}>{t('historyImportConfirmDescription')}</div>
    </Modal>
  )
}

const themeOptions: { value: ThemePreference; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'light',
    label: 'avatarMenuSettingsDialogThemeSelectLightOption',
    icon: <IconLightOutline16 />,
  },
  {
    value: 'dark',
    label: 'avatarMenuSettingsDialogThemeSelectDarkOption',
    icon: <IconDarkOutline16 />,
  },
  {
    value: 'system',
    label: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    icon: <IconFollowsystemOutline16 />,
  },
]

/**
 * 主题项：标题下方浅色 / 深色 / 跟随系统三个选块。
 * 与下方语言选项连续排列。
 */
const ThemeSetting = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)
  const label = t('avatarMenuSettingsDialogThemeItemLabel')
  return (
    <div className={styles.theme}>
      {label}
      <div role="radiogroup" aria-label={label} className={styles.themeOptions}>
        {themeOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={themePreference === option.value}
            className={clsx(
              styles.themeOption,
              themePreference === option.value && styles.themeOptionSelected
            )}
            onClick={() => setThemePreference(option.value)}
          >
            {option.icon}
            {t(option.label)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** `reason` 为失败原因的文案 key，展示时按当前语言翻译后填入 `message` 参数。 */
type Status = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

/** 导出失败附带原因：预期的错误用对应文案作原因，其他错误用错误信息。 */
const errorStatus = (key: TranslationKey, error: unknown): Status => ({
  key,
  ...(error instanceof BackupError
    ? { reason: error.key }
    : { params: { message: error instanceof Error ? error.message : String(error) } }),
  error: true,
})

const SettingCell = ({
  label,
  description,
  status,
  action,
  className,
}: {
  label: string
  description?: string
  status: Status
  action: ReactNode
  className?: string
}) => {
  const t = useTranslate()
  return (
    <div className={clsx(styles.cell, styles.row, className)}>
      <div className={styles.text}>
        <div className={styles.label}>{label}</div>
        {status || description ? (
          <div className={clsx(styles.description, status?.error && styles.error)}>
            {status
              ? t(status.key, status.reason ? { message: t(status.reason) } : status.params)
              : description}
          </div>
        ) : null}
      </div>
      {action}
    </div>
  )
}

/** 选文件后先提示覆盖；确认后才检查文件并执行导入，任何错误都提示导入失败。 */
const useHistoryImport = () => {
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)
  const importing = useRef(false)

  const confirm = async () => {
    if (!file || importing.current) {
      return
    }
    importing.current = true
    setFile(null)
    setBusy(true)
    setStatus(null)
    try {
      const count = await importHistory(file)
      setStatus({ key: count === 1 ? 'historyImportedOne' : 'historyImported', params: { count } })
    } catch {
      setStatus({ key: 'historyImportFailed', error: true })
    } finally {
      importing.current = false
      setBusy(false)
    }
  }

  return { file, busy, status, select: setFile, cancel: () => setFile(null), confirm }
}

/** 导入 = 覆盖：用选中文件替换本地全部会话与附件。 */
const ImportHistory = ({
  historyImport,
  disabled,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  disabled: boolean
}) => {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)

  return (
    <SettingCell
      label={t('historyImport')}
      description={t('historyImportDescription')}
      status={historyImport.status}
      action={
        <>
          <Button
            variant="outlined"
            size="m"
            className={clsx(styles.cellButton, styles.uploadButton)}
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            <IconUploadOutline14 />
            {t('upload')}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                historyImport.select(file)
              }
            }}
          />
        </>
      }
    />
  )
}

/** 将全部会话及图片导出为 ZIP 文件并下载 */
const ExportHistory = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const empty = useChatStore((state) => state.sessions.length === 0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const onExport = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const { name, blob } = await exportHistory()
      downloadFile(name, blob)
    } catch (error) {
      setStatus(errorStatus('historyExportFailed', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCell
      label={t('exportAllLabel')}
      description={t('historyExportDescription')}
      status={status}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={disabled || busy || empty}
          onClick={() => void onExport()}
        >
          <IconDownloadOutline16 />
          {t('exportAllDownload')}
        </Button>
      }
    />
  )
}
