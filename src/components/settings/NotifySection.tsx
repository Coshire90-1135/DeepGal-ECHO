import { useCallback, useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  cleanupExpired,
  countRecords,
  CUSTOM_SKILL_MAX,
  describeNotifyModel,
  ensureLoaded,
  isNativePlatform,
  newCustomSkill,
  NOTIFY_CHANNEL_ID,
  NOTIFY_SKILL_IDS,
  notifyNowDate,
  notifyRuntime,
  notifyTodayKey,
  openCenter,
  PREGEN_LEAD_OPTIONS,
  removeCustomSkill,
  rescheduleAll,
  RETENTION_DAY_OPTIONS,
  runSkill,
  setNotifyBehavior,
  setNotifyModel,
  setSkillConfig,
  upsertCustomSkill,
  useNotifyConfig,
  type CustomSkill,
  type NotifyCapabilities,
  type SkillId,
} from '../../services/notify/index.js'
import { useSettings } from '../../services/settings.js'
import { closeSettings } from './settingsDialogState.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { SKILL_LABELS } from '../notify/skillLabels.js'
import { showToast } from '../base/toastState.js'
import styles from './Settings.module.css'
import ns from './NotifySection.module.css'

/** 设置页「测试通知」固定 id（避开技能哈希值，重复点也能顶掉上一条） */
const TEST_NOW_ID = 987654321
const TEST_ALARM_ID = 987654322

/**
 * 设置 → 通知（仅 APK 原生环境显示；桌面端 tab 不渲染）。
 *
 * v1.2.0 重排：
 * 1. 状态卡：通知权限 / 精确闹钟 / 电池优化 / 常驻守护 + 华为卓易通引导；
 * 2. 生成模型：通知专用供应商 + 模型（默认跟随主聊天）；
 * 3. 后台可靠性：提前生成窗口、常驻守护、立即/闹钟测试通知；
 * 4. 记录保留：保留期 + 条数 + 立即清理 + 打开通知中心；
 * 5. 内置技能卡（含试跑）+ 自定义通知（事件 + 上下文，统一模型生成）。
 */
