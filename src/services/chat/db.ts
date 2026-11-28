import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { toSessionSummary, type Session, type SessionSummary } from './types.js'
// 只引类型不引实现：promptOverrides/promptAudit 运行时反过来 import 本文件的存取函数，
// 这里用 import type 让 tsc 编译后不产生运行时依赖（避免循环 import）
import type { PromptAuditEntry } from '../promptAudit.js'
import type { PromptOverridesDoc } from '../promptOverrides.js'

/** IndexedDB 存储结构版本；新增或调整存储、索引时递增。 */
const DB_VERSION = 14

/** 文件原件按附件的本地 id 存储，所有引用同一 id 的消息共用一份；用于缩略图、打开查看，以及没有 serverId 时补传。 */
export type StoredFile = {
  id: string
  blob: Blob
}

/** 文件引用留在摘要中，删除会话时通过索引判断原件是否仍被引用。 */
type StoredSessionSummary = SessionSummary & { fileIds: string[] }

interface ChatDB extends DBSchema {
  /** 当前使用的会话，界面读写都在这里 */
  sessions: { key: string; value: Session }
  sessionSummaries: {
    key: string
    value: StoredSessionSummary
    indexes: { fileIds: string }
  }
  /** 当前使用的文件原件 */
  files: { key: string; value: StoredFile }
  /**
   * Gal 生图（测试版）的成品图片原件：key = 消息里 galImage 块的 id，
   * 块只存引用不存图（与 files 表同款模式）；导出/导入会话不带走这些图。
   */
  genImages: { key: string; value: StoredFile }
  /**
   * 历史导入的暂存：导入过程中会话与原件只写入这两个存储，`sessions` / `files` 保持不变；
   * 全部校验通过后在一个事务中替换正式数据并清空暂存，失败时只清空暂存。
   */
  sessionsStaging: { key: string; value: Session }
  filesStaging: { key: string; value: StoredFile }
  /**
   * 提示词覆盖层的 IndexedDB 副本（v13）：整体一份文档，键固定 'active'。
   * localStorage 仍是主读写通道，这份副本用于「刷新/重开/换浏览器内核后仍在」，
   * 启动时按 updatedAt 取较新的一份合并（见 promptOverrides.ts）。
   */
  promptOverrides: { key: string; value: PromptOverridesDoc }
  /**
   * 每轮实际发送的提示词审计（v13）：key=id，at 建索引供按时间取最近若干条。
   * 只存清洗/截断后的文本，不存图片与文件原件。
   */
  promptAudits: { key: string; value: PromptAuditEntry; indexes: { at: number } }
  /**
   * 长期记忆（v14）：key='state' 为记忆库文档，key='counters' 为每会话注入计数。
   * localStorage 仅作快速启动的镜像；IndexedDB 才是权威副本。
   */
  memory: { key: string; value: MemoryDoc }
}

/** 记忆库持久文档（state/counters 共用；savedAt 用于与 localStorage 镜像比新旧） */
export type MemoryDoc = {
  savedAt: number
  value: unknown
}

let dbPromise: Promise<IDBPDatabase<ChatDB>> | null = null

const storedSummary = (session: Session): StoredSessionSummary => ({
  ...toSessionSummary(session),
  fileIds: [
    ...new Set(
      session.messages.flatMap((message) =>
        message.role === 'user' ? message.files.map((file) => file.id) : []
      )
    ),
  ],
})

const abortTransaction = (tx: { abort(): void }) => {
  try {
    tx.abort()
  } catch {
    // 事务已因请求失败中止。
  }
}

