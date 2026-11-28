/**
 * v1.1.0：通知对话独立小库（IndexedDB `chatbox-notify`，与主聊天库 chat-demo 完全分开）。
 * v1.2.0：新增删除/过期清理/投递回执，供「通知中心二级页」与预生成投递使用。
 *
 * - 一个 store：`records`，keyPath=id（`skillId:dateKey`），createdAt 建索引供按时间取；
 * - 存取模式照 chat/db.ts：模块级连接 Promise、失败重置允许重试；每个操作即开即用事务；
 * - 读取侧全部容错（库不可用回 undefined/空数组），通知链路绝不能因为存储挂掉而抛错；
 * - 保留期按「事件日 dateKey」算，不按 createdAt——提前一晚生成的通知不会缩短寿命。
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { NotifyRecord, NotifyTurn } from './types.js'

const DB_VERSION = 1

interface NotifyDB extends DBSchema {
  records: {
    key: string
    value: NotifyRecord
    indexes: { createdAt: number }
  }
}

let dbPromise: Promise<IDBPDatabase<NotifyDB>> | null = null

const getDB = () =>
  (dbPromise ??= openDB<NotifyDB>('chatbox-notify', DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('records')) {
        db.createObjectStore('records', { keyPath: 'id' }).createIndex('createdAt', 'createdAt')
      }
    },
  }).catch((error: unknown) => {
    // 打开失败后允许重试，避免一直复用已拒绝的 Promise（照 chat/db.ts 同款处理）
    dbPromise = null
    throw error
  }))

/** 记录 id：skillId:本地日期（一天一条，记录的存在本身就是「当日已跑」的标记） */
export const recordIdFor = (skillId: string, dateKey: string): string => `${skillId}:${dateKey}`

/** 本地日期 YYYY-MM-DD（不用 UTC 口径，避免跨日误判；全链路共用这一份） */
export const localDateKey = (now = new Date()): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

/** 写入/覆盖一条记录（pipeline 用：generating → ready/error 的两段式落盘） */
export const upsertRecord = async (record: NotifyRecord): Promise<void> => {
  await (await getDB()).put('records', record)
}

/** 读一条记录；库不可用/不存在回 undefined */
export const getRecord = async (id: string): Promise<NotifyRecord | undefined> => {
  try {
    return await (await getDB()).get('records', id)
  } catch {
    return undefined
  }
}

/** 全部记录，createdAt 倒序（新的在前）；库不可用回空数组 */
export const listRecords = async (): Promise<NotifyRecord[]> => {
  try {
    const all = await (await getDB()).getAll('records')
    return all.sort((a, b) => b.createdAt - a.createdAt)
  } catch {
    return []
  }
}

/** 追加一条对话消息（追加式完整对话；库不可用时静默失败） */
export const appendTurn = async (
  id: string,
  turn: NotifyTurn
): Promise<NotifyRecord | undefined> => {
  try {
    const db = await getDB()
    const record = await db.get('records', id)
    if (!record) {
      return undefined
    }
    const next: NotifyRecord = { ...record, turns: [...record.turns, turn] }
    await db.put('records', next)
    return next
  } catch {
    return undefined
  }
}

/** 标记对话已关闭（不再计入未读） */
export const markClosed = async (id: string): Promise<void> => {
  try {
    const db = await getDB()
    const record = await db.get('records', id)
    if (record && !record.closed) {
      await db.put('records', { ...record, closed: true })
    }
  } catch {
    // 静默：下次打开列表会重新计算
  }
}

/** 标记已打开（刷新 lastOpenedAt；未读判定以此为准） */
export const markOpened = async (id: string): Promise<void> => {
  try {
    const db = await getDB()
    const record = await db.get('records', id)
    if (record) {
      await db.put('records', { ...record, lastOpenedAt: Date.now() })
    }
  } catch {
    // 静默
  }
}

/** 删除一条记录（通知中心手动删除 / 清理用；库不可用时静默） */
export const deleteRecord = async (id: string): Promise<void> => {
  try {
    await (await getDB()).delete('records', id)
  } catch {
    // 静默：下次打开列表会重新计算
  }
}