export const NotifySection = () => {
  const t = useTranslate()
  const config = useNotifyConfig((state) => state.config)
  const providers = useSettings((state) => state.providers)
  const [caps, setCaps] = useState<NotifyCapabilities | null>(null)
  const [recordCount, setRecordCount] = useState(0)
  const [modelDraft, setModelDraft] = useState(config.model.model)
  const [testingSkill, setTestingSkill] = useState<string | null>(null)
  const [testingNotification, setTestingNotification] = useState(false)

  useEffect(() => {
    setModelDraft(config.model.model)
  }, [config.model.model])

  const refresh = useCallback(async () => {
    if (!isNativePlatform()) {
      return
    }
    const [nextCaps, count] = await Promise.all([
      notifyRuntime.capabilities().catch(() => null),
      countRecords().catch(() => 0),
    ])
    setCaps(nextCaps)
    setRecordCount(count)
  }, [])

  useEffect(() => {
    ensureLoaded()
    void refresh()
    const onRefresh = () => void refresh()
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void refresh()
      }
    }
    window.addEventListener('focus', onRefresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onRefresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh])

  if (!isNativePlatform()) {
    return null
  }

  const permissionGranted = caps?.permission === 'granted' || caps?.notificationsEnabled === true
  const exactAlarmGranted = caps?.exactAlarm === 'granted'
  const huaweiLike =
    !!caps && (caps.oem.toLowerCase().includes('huawei') || caps.container === 'harmony-compat')

  const requestPermission = () => {
    void notifyRuntime.requestPermission().then(() => refresh())
  }

  const enableExactAlarm = () => {
    void notifyRuntime.openExactAlarmSettings().then(() => refresh())
  }

  const requestBattery = () => {
    void notifyRuntime.requestBatteryExemption().then(() => refresh())
  }

  const sendTestNow = async () => {
    setTestingNotification(true)
    try {
      const now = Date.now()
      await notifyRuntime.post({
        id: TEST_NOW_ID,
        skillId: 'custom-test',
        dateKey: notifyTodayKey(),
        title: t('notifyTestTitle'),
        body: t('notifyTestBody'),
        at: now,
        channelId: NOTIFY_CHANNEL_ID,
      })
      showToast({ key: 'notifyTestSent' })
    } finally {
      setTestingNotification(false)
    }
  }

  const scheduleTestAlarm = async () => {
    setTestingNotification(true)
    try {
      const seconds = 10
      await notifyRuntime.schedule([
        {
          id: TEST_ALARM_ID,
          skillId: 'custom-test',
          dateKey: notifyTodayKey(),
          title: t('notifyTestTitle'),
          body: t('notifyTestBody'),
          at: Date.now() + seconds * 1000,
          channelId: NOTIFY_CHANNEL_ID,
        },
      ])
      showToast({ key: 'notifyTestAlarmScheduled', params: { seconds } })
    } finally {
      setTestingNotification(false)
    }
  }

  const cleanup = async () => {
    const cleaned = await cleanupExpired(config.behavior.retentionDays, notifyNowDate())
    if (cleaned > 0) {
      void rescheduleAll()
    }
    await refresh()
    showToast({ key: 'notifyRetentionCleaned', params: { count: cleaned } })
  }

  const openRecords = () => {
    closeSettings()
    openCenter()
  }

  const toggleGuard = (enabled: boolean) => {
    setNotifyBehavior({ guardEnabled: enabled })
    void (enabled ? notifyRuntime.startGuard() : notifyRuntime.stopGuard()).then(() => refresh())
  }

  const testSkill = async (skillId: string, name: string) => {
    setTestingSkill(skillId)
    try {
      const outcome = await runSkill(skillId, { force: true, via: 'test' })
      if (outcome.ok) {
        showToast({ key: 'notifyTestOk', params: { name } })
      } else {
        showToast({ key: 'notifyTestFail', params: { name, reason: outcome.reason } })
      }
      await refresh()
    } finally {
      setTestingSkill(null)
    }
  }

  const providerOptions = [
    { value: '', label: t('notifyModelFollow') },
    ...providers.map((provider) => ({
      value: provider.id,
      label: provider.model ? `${provider.name} · ${provider.model}` : provider.name,
    })),
  ]
  const effective = describeNotifyModel()

  return (
    <div className={ns.section}>
      <div className={styles.description}>{t('notifySectionHint')}</div>

      {caps && !permissionGranted ? (
        <div className={ns.permBanner}>
          <span>{t('notifyPermissionPrompt')}</span>
          <Button size="s" variant="outlined" onClick={requestPermission}>
            {t('notifyPermissionRequest')}
          </Button>
          <Button
            size="s"
            variant="outlined"
            onClick={() => void notifyRuntime.openNotificationSettings()}
          >
            {t('notifyOpenSystemSettings')}
          </Button>
        </div>
      ) : null}

      {/* 1. 状态卡 */}
      <div className={ns.card}>
        <div className={ns.cardTitle}>{t('notifyStatusTitle')}</div>
        <div className={ns.permRow}>
          <span>{permissionGranted ? t('notifyPermissionOk') : t('notifyPermissionPrompt')}</span>
          {!permissionGranted ? (
            <Button size="s" variant="outlined" onClick={requestPermission}>
              {t('notifyPermissionRequest')}
            </Button>
          ) : null}
        </div>
        <div className={ns.permRow}>
          <span>
            {exactAlarmGranted
              ? t('notifyExactAlarmOk')
              : caps?.exactAlarm === 'inexact'
                ? t('notifyExactAlarmInexact')
                : caps?.exactAlarm === 'denied'
                  ? t('notifyExactAlarmDenied')
                  : t('notifyExactAlarmUnknown')}
          </span>
          {caps && !exactAlarmGranted ? (
            <Button size="s" variant="outlined" onClick={enableExactAlarm}>
              {t('notifyExactAlarmEnable')}
            </Button>
          ) : null}
        </div>
        <div className={ns.permRow}>
          <span>
            {caps?.batteryUnrestricted
              ? t('notifyBatteryUnrestricted')
              : t('notifyBatteryRestricted')}
          </span>
          {caps && !caps.batteryUnrestricted ? (
            <Button size="s" variant="outlined" onClick={requestBattery}>
              {t('notifyBatteryAction')}
            </Button>
          ) : null}
        </div>
        <div className={ns.permRow}>
          <span>{caps?.guardRunning ? t('notifyGuardRunning') : t('notifyGuardStopped')}</span>
        </div>
        {huaweiLike ? <div className={ns.hintBlock}>{t('notifyHuaweiHint')}</div> : null}
      </div>

      {/* 2. 生成模型 */}
      <div className={ns.card}>
        <div className={ns.cardTitle}>{t('notifyModelTitle')}</div>
        <div className={styles.description}>{t('notifyModelHint')}</div>
        <label className={ns.cardRow}>
          <span className={ns.rowLabel}>{t('notifyModelProviderLabel')}</span>
          <Select
            variant="field"
            value={config.model.providerId}
            options={providerOptions}
            onChange={(value) => setNotifyModel({ providerId: value })}
            ariaLabel={t('notifyModelTitle')}
          />
        </label>
        <label className={ns.cardRow}>
          <span className={ns.rowLabel}>{t('notifyModelLabel')}</span>
          <input
            type="text"
            className={ns.textInput}
            value={modelDraft}
            placeholder={t('notifyModelPlaceholder')}
            aria-label={t('notifyModelPlaceholder')}
            onChange={(event) => setModelDraft(event.target.value)}
            onBlur={() => setNotifyModel({ model: modelDraft })}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                setNotifyModel({ model: modelDraft })
              }
            }}
          />
        </label>
        <div className={ns.hintBlock}>
          {t('notifyModelEffective', { provider: effective.providerName, model: effective.model })}
        </div>
        <div className={styles.description}>{t('notifyModelDefaultHint')}</div>
      </div>

      {/* 3. 后台可靠性 */}
      <div className={ns.card}>
        <div className={ns.cardTitle}>{t('notifyBehaviorTitle')}</div>
        <label className={ns.cardRow}>
          <span className={ns.rowLabel}>{t('notifyPreGenLabel')}</span>
          <Select
            variant="field"
            value={String(config.behavior.preGenerateLeadHours)}
            options={PREGEN_LEAD_OPTIONS.map((hours) => ({
              value: String(hours),
              label: t('notifyPreGenHours', { hours }),
            }))}
            onChange={(value) => setNotifyBehavior({ preGenerateLeadHours: Number(value) })}
            ariaLabel={t('notifyPreGenLabel')}
          />
        </label>
        <div className={styles.description}>{t('notifyPreGenHint')}</div>
        <label className={ns.cardRow}>
          <span className={ns.rowLabel}>{t('notifyGuardLabel')}</span>
          <input
            type="checkbox"
            className={styles.galCheck}
            checked={config.behavior.guardEnabled}
            aria-label={t('notifyGuardLabel')}
            onChange={(event) => toggleGuard(event.target.checked)}
          />
        </label>
        <div className={styles.description}>{t('notifyGuardHint')}</div>
        <div className={ns.testRow}>
          <Button
            size="s"
            variant="outlined"
            disabled={testingNotification}
            onClick={() => void sendTestNow()}
          >
            {t('notifyTestSend')}
          </Button>
          <Button
            size="s"
            variant="outlined"
            disabled={testingNotification}
            onClick={() => void scheduleTestAlarm()}
          >
            {t('notifyTestAlarm')}
          </Button>
        </div>
      </div>

      {/* 4. 记录保留 */}
      <div className={ns.card}>
        <div className={ns.cardTitle}>{t('notifyRetentionTitle')}</div>
        <label className={ns.cardRow}>
          <span className={ns.rowLabel}>{t('notifyRetentionLabel')}</span>
          <Select
            variant="field"
            value={String(config.behavior.retentionDays)}
            options={RETENTION_DAY_OPTIONS.map((days) => ({
              value: String(days),
              label: days === 0 ? t('notifyRetentionForever') : t('notifyRetentionDays', { days }),
            }))}
            onChange={(value) => setNotifyBehavior({ retentionDays: Number(value) })}
            ariaLabel={t('notifyRetentionLabel')}
          />
        </label>
        <div className={ns.hintBlock}>{t('notifyRetentionCount', { count: recordCount })}</div>
        <div className={ns.testRow}>
          <Button size="s" variant="outlined" onClick={() => void cleanup()}>
            {t('notifyRetentionCleanup')}
          </Button>
          <Button size="s" variant="outlined" onClick={openRecords}>
            {t('notifySettingsRecords')}
          </Button>
        </div>
      </div>

      {NOTIFY_SKILL_IDS.map((skillId) => (
        <NotifySkillCard
          key={skillId}
          skillId={skillId}
          testing={testingSkill === skillId}
          onTest={testSkill}
        />
      ))}
      <NotifyCustomSkills testingSkill={testingSkill} onTest={testSkill} />
    </div>
  )
}