// 每个操作拿到连接后立即创建事务；IndexedDB 按创建顺序执行范围重叠的事务，读取总能看到之前发起的写入。
const getDB = () =>
  (dbPromise ??= openDB<ChatDB>('chat-demo', DB_VERSION, {
    upgrade(db, _oldVersion, _newVersion, tx) {
      // 初始化当前格式需要的存储与索引，不迁移旧消息。
      // genImages（v12）：Gal 生图成品原件；旧库升级时 onupgradeneeded 现建，无需数据迁移
      for (const name of ['sessions', 'files', 'sessionsStaging', 'filesStaging', 'genImages'] as const) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' })
        }
      }
      // v13：提示词双写副本（out-of-line key，单条 'active'）
      if (!db.objectStoreNames.contains('promptOverrides')) {
        db.createObjectStore('promptOverrides')
      }
      // v13：实际发送记录（id 主键 + at 索引，按时间清理最旧）
      if (!db.objectStoreNames.contains('promptAudits')) {
        db.createObjectStore('promptAudits', { keyPath: 'id' }).createIndex('at', 'at')
      }
      // v14：长期记忆库 + 每会话注入计数（out-of-line key：'state' / 'counters'）
      if (!db.objectStoreNames.contains('memory')) {
        db.createObjectStore('memory')
      }
      const summaries = db.objectStoreNames.contains('sessionSummaries')
        ? tx.objectStore('sessionSummaries')
        : db.createObjectStore('sessionSummaries', { keyPath: 'id' })
      if (!summaries.indexNames.contains('fileIds')) {
        summaries.createIndex('fileIds', 'fileIds', { multiEntry: true })
      }
    },
  }).catch((error: unknown) => {
    // 打开失败后允许界面重试，避免一直复用已拒绝的 Promise。
    dbPromise = null
    throw error
  }))

export const loadSessionSummaries = async (): Promise<SessionSummary[]> =>
  (await (await getDB()).getAll('sessionSummaries')).map(toSessionSummary)

export const loadSession = async (id: string): Promise<Session | undefined> =>
  (await getDB()).get('sessions', id)

/** 读取记忆库文档（state=记忆库 / counters=注入计数）；不存在返回 undefined */
export const loadMemoryDoc = async (id: 'state' | 'counters'): Promise<MemoryDoc | undefined> =>
  (await getDB()).get('memory', id)

/** 写入记忆库文档（IndexedDB 权威副本；调用方负责与 localStorage 镜像比 savedAt） */
export const saveMemoryDoc = async (
  id: 'state' | 'counters',
  doc: MemoryDoc
): Promise<void> => {
  await (await getDB()).put('memory', doc, id)
}

