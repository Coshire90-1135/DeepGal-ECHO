import { translate } from '../../i18n/index.js'
import { monthKey } from '../../utils/format.js'
import type { Locale } from '../settings.js'
import type { SessionSummary } from './types.js'

const DAY = 86_400_000

const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0)

/**
 * 月份分组的本地化标签：今年显示「11 月」/「November」，跨年补年份
 * （「2025 年 12 月」/「December 2025」），不再直接暴露 `2026-10` 这种机器键。
 */
const monthLabel = (time: number, now: number, locale: Locale): string => {
  const date = new Date(time)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return new Intl.DateTimeFormat(
    locale,
    sameYear ? { month: 'short' } : { year: 'numeric', month: 'short' }
  ).format(date)
}

/** 分组：置顶（最前，按置顶时间降序）/ 今天 / 昨天 / 7 天内 / 30 天内 / 按月（月份标签随语言与年份变化） */
export const groupSessions = (
  sessions: SessionSummary[],
  now: number,
  t = translate,
  locale: Locale = 'zh-CN'
) => {
  const groups: { key: string; label: string; sessions: SessionSummary[] }[] = []
  // 置顶会话从原时间分组中抽出，组成「置顶」组排最前；组内按置顶时间（而非更新时间）降序
  const pinned = sessions
    .filter((session) => session.pinnedAt !== undefined)
    .sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0))
  if (pinned.length > 0) {
    groups.push({ key: 'pinned', label: t('sessionPinnedGroupLabel'), sessions: pinned })
  }
  for (const session of sessions) {
    if (session.pinnedAt !== undefined) {
      continue
    }
    const diff = Math.floor((now - startOfDay(session.updatedAt)) / DAY)
    const key =
      diff <= 0
        ? 'sessionHistoryTimelineLabelToday'
        : diff <= 1
          ? 'sessionHistoryTimelineLabelYesterday'
          : diff < 7
            ? 'sessionHistoryTimelineLabel7days'
            : diff < 30
              ? 'sessionHistoryTimelineLabel30days'
              : null
    const groupKey = key ?? `month:${monthKey(session.updatedAt) ?? 'unknown'}`
    const last = groups.at(-1)
    if (last?.key === groupKey) {
      last.sessions.push(session)
    } else {
      groups.push({
        key: groupKey,
        label: key
          ? t(key)
          : monthLabel(session.updatedAt, now, locale) || t('sessionHistoryTimelineLabelEarlier'),
        sessions: [session],
      })
    }
  }
  return groups
}
