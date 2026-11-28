import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  cleanupExpired,
  closeCenter,
  countRecords,
  deleteRecord,
  deleteRecords,
  isBuiltinSkillId,
  isNativePlatform,
  listRecords,
  markAllClosed,
  markOpened,
  notifyNowDate,
  openRecord,
  rescheduleAll,
  splitSentences,
  skillTitleOf,
  unreadCount,
  useNotifyConfig,
  useNotifyUi,
  type NotifyRecord,
} from '../../services/notify/index.js'
import { IconCheckOutline16, IconTrashOutline16 } from '../base/icons.js'
import { Button } from '../base/Button.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { Menu } from '../base/Menu.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { SKILL_LABELS } from './skillLabels.js'
import { NotifyBackIcon, NotifyMoreIcon } from './notifyIcons.js'
import styles from './NotifyCenterPage.module.css'

/** 大号铃铛（空态插画，仅本页用） */
const EmptyBell = () => (
  <svg width={72} height={72} viewBox="0 0 72 72" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="36" cy="36" r="34" fill="currentColor" opacity="0.08" />
    <path
      d="M36 18a13 13 0 0 0-13 13v7.5l-3.6 7c-.8 1.6.4 3.5 2.2 3.5h28.8c1.8 0 3-1.9 2.2-3.5l-3.6-7V31a13 13 0 0 0-13-13Z"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinejoin="round"
    />
    <path
      d="M30.5 52.5a5.5 5.5 0 0 0 11 0"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
    />
  </svg>
)

/** 技能标识：emoji + 主题色（自定义技能用铃铛与品牌色） */
const skillMeta = (skillId: string, personaColor: string) => {
  switch (skillId) {
    case 'morningBriefing':
      return { emoji: '🌅', color: '#f2a33a' }
    case 'goodnight':
      return { emoji: '🌙', color: '#6c7bd9' }
    case 'roleBirthday':
      return { emoji: '🎂', color: '#e8699c' }
    case 'userBirthday':
      return { emoji: '🎁', color: '#3fa86a' }
    default:
      return { emoji: '🔔', color: personaColor || '#4c8dff' }
  }
}

/** 列表行第二行：最后一条角色消息的最后一句 */
const previewOf = (record: NotifyRecord): string => {
  const lastChar = [...record.turns].reverse().find((turn) => turn.role === 'char')
  if (!lastChar) {
    return record.status === 'error' ? (record.error ?? '') : ''
  }
  const sentences = splitSentences(lastChar.text)
  return sentences[sentences.length - 1] ?? ''
}

/** 单条未读判定（与服务层 unreadCount 同口径） */
const isRecordUnread = (record: NotifyRecord, now = Date.now()): boolean => {
  if (record.closed) {
    return false
  }
  // 未来预生成记录不算未读（通知还没弹）
  if (!record.deliveredAt && record.scheduledFor && record.scheduledFor > now) {
    return false
  }
  const lastCharAt = [...record.turns].reverse().find((turn) => turn.role === 'char')?.at ?? 0
  if (lastCharAt === 0) {
    return false
  }
  return !record.lastOpenedAt || record.lastOpenedAt < lastCharAt
}

