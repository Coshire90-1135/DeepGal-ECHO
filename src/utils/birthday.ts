/**
 * v1.1.0：生日工具（跨服务可复用）：MM-DD 校验与「今天是否生日」判定。
 * 角色生日（persona.birthday）与用户生日（settings.userBirthday）共用同一套格式，
 * 生日通知等后续功能直接 import 这里，不要再各写一份正则。
 */

/** MM-DD 格式校验：月 01-12，日 01-31（不做每月天数与闰年强校验，2-30 这类由注入侧自然跳过） */
export const BIRTHDAY_RE = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/

/** 任意输入 → 是否合法 MM-DD（容忍首尾空白） */
export const isValidBirthday = (value: unknown): value is string =>
  typeof value === 'string' && BIRTHDAY_RE.test(value.trim())

/** 闰年判定（格里高利历）：4 年一闰、百年不闰、四百年再闰 */
const isLeapYear = (year: number): boolean =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0

/**
 * 今天是否生日：MM-DD 与本地日期相等即命中。
 * 2-29 特例：平年顺延命中 2-28（闰年 2-29 正常命中），避免 2/29 生日的角色在平年永远不过生日。
 */
export const isBirthdayToday = (birthday: string, now: Date): boolean => {
  const match = BIRTHDAY_RE.exec(String(birthday ?? '').trim())
  if (!match) {
    return false
  }
  const month = Number(match[1])
  const day = Number(match[2])
  const nowMonth = now.getMonth() + 1
  const nowDay = now.getDate()
  if (month === nowMonth && day === nowDay) {
    return true
  }
  return month === 2 && day === 29 && nowMonth === 2 && nowDay === 28 && !isLeapYear(now.getFullYear())
}
