/**
 * v1.2.0：通知界面开合状态（zustand）。
 *
 * 层级（从下到上）：
 * - 通知中心（centerOpen）：二级页，打开就是通知记录列表；
 * - 通知会话（openPage + activeRecordId）：从中心点某条记录进入的对话页；
 * - 点系统通知：直接打开对应会话，中心垫在下面（关闭会话自然回到列表）。
 *
 * 页面取数自己走 records.*；这里只管导航与当前记录。
 */
import { create } from 'zustand'
import { localDateKey } from './records.js'
import { recordIdFor } from './records.js'
import { notifyNowDate } from './clock.js'

type NotifyUiState = {
  /** 通知中心二级页是否打开 */
  centerOpen: boolean
  /** 通知会话页是否打开 */
  openPage: boolean
  /** 当前打开的记录 id（skillId:dateKey） */
  activeRecordId?: string
}

export const useNotifyUi = create<NotifyUiState>(() => ({
  centerOpen: false,
  openPage: false,
}))

/** 打开通知中心（铃铛入口）；顺带收起可能残留的会话页 */
export const openCenter = (): void => {
  useNotifyUi.setState({ centerOpen: true, openPage: false, activeRecordId: undefined })
}

/** 关闭通知中心（未开会话时退回到 App 主界面） */
export const closeCenter = (): void => {
  useNotifyUi.setState({ centerOpen: false, openPage: false, activeRecordId: undefined })
}

/**
 * 打开某技能「当日」的通知会话。
 * 注意：record 不存在时不往库里写骨架——骨架记录会占住 pipeline 的「当日未跑过」
 * 门控位（记录存在即视为已跑），把当天真正的生成永久挡掉。页面按
 * record===undefined 渲染空态即可；生成中的记录 status='generating' 正常展示。
 */
export const openForSkill = (skillId: string): void => {
  useNotifyUi.setState({
    centerOpen: true,
    openPage: true,
    activeRecordId: recordIdFor(skillId, localDateKey(notifyNowDate())),
  })
}

/**
 * 打开指定记录（id 不存在也照样打开，页面自己处理缺失态；点通知进页走这里）。
 * 中心页垫在下面：关闭会话后回到通知记录列表，而不是直接回主界面。
 */
export const openRecord = (id: string): void => {
  useNotifyUi.setState({ centerOpen: true, openPage: true, activeRecordId: id })
}

/** 关闭通知会话（回到中心页；activeRecordId 清掉，下次打开不残留旧会话） */
export const closePage = (): void => {
  useNotifyUi.setState({ openPage: false, activeRecordId: undefined })
}