export const saveSession = async (session: Session, files: StoredFile[] = []): Promise<void> => {
  const summary = storedSummary(session)
  const tx = (await getDB()).transaction(['sessions', 'sessionSummaries', 'files'], 'readwrite')
  await Promise.all([
    (async () => {
      try {
        for (const file of files) {
          await tx.objectStore('files').put(file)
        }
        await tx.objectStore('sessions').put(session)
        await tx.objectStore('sessionSummaries').put(summary)
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/** 未打开的会话也可重命名，只读取该会话，原子更新详情和列表。 */
export const renameSession = async (id: string, title: string): Promise<void> => {
  const tx = (await getDB()).transaction(['sessions', 'sessionSummaries'], 'readwrite')
  await Promise.all([
    (async () => {
      try {
        const sessions = tx.objectStore('sessions')
        const session = await sessions.get(id)
        if (session) {
          session.title = title
          await sessions.put(session)
          await tx.objectStore('sessionSummaries').put(storedSummary(session))
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/** 未打开的会话也可置顶/取消置顶，只读取该会话，原子更新详情和列表；pinnedAt 为 null 时删除该字段。 */
export const pinSession = async (id: string, pinnedAt: number | null): Promise<void> => {
  const tx = (await getDB()).transaction(['sessions', 'sessionSummaries'], 'readwrite')
  await Promise.all([
    (async () => {
      try {
        const sessions = tx.objectStore('sessions')
        const session = await sessions.get(id)
        if (session) {
          if (pinnedAt === null) {
            delete session.pinnedAt
          } else {
            session.pinnedAt = pinnedAt
          }
          await sessions.put(session)
          await tx.objectStore('sessionSummaries').put(storedSummary(session))
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/** 删除会话，仅清理已无会话引用的本地原件；远端文件不删。 */
export const deleteSession = async (sessionId: string): Promise<void> => {
  const tx = (await getDB()).transaction(['sessions', 'sessionSummaries', 'files'], 'readwrite')
  await Promise.all([
    (async () => {
      try {
        const summaries = tx.objectStore('sessionSummaries')
        const summary = await summaries.get(sessionId)
        await tx.objectStore('sessions').delete(sessionId)
        await summaries.delete(sessionId)
        for (const id of summary?.fileIds ?? []) {
          if ((await summaries.index('fileIds').count(id)) === 0) {
            await tx.objectStore('files').delete(id)
          }
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

const putFiles = async (store: 'files' | 'filesStaging', files: StoredFile[]) => {
  const tx = (await getDB()).transaction(store, 'readwrite')
  await Promise.all([...files.map((file) => tx.store.put(file)), tx.done])
}

export const saveFiles = (files: StoredFile[]): Promise<void> => putFiles('files', files)

export const loadFile = async (id: string): Promise<Blob | undefined> =>
  (await (await getDB()).get('files', id))?.blob

/* ---------------- Gal 生图（测试版）成品图片 ---------------- */

/** 存一张生图成品（key = galImage 块 id；同 id 重传覆盖） */
export const saveGenImage = async (id: string, blob: Blob): Promise<void> => {
  await (await getDB()).put('genImages', { id, blob })
}

/** 读一张生图成品；没有（如换了浏览器/清了库）返回 undefined，展示层按失败兜底 */
export const loadGenImage = async (id: string): Promise<Blob | undefined> =>
  (await (await getDB()).get('genImages', id))?.blob

/** 删一张生图成品（当前无调用方，供后续清理引用时使用） */
export const deleteGenImage = async (id: string): Promise<void> => {
  await (await getDB()).delete('genImages', id)
}

/* ---------------- 提示词覆盖层副本 / 实际发送记录（v13） ---------------- */

/**
 * 读提示词覆盖层的 IndexedDB 副本。IndexedDB 不可用（隐私模式、库被清、初始化失败）
 * 时返回 undefined 而不是抛错——调用方必须静默降级回 localStorage。
 */
export const loadPromptOverridesDoc = async (): Promise<PromptOverridesDoc | undefined> => {
  try {
    return await (await getDB()).get('promptOverrides', 'active')
  } catch {
    return undefined
  }
}

/** 写提示词覆盖层副本（与 localStorage 双写；失败静默，localStorage 那份照常生效） */
export const savePromptOverridesDoc = async (doc: PromptOverridesDoc): Promise<void> => {
  try {
    await (await getDB()).put('promptOverrides', doc, 'active')
  } catch {
    // localStorage 是主通道：这里失败只是少一份备份，不影响功能
  }
}

/** 追加一条实际发送记录（清洗/截断/裁剪由 promptAudit 服务负责） */
export const savePromptAudit = async (entry: PromptAuditEntry): Promise<void> => {
  await (await getDB()).put('promptAudits', entry)
}

/** 读全部实际发送记录：新的在前（at 倒序；同毫秒用 id 兜底保证稳定） */
export const loadPromptAudits = async (): Promise<PromptAuditEntry[]> => {
  const all = await (await getDB()).getAll('promptAudits')
  return all.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1))
}

/** 只保留最近 keep 条：按 at 索引升序删最旧的，每次写入后调用 */
export const trimPromptAudits = async (keep: number): Promise<void> => {
  const all = await (await getDB()).getAllFromIndex('promptAudits', 'at')
  const excess = all.length - keep
  if (excess <= 0) {
    return
  }
  const tx = (await getDB()).transaction('promptAudits', 'readwrite')
  await Promise.all([...all.slice(0, excess).map((entry) => tx.store.delete(entry.id)), tx.done])
}

/** 清空实际发送记录 */
export const clearPromptAudits = async (): Promise<void> => {
  await (await getDB()).clear('promptAudits')
}

/** 清空导入暂存：开始导入前清除上次中断（如关闭页面）遗留的数据，导入失败后清除本次写入。 */
export const clearStaging = async (): Promise<void> => {
  const tx = (await getDB()).transaction(['sessionsStaging', 'filesStaging'], 'readwrite')
  await Promise.all([
    tx.objectStore('sessionsStaging').clear(),
    tx.objectStore('filesStaging').clear(),
    tx.done,
  ])
}

export const addStagingSession = async (session: Session): Promise<void> => {
  await (await getDB()).add('sessionsStaging', session)
}

export const saveStagingFiles = (files: StoredFile[]): Promise<void> =>
  putFiles('filesStaging', files)

/** 图片位于会话 JSON 之后；全部读完后回填具体 MIME，保留归档给出的 isImage 标识。 */
export const updateStagingFileTypes = async (types: ReadonlyMap<string, string>): Promise<void> => {
  const tx = (await getDB()).transaction('sessionsStaging', 'readwrite')
  await Promise.all([
    (async () => {
      for (let cursor = await tx.store.openCursor(); cursor; cursor = await cursor.continue()) {
        const session = cursor.value
        let changed = false
        for (const message of session.messages) {
          if (message.role !== 'user') {
            continue
          }
          for (const file of message.files) {
            const type = types.get(file.id) ?? ''
            if (file.mimeType !== type) {
              file.mimeType = type
              changed = true
            }
          }
        }
        if (changed) {
          await cursor.update(session)
        }
      }
    })(),
    tx.done,
  ])
}

/**
 * 导入完成后用暂存替换正式数据：同一事务中替换会话、摘要和原件，并清空暂存。
 * 逐条游标复制，同一时间只读取一条记录；事务失败时整体回滚，正式数据不变。
 */
export const commitStaging = async (): Promise<SessionSummary[]> => {
  const summaries: SessionSummary[] = []
  const tx = (await getDB()).transaction(
    ['sessions', 'sessionSummaries', 'files', 'genImages', 'sessionsStaging', 'filesStaging'],
    'readwrite'
  )
  const move = async (from: 'sessionsStaging' | 'filesStaging', to: 'sessions' | 'files') => {
    try {
      const target = tx.objectStore(to)
      await target.clear()
      if (to === 'sessions') {
        await tx.objectStore('sessionSummaries').clear()
      }
      for (
        let cursor = await tx.objectStore(from).openCursor();
        cursor;
        cursor = await cursor.continue()
      ) {
        await target.put(cursor.value)
        if (to === 'sessions') {
          const summary = storedSummary(cursor.value as Session)
          await tx.objectStore('sessionSummaries').put(summary)
          summaries.push(toSessionSummary(summary))
        }
      }
      await tx.objectStore(from).clear()
    } catch (error) {
      // 同步抛出的错误不会让事务自动回滚，需显式中止，避免只提交清空和部分移入。
      abortTransaction(tx)
      throw error
    }
  }
  // 导入是全量替换：生图成品不随导入带走，与 files 同款在提交前清空，避免残留孤儿
  const clearGenImages = async () => {
    try {
      await tx.objectStore('genImages').clear()
    } catch (error) {
      abortTransaction(tx)
      throw error
    }
  }
  await Promise.all([
    move('sessionsStaging', 'sessions'),
    move('filesStaging', 'files'),
    clearGenImages(),
    tx.done,
  ])
  // 直接返回本次提交的列表，调用方无需在替换成功后再发起可能失败的读取。
  return summaries
}

/** 本地存储失败不打断对话，只在控制台留痕 */
export const reportStorageError = (action: string) => (error: unknown) => {
  // eslint-disable-next-line no-console
  console.error(`[storage] ${action} failed`, error)
}
