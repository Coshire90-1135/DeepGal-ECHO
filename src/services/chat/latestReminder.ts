import { getRegionName, provinces, type UserLocation } from '../location.js'
import type { Locale } from '../settings.js'
import { formatDate } from '../../utils/format.js'
import { translate } from '../../i18n/index.js'
import { fillPrompt, resolvePrompt, toPromptTemplate } from '../promptOverrides.js'

const locationName = (location: UserLocation | null, locale: Locale): string => {
  if (!location) {
    return ''
  }
  if (location.region === 'CN' && locale === 'zh-CN') {
    const province = provinces.find((item) => item.code === location.province)
    const city = province?.cities.find((item) => item.code === location.city)
    return city?.name ?? province?.name ?? getRegionName('CN', locale)
  }
  return getRegionName(location.region, locale)
}

/** 模型约定的五项信息；日期与星期使用浏览器本地时区，避免 UTC 日期跨日。 */
export const createLatestReminder = (
  { locale, location }: { locale: Locale; location: UserLocation | null },
  now = new Date()
): string => {
  return [
    formatDate(now),
    new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(now),
    locationName(location, locale),
    'Web',
    translate('latestReminderLanguage'),
  ].join(',')
}

export type Clock = {
  /** 本地日期 YYYY-MM-DD */
  date: string
  /** 本地星期（长格式） */
  weekday: string
  /** 本地时间 HH:mm */
  time: string
  /** UTC 偏移，如 UTC+8 / UTC-5 */
  timeZone: string
  /** 省市级地名，未设置地点为空串 */
  place: string
}

const pad = (value: number, length = 2): string => String(value).padStart(length, '0')

const timeZoneOffset = (now: Date): string => {
  // getTimezoneOffset 返回「本地比 UTC 晚多少分钟」，东八区为 -480
  const minutes = -now.getTimezoneOffset()
  const sign = minutes >= 0 ? '+' : '-'
  const absolute = Math.abs(minutes)
  const hours = Math.floor(absolute / 60)
  const rest = absolute % 60
  return `UTC${sign}${hours}${rest ? `:${pad(rest)}` : ''}`
}

/** 读出本轮的真实本地时间；所有日期感知（system prompt / 检索上下文）共用这一份口径。 */
export const readClock = (
  { locale, location }: { locale: Locale; location: UserLocation | null },
  now = new Date()
): Clock => ({
  date: formatDate(now) ?? '',
  weekday: new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(now),
  time: new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now),
  timeZone: timeZoneOffset(now),
  place: locationName(location, locale),
})

/**
 * system prompt 里的【当前时间】块。
 * 存在的理由：聊天协议自带的 latest_reminder 只有 DeepSeek 官方端点认，
 * OpenAI 兼容路线会被剥掉；不显式注入的话，模型只能按训练截止日理解「最新」，
 * 联网搜索就会一直搜到几个月前的旧消息。
 */
export const createCurrentTimeBlock = (
  clockSource: { locale: Locale; location: UserLocation | null },
  now = new Date()
): string => {
  const clock = readClock(clockSource, now)
  // v0.1.13：内置文案可在监控台覆盖；{{place}} 只在该轮有地点时才带出「，位置：X」
  const template = resolvePrompt('currentTime', toPromptTemplate(translate('currentTimePrompt')))
  return fillPrompt(template, {
    date: clock.date,
    weekday: clock.weekday,
    time: clock.time,
    timeZone: clock.timeZone,
    place: clock.place ? translate('currentTimePlaceSuffix', { place: clock.place }) : '',
  })
}
