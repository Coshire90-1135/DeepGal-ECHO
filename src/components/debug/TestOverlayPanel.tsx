import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { resolveTextProvider, setGalTestMode, useSettings } from '../../services/settings.js'
import { sessionPersona, useChatStore } from '../../services/chat/store.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { sanitizeGalText } from '../../services/gal/protocol.js'
import { useMemory, getLastMemoryInjectionChars } from '../../services/gal/memoryStore.js'
import { useMonitor } from '../../services/monitor.js'
import styles from './TestOverlayPanel.module.css'

/**
 * 测试模式 · 数据面板（原版 UI 模式浮层，v1.0.1 临时增补）。
 * 舞台模式的测试面板在 GalgameStage（带 vendor 实例数据）；这里给原版聊天界面
 * 同款能力：500ms 只读轮询各 store 快照 + 滚动记录重要数据变化（好感度结算、
 * 记忆增减、回合完成、调用结果），全部只读——不碰 store 写路径。
 * 面板可拖动（按住标题条）、可收起、右上角 × 直接关掉测试模式。
 * 舞台隐藏态（在舞台数据面板点「隐藏舞台」后舞台被卸载、改渲染普通界面）也挂这
 * 一块：标题条多一个「显示舞台」按钮 + 正文顶部一行状态提示，告诉用户当前不是
 * 纯净模式（人设/好感度协议仍在生效），并可一键回到舞台。
 */