/** 单个内置技能卡：名称 + 说明 + 开关 + 时刻 + 检索 + 试跑 */
const NotifySkillCard = ({
  skillId,
  testing,
  onTest,
}: {
  skillId: SkillId
  testing: boolean
  onTest: (skillId: string, name: string) => Promise<void>
}) => {
  const t = useTranslate()
  const config = useNotifyConfig((state) => state.config)
  const skillConfig = config.skills[skillId]
  if (!skillConfig) {
    return null
  }
  const label = SKILL_LABELS[skillId]
  const name = t(label.titleKey)
  return (
    <div className={ns.card}>
      <div className={ns.cardHead}>
        <div className={ns.cardText}>
          <div className={ns.cardTitle}>{name}</div>
          <div className={styles.description}>{t(label.descKey)}</div>
        </div>
        <input
          type="checkbox"
          className={styles.galCheck}
          checked={skillConfig.enabled}
          aria-label={name}
          onChange={(event) => setSkillConfig(skillId, { enabled: event.target.checked })}
        />
      </div>
      <label className={ns.cardRow}>
        <span className={ns.rowLabel}>{t('notifyTimeLabel')}</span>
        <input
          type="time"
          className={ns.timeInput}
          value={skillConfig.time}
          aria-label={name}
          onChange={(event) => setSkillConfig(skillId, { time: event.target.value })}
        />
      </label>
      <label className={ns.cardRow}>
        <span className={ns.rowLabel}>{t('notifySearchLabel')}</span>
        <input
          type="checkbox"
          className={styles.galCheck}
          checked={skillConfig.useSearch}
          aria-label={t('notifySearchLabel')}
          onChange={(event) => setSkillConfig(skillId, { useSearch: event.target.checked })}
        />
      </label>
      <div className={styles.description}>{t('notifySearchHint')}</div>
      <div className={ns.cardFoot}>
        <Button
          size="s"
          variant="outlined"
          disabled={testing}
          onClick={() => void onTest(skillId, name)}
        >
          {testing ? t('notifyTestRunning') : t('notifyTestRun')}
        </Button>
      </div>
    </div>
  )
}

