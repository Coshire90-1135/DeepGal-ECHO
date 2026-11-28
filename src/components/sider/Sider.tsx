import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconCloseFill14,
  IconMultiselectOutline16,
  IconPanelLeftOutline16,
  IconSearchOutline16,
  IconSettingsOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { useGalSkin } from '../../app/theme.js'
import { setSiderCollapsed, useSettings } from '../../services/settings.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import { calendarDayKey, MiniCalendar } from '../calendar/MiniCalendar.js'
import {
  newChat,
  removeSession,
  removeSessionsBulk,
  useChatStore,
} from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { NotifyBell } from './NotifyHistoryPanel.js'
import { SessionItem } from './SessionItem.js'
import styles from './Sider.module.css'

const sameLocalDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

/** 展开的侧边栏：名称与收起按钮、开启新对话、会话搜索、迷你月历（可折叠/点日期定位）、按时间分组的会话列表（支持多选批量删除与置顶）；移动端放在抽屉里 */
export const Sider = ({ mobile = false }: { mobile?: boolean }) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  // 学园清新皮肤只在浅色主题启用：深色主题沿用标准令牌（否则硬编码浅色会撕开深色界面）
  const galSkin = useGalSkin()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const [now, setNow] = useState(Date.now)
  // 会话标题搜索：输入 150ms 防抖后生效，只匹配标题不搜正文
  const [query, setQuery] = useState('')
  const [appliedQuery, setAppliedQuery] = useState('')
  // 多选批量删除模式
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [bulkConfirm, setBulkConfirm] = useState(false)
  const [bulkPending, setBulkPending] = useState(false)
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  // 月历定位：目标会话 + 所在分组键，seq 保证连续点同一天也重放
  const [locate, setLocate] = useState<{ sessionId: string; groupKey: string; seq: number } | null>(
    null
  )
  const [flashId, setFlashId] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const locateSeq = useRef(0)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = setTimeout(refresh, midnight - time)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  // 标题搜索防抖：停顿 150ms 才过滤，清空立即恢复
  useEffect(() => {
    const timer = setTimeout(() => setAppliedQuery(query.trim().toLowerCase()), 150)
    return () => clearTimeout(timer)
  }, [query])

  /** 月历圆点标记：有会话的本地日期集合（按 createdAt，一天多个会话也只标一次） */
  const markedDays = useMemo(() => {
    const set = new Set<string>()
    for (const session of sessions) {
      const created = new Date(session.createdAt)
      if (!Number.isNaN(created.getTime())) {
        set.add(calendarDayKey(created))
      }
    }
    return set
  }, [sessions])

  // 过滤后仍按分组结构显示：groupSessions 依序构建，空组自然不出现
  const visibleSessions = useMemo(() => {
    if (!appliedQuery) {
      return sessions
    }
    return sessions.filter((session) =>
      (session.title || t('untitledChat')).toLowerCase().includes(appliedQuery)
    )
  }, [sessions, appliedQuery, t])

  const groups = useMemo(
    () => groupSessions(visibleSessions, now, t, locale),
    [visibleSessions, now, t, locale]
  )

  const selectedSet = useMemo(() => new Set(selected), [selected])
  const allVisibleSelected =
    visibleSessions.length > 0 && visibleSessions.every((session) => selectedSet.has(session.id))

  /** 点月历日期：定位到该日期会话所在的分组并闪烁高亮。
   * 与搜索叠加取简单可靠方案——先清空搜索再定位（rAF 后滚动，保证过滤放行的目标已渲染） */
  const handlePickDate = (date: Date) => {
    const target = sessions.find(
      (session) => !Number.isNaN(new Date(session.createdAt).getTime()) && sameLocalDay(new Date(session.createdAt), date)
    )
    if (!target) {
      return
    }
    const groupKey = groups.find((group) =>
      group.sessions.some((session) => session.id === target.id)
    )?.key
    if (!groupKey) {
      return
    }
    if (appliedQuery || query) {
      setQuery('')
      setAppliedQuery('')
    }
    locateSeq.current += 1
    setLocate({ sessionId: target.id, groupKey, seq: locateSeq.current })
  }

  // 定位执行：连排两帧确保（清空搜索后的）重渲染已落 DOM，再滚动 + 触发 1.5s 渐隐闪烁
  useEffect(() => {
    if (!locate) {
      return
    }
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        const groupEl = listRef.current?.querySelector<HTMLElement>(
          `[data-group-key="${locate.groupKey}"]`
        )
        groupEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        setFlashId(locate.sessionId)
      })
    })
    const timer = setTimeout(() => setFlashId(null), 1700)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(timer)
    }
  }, [locate])

  const toggleSelect = (id: string) =>
    setSelected((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    )

  const exitSelectMode = () => {
    setSelectMode(false)
    setSelected([])
  }

  // Galgame 视图下追加 gal 变体（学园清新整套换装），普通聊天视图/深色主题保持原类名结构不变
  return (
    <div className={clsx(styles.sider, mobile && styles.mobile, galSkin && styles.gal)}>
      <div className={styles.top}>
        <div className={styles.appName}>{t('appName')}</div>
        <div className={styles.topActions}>
          <IconButton
            size="m"
            icon={<IconMultiselectOutline16 />}
            tooltip={t('siderMultiselectButton')}
            tooltipPlacement="bottom"
            onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
          />
          <IconButton
            size="m"
            icon={<IconPanelLeftOutline16 />}
            tooltip={t('collapseSiderbarButton')}
            tooltipPlacement="bottom"
            onClick={() => (mobile ? closeMobileSider() : setSiderCollapsed(true))}
          />
        </div>
      </div>
      <button
        type="button"
        className={styles.newChat}
        onClick={() => {
          newChat()
          closeMobileSider()
        }}
      >
        <span className={styles.newChatIcon}>
          <NewChatIcon />
        </span>
        {t('newChat')}
      </button>
      {/* v0.1.14：侧栏会话标题搜索（150ms 防抖，只搜标题） */}
      <div className={styles.searchWrap}>
        <span className={styles.searchIcon} aria-hidden="true">
          <IconSearchOutline16 />
        </span>
        <input
          className={styles.searchInput}
          value={query}
          placeholder={t('siderSearchPlaceholder')}
          aria-label={t('siderSearchPlaceholder')}
          onChange={(event) => setQuery(event.target.value)}
        />
        {/* 清空按钮：常驻占位 + opacity，不用 display:none（占位塌陷会抖动） */}
        <button
          type="button"
          className={clsx(styles.searchClear, query ? styles.searchClearShown : undefined)}
          aria-label={t('cancel')}
          aria-hidden={!query}
          tabIndex={query ? 0 : -1}
          onClick={() => setQuery('')}
        >
          <IconCloseFill14 />
        </button>
      </div>
      {/* 多选操作条：已选 N · 全选 · 删除 · 取消 */}
      {selectMode ? (
        <div className={styles.bulkBar}>
          <span className={styles.bulkCount}>{t('bulkSelectedCount', { count: selected.length })}</span>
          <button
            type="button"
            className={styles.bulkAction}
            onClick={() => setSelected(allVisibleSelected ? [] : visibleSessions.map((s) => s.id))}
          >
            {allVisibleSelected ? t('bulkClearSelection') : t('bulkSelectAll')}
          </button>
          <button
            type="button"
            className={clsx(styles.bulkAction, styles.bulkDelete)}
            disabled={selected.length === 0}
            onClick={() => setBulkConfirm(true)}
          >
            {t('delete')}
          </button>
          <button type="button" className={styles.bulkAction} onClick={exitSelectMode}>
            {t('cancel')}
          </button>
        </div>
      ) : null}
      {/* v0.1.12：侧栏迷你日历（默认收起，可展开），有会话的日期标点、点日期定位列表 */}
      <MiniCalendar onPickDate={handlePickDate} markedDays={markedDays} />
      <div className={styles.listWrap}>
        <div className={styles.list} ref={listRef}>
          {appliedQuery && groups.length === 0 ? (
            <div className={styles.noMatch}>{t('siderSearchNoMatch')}</div>
          ) : (
            groups.map((group) => (
              <div key={group.key} className={styles.section} data-group-key={group.key}>
                <div className={styles.sectionHeader}>{group.label}</div>
                {group.sessions.map((session) => (
                  <SessionItem
                    key={session.id}
                    session={session}
                    now={now}
                    active={session.id === activeId}
                    onDelete={() => setDeleting(session)}
                    selectMode={selectMode}
                    selected={selectedSet.has(session.id)}
                    onToggleSelect={() => toggleSelect(session.id)}
                    flash={flashId === session.id}
                  />
                ))}
              </div>
            ))
          )}
        </div>
      </div>
      {/* v1.1.0：通知铃铛入口（仅 APK 原生环境渲染，桌面不出现）+ 设置入口 */}
      <div className={styles.bottom}>
        <NotifyBell />
        <button type="button" className={styles.settings} onClick={() => openSettings('general')}>
          <span className={styles.settingsIcon}>
            <IconSettingsOutline16 />
          </span>
          <span className={styles.settingsLabel}>{t('settings')}</span>
        </button>
      </div>
      {deleting ? (
        <Modal
          variant={galSkin ? 'gal' : undefined}
          title={t('deleteSessionModalContentTitle')}
          onClose={() => {
            if (!deletePending) {
              setDeleting(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={deletePending} onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={deletePending}
                onClick={async () => {
                  setDeletePending(true)
                  try {
                    if (await removeSession(deleting.id)) {
                      setDeleting(null)
                    } else {
                      showToast({ key: 'sessionDeleteFailed', type: 'error' })
                    }
                  } finally {
                    setDeletePending(false)
                  }
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('deleteSessionWithFilesDescription')}
        </Modal>
      ) : null}
      {bulkConfirm ? (
        <Modal
          variant={galSkin ? 'gal' : undefined}
          title={t('bulkDeleteModalTitle')}
          onClose={() => {
            if (!bulkPending) {
              setBulkConfirm(false)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={bulkPending} onClick={() => setBulkConfirm(false)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={bulkPending}
                onClick={async () => {
                  setBulkPending(true)
                  try {
                    if (await removeSessionsBulk(selected)) {
                      setBulkConfirm(false)
                      exitSelectMode()
                    } else {
                      showToast({ key: 'sessionsBulkDeleteFailed', type: 'error' })
                    }
                  } finally {
                    setBulkPending(false)
                  }
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('bulkDeleteDescription', { count: selected.length })}
        </Modal>
      ) : null}
    </div>
  )
}

/** 移动端抽屉：浮在页面上方，点空白区域关闭。 */
export const MobileSider = () => {
  const open = useMobileSider((state) => state.open)
  if (!open) {
    return null
  }
  return (
    <>
      <div className={styles.drawerMask} onClick={closeMobileSider} />
      <div className={styles.drawer}>
        <Sider mobile />
      </div>
    </>
  )
}
