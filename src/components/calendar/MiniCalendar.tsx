import clsx from 'clsx'
import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconChevronDownOutline14,
  IconChevronRightOutline14,
} from '../base/icons.js'
import { useGalSkin } from '../../app/theme.js'
import { setCalendarCollapsed, useSettings } from '../../services/settings.js'
import styles from './MiniCalendar.module.css'

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

/** 本地日期键（年-月-日），会话圆点与「有会话可定位」判定共用 */
export const calendarDayKey = (date: Date) =>
  `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`

/**
 * 侧栏迷你日历（v0.1.12）：
 * - 永远按浏览器本地时区显示当前月，今天用高亮圆点标出；可翻看上/下月，跨月后按钮回今天。
 * - 星期起始按语言：中文周一开头，英文周日开头；窄星期名交给 Intl。
 * - 美术跟随 Galgame「学园清新」皮肤（奶油纸卡、蓝墨、淡粉今天），普通视图用中性卡面。
 * - 跨日时自动刷新：本地午夜 + 页面重新可见/窗口聚焦时重新取 now。
 * - v0.1.14：默认收起只留一行标题条，点击整条展开/收起（状态持久化）；
 *   有会话的日期标小圆点，点日期回调 onPickDate 做侧栏定位（跨月同样可点）。
 */
export const MiniCalendar = ({
  onPickDate,
  markedDays,
}: {
  /** 点有会话的日期时回调（Sider 用于滚动定位 + 高亮） */
  onPickDate?: (date: Date) => void
  /** 有会话的日期集合（本地日期键），null = 不标点也不可点 */
  markedDays?: ReadonlySet<string>
}) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  // 学园清新月历皮肤只在浅色主题启用（深色下沿用标准令牌，避免白卡片割裂深色界面）
  const galSkin = useGalSkin()
  const collapsed = useSettings((state) => state.calendarCollapsed)
  const [now, setNow] = useState(() => new Date())
  const [view, setView] = useState(() => {
    const today = new Date()
    return { year: today.getFullYear(), month: today.getMonth() }
  })

  useEffect(() => {
    let timer = 0
    const refresh = () => {
      window.clearTimeout(timer)
      const time = Date.now()
      setNow(new Date(time))
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = window.setTimeout(refresh, midnight - time)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  const mondayFirst = locale.startsWith('zh')
  const weekdays = useMemo(() => {
    const formatter = new Intl.DateTimeFormat(locale, { weekday: 'narrow' })
    // 2024-01-01 是周一；周一起始从它排，周日起始从 2024-01-07 排
    const base = new Date(2024, 0, mondayFirst ? 1 : 7)
    return Array.from({ length: 7 }, (_, index) =>
      formatter.format(new Date(base.getFullYear(), base.getMonth(), base.getDate() + index))
    )
  }, [locale, mondayFirst])

  const monthLabel = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long' }).format(
        new Date(view.year, view.month, 1)
      ),
    [locale, view.year, view.month]
  )

  const cells = useMemo(() => {
    const first = new Date(view.year, view.month, 1)
    const offset = mondayFirst ? (first.getDay() + 6) % 7 : first.getDay()
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(view.year, view.month, 1 - offset + index)
      return {
        date,
        inMonth: date.getMonth() === view.month,
        today: sameDay(date, now),
        weekend: date.getDay() === 0 || date.getDay() === 6,
        marked: markedDays?.has(calendarDayKey(date)) ?? false,
      }
    })
  }, [view.year, view.month, mondayFirst, now, markedDays])

  const isCurrentMonth = view.year === now.getFullYear() && view.month === now.getMonth()
  const shift = (delta: number) => {
    setView((current) => {
      const date = new Date(current.year, current.month + delta, 1)
      return { year: date.getFullYear(), month: date.getMonth() }
    })
  }
  const goToday = () => setView({ year: now.getFullYear(), month: now.getMonth() })

  const body = (
    <>
      <div className={styles.weekdays} aria-hidden="true">
        {weekdays.map((day, index) => (
          <span
            key={`${day}-${index}`}
            className={clsx(styles.weekday, (mondayFirst ? index >= 5 : index === 0 || index === 6) && styles.weekend)}
          >
            {day}
          </span>
        ))}
      </div>
      <div className={styles.grid}>
        {cells.map(({ date, inMonth, today, weekend, marked }) => {
          const dayClasses = clsx(
            styles.day,
            !inMonth && styles.out,
            weekend && !today && styles.weekend,
            today && styles.today,
            // 可点日期 = 有会话的日期（跨月过去/未来的有会话日期同样可点）
            marked && styles.pickable
          )
          const label = new Intl.DateTimeFormat(locale, { dateStyle: 'full' }).format(date)
          const content = (
            <>
              {date.getDate()}
              {/* 今天已有圆标（高亮圆），不再重复叠会话点 */}
              {marked && !today ? <span className={styles.dot} aria-hidden="true" /> : null}
            </>
          )
          return (
            <span key={date.getTime()} className={styles.cell}>
              {marked ? (
                <button
                  type="button"
                  className={dayClasses}
                  title={label}
                  aria-label={`${label} · ${t('calendarPickDate')}`}
                  onClick={() => onPickDate?.(date)}
                >
                  {content}
                </button>
              ) : (
                <span className={dayClasses} title={label}>
                  {content}
                </span>
              )}
            </span>
          )
        })}
      </div>
      {isCurrentMonth ? null : (
        <button type="button" className={styles.todayBtn} onClick={goToday}>
          {t('calendarToday')}
        </button>
      )}
    </>
  )

  return (
    <section
      className={clsx(styles.calendar, galSkin && styles.gal)}
      aria-label={`${monthLabel} ${t('calendarToday')}`}
    >
      {collapsed ? (
        // 收起态：一行标题条，点击整条展开；箭头朝右示意可展开
        <button
          type="button"
          className={clsx(styles.bar, styles.barButton)}
          aria-expanded={false}
          onClick={() => setCalendarCollapsed(false)}
        >
          <span className={styles.title}>{monthLabel}</span>
          <span className={styles.chevron} aria-hidden="true">
            <IconChevronRightOutline14 />
          </span>
        </button>
      ) : (
        <>
          <div className={styles.header}>
            <button
              type="button"
              className={styles.nav}
              aria-label={t('calendarPrevMonth')}
              onClick={() => shift(-1)}
            >
              ‹
            </button>
            {/* 展开态：标题本身是收起开关，箭头随状态转向 */}
            <button
              type="button"
              className={clsx(styles.bar, styles.barButton, styles.headerToggle)}
              aria-expanded={true}
              onClick={() => setCalendarCollapsed(true)}
            >
              <span className={styles.title}>{monthLabel}</span>
              <span className={clsx(styles.chevron, styles.chevronDown)} aria-hidden="true">
                <IconChevronDownOutline14 />
              </span>
            </button>
            <button
              type="button"
              className={styles.nav}
              aria-label={t('calendarNextMonth')}
              onClick={() => shift(1)}
            >
              ›
            </button>
          </div>
          {/* 月历本体：展开时从上方轻滑淡入（transform/opacity 演出） */}
          <div className={styles.body}>{body}</div>
        </>
      )}
    </section>
  )
}