const pad = (n: number) => String(n).padStart(2, '0')
const clockOf = (at: number): string => {
  const d = new Date(at)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

type EventRow = { key: string; at: number; text: string }

const EVENT_CAP = 40 // 流水条数上限（新的在顶）
const CHAT_LOG_CAP = 5 // 调用统计显示最近几条

/** 一帧只读快照：全部 getState() 直读，不订阅 store（避免每帧重渲染整个应用） */
const collect = () => {
  const settings = useSettings.getState()
  const chatState = useChatStore.getState()
  const session =
    chatState.activeId !== null && Object.hasOwn(chatState.sessionCache, chatState.activeId)
      ? chatState.sessionCache[chatState.activeId]
      : undefined
  const persona = sessionPersona(chatState.activeId)
  const visible = session ? getVisibleMessages(session) : []
  const provider = resolveTextProvider(settings)
  const memItems = useMemory.getState().memory.items
  const monitorChat = useMonitor.getState().entries.filter((entry) => entry.kind === 'chat')
  const stamps = visible
    .filter((m) => m.role === 'assistant' && typeof m.galAffection === 'number')
    .map((m) => (m.role === 'assistant' ? (m.galAffection as number) : 0))
  const lastStamp = stamps.length ? stamps[stamps.length - 1] : null
  const prevStamp = stamps.length > 1 ? stamps[stamps.length - 2] : null
  const affection =
    typeof session?.gal?.affection === 'number'
      ? Math.round(session.gal.affection)
      : persona?.affectionEnabled
        ? Math.round(persona.affectionInitial)
        : null
  const lastReply = [...visible].reverse().find((m) => m.role === 'assistant')
  /* 本轮协议标签（v0.2.2）：面板只读解析最后一条回答的**入库原文**——正文里的
     [emotion:…]/[affection+X] 被显示层剥掉，用户看不到，这一行用来核对「模型到底写没写」。
     纯净模式（galgameView=false）不注入协议，不解析（null）。 */
  const formatTags =
    settings.galgameView && persona && lastReply?.role === 'assistant'
      ? (() => {
          const rawText = lastReply.blocks
            .filter((block) => block.type === 'text')
            .map((block) => (block.type === 'text' ? block.text : ''))
            .join('')
          if (!rawText.trim()) {
            return null
          }
          const parsed = sanitizeGalText(rawText)
          return {
            emotions: parsed.emotions,
            affectionEnabled: !!persona.affectionEnabled,
            affection: parsed.affection,
          }
        })()
      : null
  return {
    activeId: chatState.activeId,
    title: session?.title || '',
    messageCount: session?.messages.length ?? 0,
    turns: visible.filter((m) => m.role === 'assistant').length,
    lastReplyId: lastReply?.id ?? null,
    formatTags,
    streaming:
      !!lastReply && (lastReply.status === 'streaming' || lastReply.status === 'pending'),
    affection,
    affectionDelta:
      lastStamp !== null && prevStamp !== null ? Math.round(lastStamp - prevStamp) : null,
    affectionPoints: stamps.length,
    personaName: persona?.name ?? '',
    affectionEnabled: !!persona?.affectionEnabled,
    memoryTotal: memItems.length,
    memoryArchived: memItems.filter((item) => item.archived).length,
    lastInjectChars: getLastMemoryInjectionChars(),
    providerName: provider.name,
    providerKind: provider.kind,
    model: provider.model || '',
    thinkingOn: settings.thinking,
    searchOn: settings.search,
    memoryOn: settings.memoryEnabled,
    monitorChatIds: monitorChat.slice(0, CHAT_LOG_CAP + 6).map((entry) => entry.id),
    monitorChatRows: monitorChat.slice(0, CHAT_LOG_CAP),
  }
}

type Snapshot = ReturnType<typeof collect>

/** 本轮标签文案（面板一行 + 事件流水共用）：缺项明确写「未写」——
 *  这样「模型没写」与「写了但正文里看不到」在面板上是两个不同的字符串 */
const formatTagsText = (tags: Snapshot['formatTags']): string => {
  if (!tags) {
    return '—'
  }
  const emotion = tags.emotions.length ? `表情 ${tags.emotions.join('、')}` : '表情未写'
  if (!tags.affectionEnabled) {
    return emotion
  }
  const affection = tags.affection.found
    ? tags.affection.current !== null
      ? `好感 校准 ${tags.affection.current}`
      : `好感 ${tags.affection.delta >= 0 ? '+' : ''}${tags.affection.delta}`
    : '好感未写'
  return `${emotion}｜${affection}`
}

const formatTagsMissing = (tags: Snapshot['formatTags']): boolean =>
  !!tags && (tags.emotions.length === 0 || (tags.affectionEnabled && !tags.affection.found))

export const TestOverlayPanel = ({
  stageHidden,
  onShowStage,
}: {
  /** 舞台隐藏态（galgameView 开 + 测试模式开 + 已在舞台面板点「隐藏舞台」）：
   *  面板多出「显示舞台」按钮与状态提示条；原版 UI 模式下恒 false，面板行为不变 */
  stageHidden: boolean
  /** 点「显示舞台」→ 隐藏态复位，App 重新挂载 GalgameStage 并按可见路径重演 */
  onShowStage: () => void
}) => {
  const t = useTranslate()
  const galgameView = useSettings((state) => state.galgameView)
  const [snap, setSnap] = useState<Snapshot>(() => collect())
  const [collapsed, setCollapsed] = useState(false)
  const [events, setEvents] = useState<EventRow[]>([])
  // 拖动位置：null = 默认右上角；拖过一次后切 left/top 锚定
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const prevRef = useRef<Snapshot | null>(null)
  const seenChatRef = useRef<Set<string>>(new Set())
  const dragRef = useRef<{ dx: number; dy: number } | null>(null)
  const eventSeq = useRef(0)

  useEffect(() => {
    const timer = setInterval(() => {
      // v0.2.5 性能：后台标签页不轮询（500ms 一次的 store 快照 + React 渲染没必要在后台跑）
      if (document.hidden) {
        return
      }
      const next = collect()
      const prev = prevRef.current
      const fresh: EventRow[] = []
      const push = (text: string) => {
        eventSeq.current += 1
        fresh.push({ key: `e${eventSeq.current}`, at: Date.now(), text })
      }
      if (prev) {
        // 滚动记录重要数据变化（只读推导，不动 store）
        if (next.affection !== null && prev.affection !== null && next.affection !== prev.affection) {
          push(`好感度 ${prev.affection} → ${next.affection}`)
        }
        if (next.memoryTotal !== prev.memoryTotal) {
          push(
            next.memoryTotal > prev.memoryTotal
              ? `记忆 +${next.memoryTotal - prev.memoryTotal}（共 ${next.memoryTotal}）`
              : `记忆 −${prev.memoryTotal - next.memoryTotal}（共 ${next.memoryTotal}）`
          )
        }
        if (next.activeId !== prev.activeId) {
          push(`切换会话：${next.title || '（新对话）'}`)
        }
        if (next.messageCount > prev.messageCount) {
          push(`新消息 +${next.messageCount - prev.messageCount}`)
        }
        // 新回答出现/切换版本时记一次标签核对结果（只在新回答 id 变化时记，不刷屏）
        if (next.lastReplyId && next.lastReplyId !== prev.lastReplyId && next.formatTags) {
          push(
            `${formatTagsMissing(next.formatTags) ? '本轮缺标签' : '本轮标签'}：${formatTagsText(next.formatTags)}`
          )
        }
        // 调用结果：监控台新条目（快照 id 与已见集合求差集，新→旧逐条入流水）
        const freshIds = next.monitorChatIds.filter((id) => !seenChatRef.current.has(id))
        if (freshIds.length > 0) {
          const rowById = new Map(next.monitorChatRows.map((entry) => [entry.id, entry]))
          for (const id of freshIds) {
            const entry = rowById.get(id)
            if (entry) {
              push(
                `调用 ${entry.provider}/${entry.model || '?'} ${(entry.ms / 1000).toFixed(1)}s ${
                  entry.ok ? '成功' : '失败'
                }`
              )
            }
          }
        }
        seenChatRef.current = new Set(next.monitorChatIds)
      } else {
        // 首帧：把已有调用记成已见，不倒灌历史
        for (const id of next.monitorChatIds) {
          seenChatRef.current.add(id)
        }
      }
      prevRef.current = next
      setSnap(next)
      if (fresh.length) {
        setEvents((list) => [...fresh, ...list].slice(0, EVENT_CAP))
      }
    }, 500)
    return () => clearInterval(timer)
  }, [])

  /** 标题条拖动（pointer capture，松手即停） */
  const onDragStart = (event: ReactPointerEvent) => {
    const target = event.currentTarget.closest(`.${styles.panel}`)
    if (!target) {
      return
    }
    const rect = target.getBoundingClientRect()
    dragRef.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top }
    setPos({ left: rect.left, top: rect.top })
    ;(event.target as HTMLElement).setPointerCapture(event.pointerId)
  }
  const onDragMove = (event: ReactPointerEvent) => {
    if (!dragRef.current) {
      return
    }
    const left = Math.max(0, Math.min(window.innerWidth - 80, event.clientX - dragRef.current.dx))
    const top = Math.max(0, Math.min(window.innerHeight - 40, event.clientY - dragRef.current.dy))
    setPos({ left, top })
  }
  const onDragEnd = () => {
    dragRef.current = null
  }

  const yesNo = (on: boolean) => (on ? '开' : '关')
  const row = (label: string, value: string) => (
    <div className={styles.row} key={label}>
      <span className={styles.key}>{label}</span>
      <span className={styles.val}>{value}</span>
    </div>
  )

  return (
    <div
      className={styles.panel}
      style={pos ? { left: pos.left, top: pos.top, right: 'auto' } : undefined}
    >
      <div
        className={styles.head}
        onPointerDown={onDragStart}
        onPointerMove={onDragMove}
        onPointerUp={onDragEnd}
        onPointerCancel={onDragEnd}
        onDoubleClick={() => setCollapsed((prev) => !prev)}
      >
        <span className={styles.headTitle}>测试模式 · 数据面板</span>
        {stageHidden ? (
          <button type="button" className={styles.headBtn} onClick={onShowStage}>
            {t('galTestShowStage')}
          </button>
        ) : null}
        <button
          type="button"
          className={styles.headBtn}
          onClick={() => setCollapsed((prev) => !prev)}
        >
          {collapsed ? '展开' : '收起'}
        </button>
        <button
          type="button"
          className={styles.headBtn}
          onClick={() => setGalTestMode(false)}
          aria-label="关闭测试模式"
        >
          ×
        </button>
      </div>
      {collapsed ? null : (
        <div className={styles.body}>
          {stageHidden ? <div className={styles.hiddenHint}>{t('galTestHiddenHint')}</div> : null}
          <div className={styles.group}>
            {row('会话', snap.title || '（无）')}
            {row('消息 / 回合', `${snap.messageCount} / ${snap.turns}`)}
            {row('回复状态', snap.streaming ? '流式中…' : '空闲')}
            {row(
              '人设',
              snap.personaName ? `${snap.personaName}${snap.affectionEnabled ? '' : '（未启好感）'}` : '（未启用）'
            )}
            {row(
              '好感度',
              snap.affection === null
                ? '—'
                : `${snap.affection}${
                    snap.affectionDelta !== null
                      ? `（上次 ${snap.affectionDelta >= 0 ? '+' : ''}${snap.affectionDelta}）`
                      : ''
                  } · 曲线 ${snap.affectionPoints} 点`
            )}
            {row(
              '本轮标签',
              snap.formatTags
                ? formatTagsText(snap.formatTags)
                : galgameView
                  ? '—（未启用人设，协议未注入）'
                  : '—（纯聊天模式，协议未注入）'
            )}
            {row('记忆（总数/归档）', `${snap.memoryTotal} / ${snap.memoryArchived}`)}
            {row('最近注入字数', snap.lastInjectChars > 0 ? String(snap.lastInjectChars) : '—')}
          </div>
          <div className={styles.group}>
            {row('供应商', `${snap.providerName}（${snap.providerKind}）`)}
            {row('模型', snap.model || '—')}
            {row('深度思考 / 搜索', `${yesNo(snap.thinkingOn)} / ${yesNo(snap.searchOn)}`)}
            {row('记忆注入', yesNo(snap.memoryOn))}
          </div>
          <div className={styles.group}>
            <div className={styles.groupTitle}>最近调用（监控台同步）</div>
            {snap.monitorChatRows.length === 0 ? (
              <div className={styles.emptyRow}>暂无对话调用</div>
            ) : (
              snap.monitorChatRows.map((entry) => (
                <div className={styles.logRow} key={entry.id}>
                  <span className={entry.ok ? styles.ok : styles.fail}>
                    {entry.ok ? '✓' : '✗'}
                  </span>
                  <span className={styles.logText}>
                    {clockOf(entry.at)} {entry.provider}/{entry.model || '?'}{' '}
                    {(entry.ms / 1000).toFixed(1)}s
                  </span>
                </div>
              ))
            )}
          </div>
          <div className={styles.group}>
            <div className={styles.groupTitle}>事件流水（自动记录）</div>
            {events.length === 0 ? (
              <div className={styles.emptyRow}>还没有变化——聊一轮试试</div>
            ) : (
              events.map((item) => (
                <div className={styles.logRow} key={item.key}>
                  <span className={styles.logTime}>{clockOf(item.at)}</span>
                  <span className={styles.logText}>{item.text}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  )
}