/**
 * 自定义通知区：事件名/时刻/要她做的事/检索/今日聊天摘录全部可编辑。
 * v1.2.0：与早安/晚安同一逻辑——到点把事件与上下文交给模型，由角色发消息。
 */
const NotifyCustomSkills = ({
  testingSkill,
  onTest,
}: {
  testingSkill: string | null
  onTest: (skillId: string, name: string) => Promise<void>
}) => {
  const t = useTranslate()
  const custom = useNotifyConfig((state) => state.config.custom)
  return (
    <>
      <div className={ns.customHead}>
        <div className={ns.cardTitle}>{t('notifyCustomTitle')}</div>
        <div className={styles.description}>{t('notifyCustomHint')}</div>
      </div>
      {custom.map((skill) => (
        <NotifyCustomCard
          key={skill.id}
          skill={skill}
          testing={testingSkill === skill.id}
          onTest={onTest}
        />
      ))}
      <Button
        size="s"
        variant="outlined"
        block
        disabled={custom.length >= CUSTOM_SKILL_MAX}
        onClick={() => upsertCustomSkill(newCustomSkill())}
      >
        {t('notifyCustomAdd')}
      </Button>
    </>
  )
}

const NotifyCustomCard = ({
  skill,
  testing,
  onTest,
}: {
  skill: CustomSkill
  testing: boolean
  onTest: (skillId: string, name: string) => Promise<void>
}) => {
  const t = useTranslate()
  const [confirming, setConfirming] = useState(false)
  const update = (patch: Partial<CustomSkill>) => upsertCustomSkill({ ...skill, ...patch })
  const name = skill.title.trim() || t('notifyCustomUntitled')
  return (
    <div className={ns.card}>
      <div className={ns.cardHead}>
        <div className={ns.cardText}>
          <div className={ns.cardTitle}>{name}</div>
        </div>
        <input
          type="checkbox"
          className={styles.galCheck}
          checked={skill.enabled}
          aria-label={t('notifyCustomLabel')}
          onChange={(event) => update({ enabled: event.target.checked })}
        />
      </div>
      <label className={ns.cardRow}>
        <span className={ns.rowLabel}>{t('notifyCustomLabel')}</span>
        <input
          type="text"
          className={ns.textInput}
          value={skill.title}
          placeholder={t('notifyCustomLabelPlaceholder')}
          maxLength={20}
          aria-label={t('notifyCustomLabel')}
          onChange={(event) => update({ title: event.target.value })}
        />
      </label>
      <label className={ns.cardRow}>
        <span className={ns.rowLabel}>{t('notifyTimeLabel')}</span>
        <input
          type="time"
          className={ns.timeInput}
          value={skill.time}
          aria-label={t('notifyTimeLabel')}
          onChange={(event) => update({ time: event.target.value })}
        />
      </label>
      <label className={ns.taskField}>
        <span className={ns.rowLabel}>{t('notifyTaskLabel')}</span>
        <textarea
          className={ns.taskInput}
          value={skill.task}
          rows={3}
          maxLength={500}
          placeholder={t('notifyTaskPlaceholder')}
          aria-label={t('notifyTaskLabel')}
          onChange={(event) => update({ task: event.target.value })}
        />
      </label>
      <div className={styles.description}>{t('notifyCustomTaskHint')}</div>
      <label className={ns.cardRow}>
        <span className={ns.rowLabel}>{t('notifySearchLabel')}</span>
        <input
          type="checkbox"
          className={styles.galCheck}
          checked={skill.useSearch}
          aria-label={t('notifySearchLabel')}
          onChange={(event) => update({ useSearch: event.target.checked })}
        />
      </label>
      <label className={ns.cardRow}>
        <span className={ns.rowLabel}>{t('notifyCustomChatDigest')}</span>
        <input
          type="checkbox"
          className={styles.galCheck}
          checked={skill.useChatDigest}
          aria-label={t('notifyCustomChatDigest')}
          onChange={(event) => update({ useChatDigest: event.target.checked })}
        />
      </label>
      <div className={ns.cardFoot}>
        <Button
          size="s"
          variant="outlined"
          disabled={testing || !skill.task.trim()}
          onClick={() => void onTest(skill.id, name)}
        >
          {testing ? t('notifyTestRunning') : t('notifyTestRun')}
        </Button>
        <Button size="s" variant="outlined" onClick={() => setConfirming(true)}>
          {t('notifyCustomDelete')}
        </Button>
      </div>
      {confirming ? (
        <Modal
          title={t('notifyCustomDeleteConfirmTitle')}
          onClose={() => setConfirming(false)}
          footer={
            <div className={styles.deleteActions}>
              <Button variant="outlined" autoFocus onClick={() => setConfirming(false)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  removeCustomSkill(skill.id)
                  setConfirming(false)
                }}
              >
                {t('delete')}
              </Button>
            </div>
          }
        >
          {t('notifyCustomDeleteConfirmDescription', { name })}
        </Modal>
      ) : null}
    </div>
  )
}
