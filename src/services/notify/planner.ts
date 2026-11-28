/**
 * v1.2.0：通知目标时刻计算（纯函数为主，scheduler/实验室共用）。
 *
 * 从 v1.1.x 的 scheduler.ts 抽出来，顺带补上「预生成」需要的能力：
 * - nextOccurrence：下一次触发点（每日技能/生日/自定义）；
 * - todayOccurrence：今天的目标时刻（即使已过，补跑判定用）；
 * - plannedTargets：当前所有启用技能的下一目标（带 dateKey/scheduledFor）；
 * - shouldPreGenerate：是否已进入「提前生成窗口」。
 *
 * 生日语义沿用旧实现：今年生日时刻还没过用今年，过了用明年；2-29 平年跳过。
 * 所有函数都接收 显式 now（调用方传 notifyNowDate()），保证实验室时间旅行可测。
 */
import { currentPersona } from '../persona/service.js'
import { useSettings } from '../settings.js'
import { isBirthdayToday } from '../../utils/birthday.js'
import type { CustomSkill, SkillId } from './types.js'
import type { NotifyConfigDoc } from './config.js'
import { NOTIFY_SKILL_IDS, isBuiltinSkillId } from './types.js'

export type Occurrence = {
  /** 目标时刻（本地 Date） */
  at: Date
  /** 事件日 YYYY-MM-DD（本地） */
  dateKey: string
}