/** 批量删除记录（逐个删，单条失败不影响其他） */
export const deleteRecords = async (ids: string[]): Promise<void> => {
  if (ids.length === 0) {
    return
  }
  try {
    const db = await getDB()
    const tx = db.transaction('records', 'readwrite')
    await Promise.all([...ids.map((id) => tx.store.delete(id)), tx.done])
  } catch {
    // 事务失败时退回逐条删，保证能删多少是多少
    for (const id of ids) {
      await deleteRecord(id)
    }
  }
}

/** 局部更新一条记录（投递回执 / 预生成标记用）；记录不存在时静默 */
export const patchRecord = async (
  id: string,
  patch: Partial<NotifyRecord>
): Promise<NotifyRecord | undefined> => {
  try {
    const db = await getDB()
    const record = await db.get('records', id)
    if (!record) {
      return undefined
    }
    const next: NotifyRecord = { ...record, ...patch, id: record.id }
    await db.put('records', next)
    return next
  } catch {
    return undefined
  }
}

/** 回填投递时刻（原生回执 / 补发 / 前台立即投递共用） */
export const markDelivered = async (
  id: string,
  input: { at: number; via: NonNullable<NotifyRecord['deliveredVia']> }
): Promise<void> => {
  const record = await getRecord(id)
  if (!record) {
    return
  }
  // 已有更早的投递时刻就不覆盖（原生回执可能晚于补发）
  if (record.deliveredAt && record.deliveredAt <= input.at) {
    return
  }
  await patchRecord(id, { deliveredAt: input.at, deliveredVia: input.via })
}

/** 全部标为已读（通知中心「全部已读」）：closed=true + lastOpenedAt=now */
export const markAllClosed = async (now = Date.now()): Promise<number> => {
  const records = await listRecords()
  let count = 0
  for (const record of records) {
    if (record.closed) {
      continue
    }
    // 未来预生成记录不参与「全部已读」，否则到点后不会出现未读提示
    if (!record.deliveredAt && record.scheduledFor && record.scheduledFor > now) {
      continue
    }
    await patchRecord(record.id, { closed: true, lastOpenedAt: now })
    count += 1
  }
  return count
}

/**
 * 过期清理：删除「事件日」早于 `今天 - retentionDays` 的记录。
 * retentionDays<=0 表示永不自动删除；dateKey 解析失败时退回 createdAt 判断。
 * 返回删除条数（通知中心打开时用来提示「已清理 N 条」）。
 */
export const cleanupExpired = async (
  retentionDays: number,
  today: Date = new Date()
): Promise<number> => {
  if (!(retentionDays > 0)) {
    return 0
  }
  const cutoff = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  cutoff.setDate(cutoff.getDate() - retentionDays)
  const cutoffEpoch = cutoff.getTime()
  const records = await listRecords()
  const expired: string[] = []
  for (const record of records) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(record.dateKey)
    if (match) {
      const day = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime()
      if (day < cutoffEpoch) {
        expired.push(record.id)
      }
      continue
    }
    if (record.createdAt < cutoffEpoch) {
      expired.push(record.id)
    }
  }
  await deleteRecords(expired)
  return expired.length
}

/** 记录总条数（设置页展示 / 清理后刷新） */
export const countRecords = async (): Promise<number> => (await listRecords()).length

/**
 * 未读条数：closed=false 且 lastOpenedAt 早于最后一条 char turn 的时刻。
 * 没有任何 char turn 的记录（error/generating）不算未读——没内容可看就没有红点。
 */
export const unreadCount = async (now = Date.now()): Promise<number> => {
  const records = await listRecords()
  let count = 0
  for (const record of records) {
    if (record.closed) {
      continue
    }
    // 预生成但还没到点的记录不算未读（通知还没弹，用户没得看）
    if (!record.deliveredAt && record.scheduledFor && record.scheduledFor > now) {
      continue
    }
    let lastCharAt = 0
    for (const turn of record.turns) {
      if (turn.role === 'char') {
        lastCharAt = turn.at
      }
    }
    if (lastCharAt === 0) {
      continue
    }
    if (!record.lastOpenedAt || record.lastOpenedAt < lastCharAt) {
      count += 1
    }
  }
  return count
}