/** 行时间：优先最后一条消息，其次创建时间 */
const timeOf = (record: NotifyRecord): string => {
  const at = record.turns.at(-1)?.at ?? record.createdAt
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

const recordTitle = (record: NotifyRecord, translate: ReturnType<typeof useTranslate>): string => {
  if (isBuiltinSkillId(record.skillId)) {
    return translate(SKILL_LABELS[record.skillId].titleKey)
  }
  return skillTitleOf(record.skillId)
}

/**
 * v1.2.0：通知中心（二级页）。
 *
 * 打开就是通知记录：按日期分组、未读标记、点击进入会话；
 * 过期记录按设置里的保留期在打开时自动清理。
 * 铃铛入口 openCenter，系统通知点开后会话页垫在本页之上，关闭会话自然回到列表。
 */
export const NotifyCenterPage = () => {
  const t = useTranslate()
  const centerOpen = useNotifyUi((state) => state.centerOpen)
  const openPage = useNotifyUi((state) => state.openPage)
  const retentionDays = useNotifyConfig((state) => state.config.behavior.retentionDays)
  const [records, setRecords] = useState<NotifyRecord[]>([])
  const [unread, setUnread] = useState(0)
  const [total, setTotal] = useState(0)
  const [pendingDelete, setPendingDelete] = useState<NotifyRecord | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    const [list, unreadNum, totalNum] = await Promise.all([
      listRecords(),
      unreadCount(notifyNowDate().getTime()),
      countRecords(),
    ])
    setRecords(list)
    setUnread(unreadNum)
    setTotal(totalNum)
  }, [])

  /* 打开中心 / 关闭会话回到中心：刷新 + 自动清理过期记录 */
  useEffect(() => {
    if (!centerOpen || !isNativePlatform()) {
      return
    }
    let cancelled = false
    void (async () => {
      const cleaned = await cleanupExpired(retentionDays, notifyNowDate())
      if (cancelled) {
        return
      }
      if (cleaned > 0) {
        // 记录删了，原生排程也要立刻撤掉，避免 App 关掉后还弹旧通知
        void rescheduleAll()
      }
      await refresh()
      if (cleaned > 0) {
        showToast({ key: 'notifyCenterCleaned', params: { count: cleaned } })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [centerOpen, openPage, retentionDays, refresh])

  /* 中心打开期间轻轮询：会话页 markOpened/markClosed 是异步落库的，未读数字要能收敛 */
  useEffect(() => {
    if (!centerOpen || !isNativePlatform()) {
      return
    }
    const timer = window.setInterval(() => {
      void refresh()
    }, 3000)
    return () => window.clearInterval(timer)
  }, [centerOpen, refresh])

  const groups = useMemo(() => {
    const map = new Map<string, NotifyRecord[]>()
    for (const record of records) {
      const list = map.get(record.dateKey) ?? []
      list.push(record)
      map.set(record.dateKey, list)
    }
    // 事件日倒序：明天的预生成记录排今天上面，日期分组不按创建顺序乱跳
    return [...map.entries()].sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
  }, [records])

  if (!centerOpen || !isNativePlatform()) {
    return null
  }

  const dateLabel = (dateKey: string): string => {
    const now = notifyNowDate()
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')}`
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
    const yesterdayKey = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(
      2,
      '0'
    )}-${String(yesterday.getDate()).padStart(2, '0')}`
    if (dateKey === todayKey) {
      return t('notifyCenterToday')
    }
    if (dateKey === yesterdayKey) {
      return t('notifyCenterYesterday')
    }
    return dateKey
  }

  const handleAllRead = async () => {
    setBusy(true)
    try {
      const count = await markAllClosed(notifyNowDate().getTime())
      await refresh()
      if (count > 0) {
        showToast({ key: 'notifyCenterAllReadDone', params: { count } })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleClearRead = async () => {
    setBusy(true)
    try {
      const read = records.filter((record) => record.closed).map((record) => record.id)
      if (read.length === 0) {
        showToast({ key: 'notifyCenterNoReadToClear' })
        return
      }
      await deleteRecords(read)
      void rescheduleAll()
      await refresh()
      showToast({ key: 'notifyCenterClearedRead', params: { count: read.length } })
    } finally {
      setBusy(false)
    }
  }

  const confirmDelete = async () => {
    const target = pendingDelete
    setPendingDelete(null)
    if (!target) {
      return
    }
    await deleteRecord(target.id)
    void rescheduleAll()
    await refresh()
    showToast({ key: 'notifyCenterDeleted' })
  }

  const openRecordAndMark = (record: NotifyRecord) => {
    void markOpened(record.id)
    openRecord(record.id)
  }

  return (
    <div className={styles.page} role="dialog" aria-label={t('notifyCenterTitle')}>
      <header className={styles.header}>
        <button
          type="button"
          className={styles.iconBtn}
          aria-label={t('notifyCenterBack')}
          onClick={closeCenter}
        >
          <NotifyBackIcon />
        </button>
        <div className={styles.heading}>
          <span className={styles.title}>{t('notifyCenterTitle')}</span>
          <span className={styles.subtitle}>
            {unread > 0
              ? t('notifyCenterUnreadCount', { count: unread })
              : t('notifyCenterTotalCount', { count: total })}
          </span>
        </div>
        <Menu
          options={[
            {
              key: 'all-read',
              label: t('notifyCenterAllRead'),
              icon: <IconCheckOutline16 />,
              onSelect: () => void handleAllRead(),
            },
            {
              key: 'clear-read',
              label: t('notifyCenterClearRead'),
              icon: <IconTrashOutline16 />,
              onSelect: () => void handleClearRead(),
            },
            {
              key: 'retention',
              label: t('notifyCenterRetentionEntry'),
              icon: <span aria-hidden>⚙</span>,
              onSelect: () => {
                closeCenter()
                openSettings('notify')
              },
            },
          ]}
        >
          {({ toggle }) => (
            <button
              type="button"
              className={styles.iconBtn}
              aria-label={t('notifyCenterMore')}
              disabled={busy}
              onClick={toggle}
            >
              <NotifyMoreIcon />
            </button>
          )}
        </Menu>
      </header>

      <div className={styles.scroller}>
        {groups.length === 0 ? (
          <div className={styles.empty}>
            <span className={styles.emptyIcon}>
              <EmptyBell />
            </span>
            <div className={styles.emptyTitle}>{t('notifyCenterEmpty')}</div>
            <div className={styles.emptyHint}>{t('notifyCenterEmptyHint')}</div>
            <Button
              size="m"
              variant="outlined"
              onClick={() => {
                closeCenter()
                openSettings('notify')
              }}
            >
              {t('notifyCenterGoSettings')}
            </Button>
          </div>
        ) : (
          groups.map(([dateKey, list]) => (
            <section key={dateKey} className={styles.group}>
              <div className={styles.groupLabel}>{dateLabel(dateKey)}</div>
              {list.map((record) => {
                const meta = skillMeta(record.skillId, '')
                const unreadRecord = isRecordUnread(record, notifyNowDate().getTime())
                return (
                  <div key={record.id} className={styles.rowWrap}>
                    <button
                      type="button"
                      className={styles.row}
                      onClick={() => openRecordAndMark(record)}
                    >
                      <span
                        className={styles.avatar}
                        style={{ backgroundColor: `${meta.color}22`, color: meta.color }}
                        aria-hidden
                      >
                        {meta.emoji}
                      </span>
                      <span className={styles.rowMain}>
                        <span className={styles.rowTop}>
                          <span className={styles.rowTitle}>{recordTitle(record, t)}</span>
                          {unreadRecord ? <span className={styles.unreadDot} aria-hidden /> : null}
                          <span className={styles.rowTime}>{timeOf(record)}</span>
                        </span>
                        <span className={styles.rowPreview}>
                          {record.status === 'generating'
                            ? t('notifyCenterGenerating')
                            : record.status === 'error'
                              ? t('notifyCenterFailed')
                              : previewOf(record) || t('notifyCenterNoPreview')}
                        </span>
                      </span>
                    </button>
                    <Menu
                      options={[
                        {
                          key: 'delete',
                          label: t('delete'),
                          icon: <IconTrashOutline16 />,
                          danger: true,
                          onSelect: () => setPendingDelete(record),
                        },
                      ]}
                    >
                      {({ toggle }) => (
                        <button
                          type="button"
                          className={styles.rowMore}
                          aria-label={t('notifyCenterMore')}
                          onClick={toggle}
                        >
                          <NotifyMoreIcon />
                        </button>
                      )}
                    </Menu>
                  </div>
                )
              })}
            </section>
          ))
        )}
        {groups.length > 0 ? (
          <div className={styles.footerHint}>
            {retentionDays > 0
              ? t('notifyCenterRetentionHint', { days: retentionDays })
              : t('notifyCenterRetentionForever')}
          </div>
        ) : null}
      </div>

      {pendingDelete ? (
        <Modal
          title={t('notifyCenterDeleteTitle')}
          onClose={() => setPendingDelete(null)}
          footer={
            <div className={styles.modalActions}>
              <Button variant="outlined" autoFocus onClick={() => setPendingDelete(null)}>
                {t('cancel')}
              </Button>
              <Button variant="danger" onClick={() => void confirmDelete()}>
                {t('delete')}
              </Button>
            </div>
          }
        >
          {t('notifyCenterDeleteDesc', { title: recordTitle(pendingDelete, t) })}
        </Modal>
      ) : null}
    </div>
  )
}