/** 本地日期 YYYY-MM-DD（与 records.localDateKey 同口径；这里不 import 存储层保持纯函数） */
export const dateKeyOfDate = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`

/** HH:MM → 当日分钟数（比大小用） */
export const minutesOf = (time: string): number => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(time ?? '').trim())
  if (!match) {
    return 0
  }
  return Number(match[1]) * 60 + Number(match[2])
}

/** 当前时刻的当日分钟数 */
export const minutesOfNow = (now: Date): number => now.getHours() * 60 + now.getMinutes()

/** 今天 HH:MM（即使已过也返回今天；补跑与「事件日」判定用） */
export const todayOccurrence = (time: string, now: Date): Occurrence => {
  const minutes = minutesOf(time)
  const at = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    Math.floor(minutes / 60),
    minutes % 60,
    0,
    0
  )
  return { at, dateKey: dateKeyOfDate(at) }
}

/** 下一次每日触发点：今天 HH:MM 在未来 → 今天；已过 → 明天 */
export const nextDailyOccurrence = (time: string, now: Date): Occurrence => {
  const minutes = minutesOf(time)
  const at = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    Math.floor(minutes / 60),
    minutes % 60,
    0,
    0
  )
  if (at.getTime() <= now.getTime()) {
    at.setDate(at.getDate() + 1)
  }
  return { at, dateKey: dateKeyOfDate(at) }
}

/**
 * 下一次生日触发点：今年生日时刻还没过（含生日当天时刻未到）用今年，过了用明年；
 * 2-29 在平年自然跳过（Date 会滚到 3-1，这里按月日校验换年重试）。
 */
export const nextBirthdayOccurrence = (
  birthday: string,
  time: string,
  now: Date
): Occurrence | null => {
  const match = /^(\d{2})-(\d{2})$/.exec(birthday.trim())
  if (!match) {
    return null
  }
  const month = Number(match[1])
  const day = Number(match[2])
  const minutes = minutesOf(time)
  const hour = Math.floor(minutes / 60)
  const minute = minutes % 60
  for (let offset = 0; offset < 5; offset += 1) {
    const at = new Date(now.getFullYear() + offset, month - 1, day, hour, minute, 0, 0)
    // 2-29 平年滚成 3-1：月份/日期对不上说明这年没有这个日子，跳过
    if (at.getMonth() !== month - 1 || at.getDate() !== day) {
      continue
    }
    if (at.getTime() <= now.getTime()) {
      continue
    }
    return { at, dateKey: dateKeyOfDate(at) }
  }
  return null
}

/** 生日技能当天是否该跑（角色看人设生日，用户看设置里的生日；其余技能恒 true） */
export const birthdayHitToday = (skillId: string, now: Date): boolean => {
  if (skillId !== 'roleBirthday' && skillId !== 'userBirthday') {
    return true
  }
  const settings = useSettings.getState()
  const birthday =
    skillId === 'roleBirthday' ? (currentPersona()?.birthday ?? '') : settings.userBirthday
  return !!birthday.trim() && isBirthdayToday(birthday, now)
}

/**
 * 内置技能的下一次触发点：生日技能走生日计算（没设生日 / 永远没有匹配日 → null），
 * 其余走每日时刻。
 */
export const nextBuiltinOccurrence = (
  skillId: SkillId,
  time: string,
  now: Date
): Occurrence | null => {
  if (skillId === 'roleBirthday') {
    return nextBirthdayOccurrence(currentPersona()?.birthday ?? '', time, now)
  }
  if (skillId === 'userBirthday') {
    return nextBirthdayOccurrence(useSettings.getState().userBirthday, time, now)
  }
  return nextDailyOccurrence(time, now)
}

/** 单个技能（内置或自定义）的下一次触发点 */
export const nextOccurrenceFor = (
  skillId: string,
  config: NotifyConfigDoc,
  now: Date
): Occurrence | null => {
  if (isBuiltinSkillId(skillId)) {
    const skill = config.skills[skillId]
    if (!skill || !skill.enabled) {
      return null
    }
    return nextBuiltinOccurrence(skillId, skill.time, now)
  }
  const custom = config.custom.find((item) => item.id === skillId)
  if (!custom || !custom.enabled) {
    return null
  }
  return nextDailyOccurrence(custom.time, now)
}

/** 一个待处理目标：启用技能的下一触发点 + 该次生成要用的上下文开关 */
export type PlannedTarget = {
  skillId: string
  title: string
  at: Date
  dateKey: string
  useSearch: boolean
  useChatDigest: boolean
  custom?: CustomSkill
}

/** 单个目标的上下文开关：内置技能按定义固定，自定义技能读用户勾选 */
export const contextFlagsFor = (
  skillId: string,
  config: NotifyConfigDoc
): { useSearch: boolean; useChatDigest: boolean } => {
  if (isBuiltinSkillId(skillId)) {
    const skill = config.skills[skillId]
    return {
      useSearch: skill?.useSearch ?? false,
      // 睡前复盘要今日聊天摘录；其余内置技能不注入
      useChatDigest: skillId === 'goodnight',
    }
  }
  const custom = config.custom.find((item) => item.id === skillId)
  return {
    useSearch: custom?.useSearch ?? false,
    useChatDigest: custom?.useChatDigest ?? false,
  }
}

/**
 * 当前所有启用技能的下一目标（按触发时刻升序）。
 * 生日技能没设生日时自然没有目标；自定义技能排在后面由排序决定。
 */
export const plannedTargets = (config: NotifyConfigDoc, now: Date): PlannedTarget[] => {
  const targets: PlannedTarget[] = []
  for (const skillId of NOTIFY_SKILL_IDS) {
    const occurrence = nextOccurrenceFor(skillId, config, now)
    if (!occurrence) {
      continue
    }
    const flags = contextFlagsFor(skillId, config)
    targets.push({
      skillId,
      title: '',
      at: occurrence.at,
      dateKey: occurrence.dateKey,
      useSearch: flags.useSearch,
      useChatDigest: flags.useChatDigest,
    })
  }
  for (const custom of config.custom) {
    if (!custom.enabled) {
      continue
    }
    const occurrence = nextDailyOccurrence(custom.time, now)
    targets.push({
      skillId: custom.id,
      title: custom.title,
      at: occurrence.at,
      dateKey: occurrence.dateKey,
      useSearch: custom.useSearch,
      useChatDigest: custom.useChatDigest,
      custom,
    })
  }
  return targets.sort((a, b) => a.at.getTime() - b.at.getTime())
}

/** 是否进入提前生成窗口：目标在未来且距离不超过 leadHours（目标已过则 false） */
export const shouldPreGenerate = (target: PlannedTarget, now: Date, leadHours: number): boolean => {
  const distance = target.at.getTime() - now.getTime()
  return distance > 0 && distance <= leadHours * 3600_000
}
