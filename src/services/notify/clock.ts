/**
 * v1.2.0：通知链路的统一时钟。
 *
 * 通知模块里禁止直接 new Date() / Date.now()——实验室要时间旅行，模拟运行时把
 * 偏移加在 simNow() 上；真实环境回落到系统时钟。日期键口径仍由 records.ts 提供。
 */
import { simEnabled, simNow } from './sim.js'
import { localDateKey } from './records.js'

/** 当前通知时间（epoch ms）：模拟模式走时间旅行，真实环境走系统时钟 */
export const notifyNow = (): number => (simEnabled() ? simNow() : Date.now())

/** 当前通知时间（Date） */
export const notifyNowDate = (): Date => new Date(notifyNow())

/** 当前事件日 YYYY-MM-DD（本地时区） */
export const notifyTodayKey = (): string => localDateKey(notifyNowDate())

/** 指定时刻的事件日（预生成时用未来日期） */
export const dateKeyOf = (at: Date | number): string =>
  localDateKey(at instanceof Date ? at : new Date(at))
