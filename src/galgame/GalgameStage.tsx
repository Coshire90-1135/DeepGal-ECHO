/**
 * Galgame 舞台驱动：把 vendor 舞台（老插件直搬）接到 chat store 上。
 * 回合推进循环照抄插件 content.js 的 handleUpdate/handleEnd——表情标签随
 * 分段切立绘、好感度/引用等标签在进分段前剥掉、consumed 指针支持文本回退收敛。
 * 会话切换用 setHistory 一次性重演；新剧情开场白在 store 层生成，这里照常展示。
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import './vendor/galEngine.js'
import './vendor/galStage.js'
import './overlay.css'
import { useStageVisibility } from './stageVisibility.js'
import {
  newChat,
  regenerateReply,
  selectMessageVersion,
  sendMessage,
  sessionPersona,
  useChatStore,
} from '../services/chat/store.js'
import { getVisibleMessages } from '../services/chat/branches.js'
import {
  addDraftFiles,
  getDraft,
  removeDraftAttachment,
  setDraftText,
  waitForDraftUploads,
} from '../services/chat/drafts.js'
import { openSettings } from '../components/settings/settingsDialogState.js'
import { Lightbox } from '../components/base/Lightbox.js'
import { closeMobileSider, openMobileSider, useMobileSider } from '../components/sider/mobileSiderState.js'
import { useIsMobile } from '../app/viewport.js'
import { usePersonaStore, upsertPersona } from '../services/persona/service.js'
import { EMOTION_KEYS, type Persona } from '../services/persona/types.js'
import {
  setGalCharPos,
  setGalCharScale,
  setGalTestMode,
  setSearch,
  setSiderCollapsed,
  useSettings,
} from '../services/settings.js'
import { classifyStatus } from '../services/api/errors.js'
import {
  AFFECTION_MIN,
  applyAffectionDelta,
  extractAffection,
  hideGalImageTagsForDisplay,
} from '../services/gal/protocol.js'
import { assistantTextOf } from '../services/gal/affectionPath.js'
import { memoryScore, stripMemoMarkers } from '../services/gal/memory.js'
import {
  getLastMemoryInjectionChars,
  onMemoryNotice,
  useMemory,
  type MemoryNoticeEntry,
} from '../services/gal/memoryStore.js'
import { loadGenImage } from '../services/chat/db.js'
import { onGalImageDone, type GalImageNotice } from '../services/chat/store.js'
import { useTranslate } from '../i18n/index.js'
import { startRecording, type Recording } from '../services/speech/recorder.js'
import { transcribe } from '../services/api/speech.js'
import { speakTextLine, stopReadAloud, toggleReadAloud } from '../services/speech/readAloud.js'
import { showToast } from '../components/base/toastState.js'
import type { AssistantMessage, Session, UserMessage } from '../services/chat/types.js'
import { dataUrlToFile } from '../utils/dataUrl.js'
import { useUploads } from '../services/attachments.js'

/* eslint-disable @typescript-eslint/no-explicit-any -- vendor 舞台无类型，直通 any */
type Stage = any

const DSHG = (): any => (self as { DSHG?: unknown }).DSHG
/* eslint-enable @typescript-eslint/no-explicit-any */

/** 独占一行的合法表情标签（交给分段器随行切换，不立即抢跑） */
const hasStandaloneEmotionTag = (text: string): boolean =>
  String(text || '')
    .split('\n')
    .some((line) => /^\[[ \t]*emotion[ \t]*[:：][^\]\t\n]*\][ \t]*$/i.test(line))

type TurnState = { id: string; consumed: number; seenPrefix: string; pending: string; ended: boolean }

/** 最后一条回答的兄弟版本信息（原版聊天 UI 的 BranchSwitcher 数据）：同一问题
 *  下的多个回答按时间排序，stage 用它渲染 ‹ k/n › 翻页器 */
const siblingInfo = (session: Session | undefined, message: AssistantMessage) => {
  if (!session) {
    return null
  }
  const siblings = session.messages
    .filter((m) => m.role === 'assistant' && m.parentId === message.parentId)
    .sort((a, b) => a.createdAt - b.createdAt)
  if (siblings.length <= 1) {
    return null
  }
  const index = siblings.findIndex((m) => m.id === message.id)
  return index < 0 ? null : { index, count: siblings.length }
}

/** 回答里的检索来源（协议形状的服务端工具块，含预搜路线的合成块与
 *  OpenRouter 流内 annotations 归并块）：舞台来源条只认 {title,url}/{error} */
const searchSources = (message: AssistantMessage): { title?: string; url?: string; error?: string }[] => {
  const out: { title?: string; url?: string; error?: string }[] = []
  for (const block of message.blocks) {
    if (block.type !== 'web_search_tool_result') {
      continue
    }
    for (const item of block.content) {
      if (item.type === 'web_search_result') {
        out.push({ title: item.title, url: item.url })
      } else if (item.type === 'web_search_tool_result_error') {
        out.push({ error: '检索失败' })
      }
    }
  }
  return out
}

/**
 * 单条消息好感度标签解析缓存：computeCurve 在流式期间每帧都会跑（session 每帧
 * 都是新快照）。缓存「标签本身」而不是绝对值——绝对值依赖 carry，分支切换后
 * carry 变了，缓存绝对值会让曲线沿用另一条分支的值。
 * key 校验正文长度（流式尾部增长时失效，完结消息恒命中）。
 */
type AffectionTagParse = {
  textLen: number
  found: boolean
  delta: number
  current: number | null
}
const affectionParseCache = new Map<string, AffectionTagParse>()

const parseAffectionCached = (message: AssistantMessage): AffectionTagParse => {
  const text = assistantTextOf(message)
  const cached = affectionParseCache.get(message.id)
  if (cached && cached.textLen === text.length) {
    return cached
  }
  const parsed = extractAffection(text)
  const value: AffectionTagParse = {
    textLen: text.length,
    found: parsed.found,
    delta: parsed.delta,
    current: parsed.current,
  }
  // 缓存上限：长会话里删过的/切走的会话不会自己消失，超了按插入顺序淘汰最旧的
  if (affectionParseCache.size > 600) {
    const oldest = affectionParseCache.keys().next().value
    if (oldest !== undefined) {
      affectionParseCache.delete(oldest)
    }
  }
  affectionParseCache.set(message.id, value)
  return value
}

/** 好感度曲线取值（用户钦定语义：跟随当前正在看的版本）：按可见剧情路径
 *  （getVisibleMessages，分支切换/重演后可见路径变了曲线自然跟着变）从头到尾
 *  逐条累计 assistant 消息：
 *  - v1.2.1：优先解析正文标签（旧数据/被串档污染的历史戳都能自愈），标签是
 *    绝对值取 C、增量按 carry+delta；没有标签才回退 galAffection 戳；
 *  - 续写消息（galAffectionLocked）用结算时的绝对值，不再按正文逐标签重算
 *    （续写正文同时含旧段与新段标签，重算会少算旧段）；
 *  - stopped/error 回合不解析标签（从未结算），有戳也只保留戳的 carry。
 *  X 轴即回合 1..n。未开启好感度（没人设或 affectionEnabled=false）→ null。 */
const computeCurveRaw = (
  session: Session | undefined,
  persona: Persona | undefined
): number[] | null => {
  if (!persona?.affectionEnabled) {
    return null
  }
  const points: number[] = []
  let current =
    typeof persona.affectionInitial === 'number' && Number.isFinite(persona.affectionInitial)
      ? persona.affectionInitial
      : 0
  if (!session) {
    return points
  }
  for (const message of getVisibleMessages(session)) {
    if (message.role !== 'assistant') {
      continue
    }
    const assistant = message as AssistantMessage
    const stamp =
      typeof assistant.galAffection === 'number' && Number.isFinite(assistant.galAffection)
        ? Math.round(assistant.galAffection)
        : undefined
    let settled: number | undefined
    if (assistant.galAffectionLocked === true) {
      settled = stamp
    } else if (assistant.status === 'done') {
      const parsed = parseAffectionCached(assistant)
      if (parsed.current !== null && Number.isFinite(parsed.current)) {
        settled = Math.max(AFFECTION_MIN, Math.round(parsed.current))
      } else if (parsed.found) {
        settled = applyAffectionDelta(current, parsed.delta)
      }
    }
    if (settled === undefined) {
      settled = stamp
    }
    if (settled !== undefined) {
      current = settled
    }
    points.push(current)
  }
  return points
}

/**
 * v0.2.5 性能：曲线每帧都会被收藏度浮层/测试面板重算，长会话是 O(全部历史)。
 * 用 O(1) 签名（会话 id + 消息数 + 当前好感 + 末条回答状态/结算戳 + 初始值）缓存
 * 上一次结果：流式期间签名不变直接复用；结算/换分支/换会话才会重算。
 */
let curveCache: { sig: string; value: number[] | null } | null = null

const computeCurve = (
  session: Session | undefined,
  persona: Persona | undefined
): number[] | null => {
  if (!persona?.affectionEnabled) {
    return null
  }
  const visible = session ? getVisibleMessages(session) : []
  const last = visible.at(-1)
  const sig = [
    session?.id ?? '',
    visible.length,
    last?.id ?? '',
    last?.role === 'assistant'
      ? `${last.status}:${last.galAffection ?? ''}:${last.galAffectionLocked ? 1 : 0}`
      : '',
    persona.affectionInitial,
  ].join('|')
  if (curveCache && curveCache.sig === sig) {
    return curveCache.value
  }
  const value = computeCurveRaw(session, persona)
  curveCache = { sig, value }
  return value
}

/** 场景库推入舞台的 id 派生规则：优先场景名（PersonaEditor 里命名的场景），
 *  无名场景用索引派生 bg0/bg1…（与推入顺序绑定，同一人设内稳定）。id 同时
 *  是舞台 setMeta bgs 高亮的反查锚点 */
const sceneIdFor = (bg: { name: string }, index: number): string => bg.name || `bg${index}`

/** 当前选中场景 id：按 persona.background 的 src 在 backgrounds 里反查，
 *  src 相等取其派生 id；不匹配（旧版直填图/无背景/图被删）传空串——舞台浮层
 *  的「无背景」项或按 src 退回比对兜底 */
const currentSceneId = (persona: Persona | undefined): string => {
  const backgrounds = persona?.backgrounds ?? []
  for (let i = 0; i < backgrounds.length; i++) {
    if (backgrounds[i].src && backgrounds[i].src === persona?.background) {
      return sceneIdFor(backgrounds[i], i)
    }
  }
  return ''
}

/* ------------------------------------------------------------ 测试模式（v0.2.0） */

/* v1.0.1：开关持久化搬进 settings（galTestMode，键沿用 chatbox:gal-testmode），
   设置页「通用设置」与舞台 ⋯ 菜单双入口共用同一个开关 */

const TEST_SNAPSHOT_MS = 500 // 数据面板轮询间隔
const TEST_LINE_PREVIEW = 40 // 台词预览截断字数

/** 数据面板一帧的运行时快照 */
type GalTestSnapshot = {
  emotion: string
  affection: number | null
  affectionDelta: number | null
  memoryCount: number
  lastInjectChars: number
  turns: number
  consumed: number
  seenLen: number
  sceneId: string
  sceneBg: boolean
  charPos: { x: number; y: number } | null
  charScale: number | null
  branch: { index: number; count: number } | null
  linePreview: string
  typewriter: boolean
  cps: number
  queueLength: number
  /** v0.2.5 自动朗读生效态（设置开 + 有 DeepSeek Key） */
  autoRead: boolean
}

/** 收集一帧快照：vendor getState（情绪/分支/立绘/打字机/队列/正在打的台词）
 *  + 驱动层 turnRef（consumed 指针）+ chat/persona/memory store + 曲线增量 */
const collectTestSnapshot = (stage: Stage | null, turn: TurnState | null): GalTestSnapshot => {
  const s = stage?.getState?.() ?? null
  const settings = useSettings.getState()
  const chatState = useChatStore.getState()
  const session =
    chatState.activeId !== null && Object.hasOwn(chatState.sessionCache, chatState.activeId)
      ? chatState.sessionCache[chatState.activeId]
      : undefined
  const persona = sessionPersona(chatState.activeId)
  const visible = session ? getVisibleMessages(session) : []
  const curve = session ? computeCurve(session, persona) : null
  // v1.2.1：显示值直接取曲线末点（与曲线同源），不再读可能串档的 session.gal 缓存
  const affectionValue =
    curve && curve.length > 0
      ? curve[curve.length - 1]
      : (session?.gal?.affection ?? persona?.affectionInitial)
  const affectionDelta =
    curve && curve.length > 1
      ? curve[curve.length - 1] - curve[curve.length - 2]
      : curve && curve.length === 1
        ? curve[0] - (persona?.affectionInitial ?? 0)
        : null
  const lastAssistant = [...visible].reverse().find((m) => m.role === 'assistant')
  const lineSource =
    (s?.currentLine as string | undefined) ||
    (lastAssistant ? assistantRawText(lastAssistant as AssistantMessage) : '')
  const linePreview = Array.from(lineSource.replace(/\s+/g, ' ').trim())
    .slice(-TEST_LINE_PREVIEW)
    .join('')
  return {
    emotion: String(s?.emotion ?? '') || '',
    affection:
      persona?.affectionEnabled && typeof affectionValue === 'number'
        ? Math.round(affectionValue)
        : null,
    affectionDelta: persona?.affectionEnabled ? affectionDelta : null,
    memoryCount: useMemory.getState().memory.items.length,
    lastInjectChars: getLastMemoryInjectionChars(),
    turns: visible.filter((m) => m.role === 'assistant').length,
    consumed: turn?.consumed ?? 0,
    seenLen: turn?.seenPrefix?.length ?? 0,
    sceneId: String(s?.bgs ?? ''),
    sceneBg: !!(persona?.background || s?.bgImage),
    charPos: (s?.charPos as { x: number; y: number } | null) ?? null,
    charScale: typeof s?.charScale === 'number' ? s.charScale : null,
    branch: (s?.branch as { index: number; count: number } | null) ?? null,
    linePreview,
    typewriter: !!s?.typewriter,
    cps: Number(s?.cps) || 0,
    queueLength: Number(s?.queueLength ?? 0),
    autoRead: !!(settings.galAutoRead && settings.apiKey),
  }
}

/** 测试模式数据面板：舞台右上角浮层，等宽字体深底，点标题收起为一条；
 *  500ms 轮询刷新，不打断演出与回合推进。「隐藏舞台」= 上报 hidden 让 App 卸载
 *  本组件改渲染普通聊天界面（面板随舞台一起卸载；「显示舞台」由 App 侧的
 *  TestOverlayPanel 负责），这里不再维护隐藏/显示两态文案 */
/** 测试面板拖动位置的本地存储键（只影响调试面板，不进 settings 参与配置同步） */
const GAL_DEBUG_POS_KEY = 'chatbox:gal-debug-pos'

const readDebugPanelPos = (): { left: number; top: number } | null => {
  try {
    const raw = JSON.parse(localStorage.getItem(GAL_DEBUG_POS_KEY) ?? 'null') as
      | { left?: unknown; top?: unknown }
      | null
    if (raw && typeof raw === 'object') {
      const left = Number(raw.left)
      const top = Number(raw.top)
      if (Number.isFinite(left) && Number.isFinite(top)) {
        return { left, top }
      }
    }
  } catch {
    // 坏数据当默认位置
  }
  return null
}

const GalTestPanel = ({
  stageRef,
  turnRef,
  onHideStage,
}: {
  stageRef: { current: Stage | null }
  turnRef: { current: TurnState | null }
  onHideStage: () => void
}) => {
  const t = useTranslate()
  const [snap, setSnap] = useState<GalTestSnapshot>(() => collectTestSnapshot(stageRef.current, turnRef.current))
  const [collapsed, setCollapsed] = useState(false)
  /* v0.2.5：面板可拖动（用户要求「测试模式的悬浮球能改变位置」）——按住标题条拖，
     位置存 localStorage，下次打开测试模式还在原处；拖动中不响应点击展开/收起 */
  const [pos, setPos] = useState<{ left: number; top: number } | null>(readDebugPanelPos)
  const dragRef = useRef<{
    dx: number
    dy: number
    startX: number
    startY: number
    moved: boolean
  } | null>(null)
  const skipClickRef = useRef(false)
  useEffect(() => {
    const timer = setInterval(() => {
      // 后台标签页不轮询（少一次每 500ms 的 store 快照 + React 渲染）
      if (document.hidden) {
        return
      }
      setSnap(collectTestSnapshot(stageRef.current, turnRef.current))
    }, TEST_SNAPSHOT_MS)
    return () => clearInterval(timer)
  }, [stageRef, turnRef])
  const clampPos = (left: number, top: number) => ({
    left: Math.max(4, Math.min(window.innerWidth - 80, left)),
    top: Math.max(4, Math.min(window.innerHeight - 40, top)),
  })
  const onHeadPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return
    }
    const panel = event.currentTarget.closest('.gal-debug-panel') as HTMLElement | null
    if (!panel) {
      return
    }
    const rect = panel.getBoundingClientRect()
    dragRef.current = {
      dx: event.clientX - rect.left,
      dy: event.clientY - rect.top,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // 合成事件/已释放的指针：没有 capture 也能靠元素上的 move/up 继续拖
    }
  }
  const onHeadPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) {
      return
    }
    // 超过 3px 才算拖动，避免点击展开时手抖把面板挪动
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 3) {
      drag.moved = true
    }
    if (drag.moved) {
      setPos(clampPos(event.clientX - drag.dx, event.clientY - drag.dy))
    }
  }
  const onHeadPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    dragRef.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // 指针已释放：忽略
    }
    if (!drag?.moved) {
      return
    }
    // 拖动结束：吞掉这一次 click（否则松手会顺带收起/展开面板）
    skipClickRef.current = true
    const next = clampPos(event.clientX - drag.dx, event.clientY - drag.dy)
    setPos(next)
    try {
      localStorage.setItem(GAL_DEBUG_POS_KEY, JSON.stringify(next))
    } catch {
      // 存储不可用时只在本次会话生效
    }
  }
  const row = (key: string, value: string) => (
    <div className="gal-debug-row" key={key}>
      <span className="gal-debug-key">{key}</span>
      <span className="gal-debug-val">{value}</span>
    </div>
  )
  return (
    <div
      className="gal-debug-panel"
      style={pos ? { left: pos.left, top: pos.top, right: 'auto' } : undefined}
    >
      <div
        className="gal-debug-head"
        role="button"
        tabIndex={0}
        title={t('galTestPanelDragHint')}
        onPointerDown={onHeadPointerDown}
        onPointerMove={onHeadPointerMove}
        onPointerUp={onHeadPointerUp}
        onPointerCancel={onHeadPointerUp}
        onClick={() => {
          if (skipClickRef.current) {
            skipClickRef.current = false
            return
          }
          setCollapsed((c) => !c)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            setCollapsed((c) => !c)
          }
        }}
      >
        <span className="gal-debug-arrow">{collapsed ? '▸' : '▾'}</span>
        <span>{t('galTestPanelTitle')}</span>
      </div>
      {!collapsed ? (
        <div className="gal-debug-body">
          {row(t('galTestLabelEmotion'), snap.emotion || '—')}
          {row(
            t('galTestLabelAffection'),
            snap.affection === null
              ? '—'
              : `${snap.affection}（Δ ${snap.affectionDelta === null ? '—' : snap.affectionDelta >= 0 ? '+' + snap.affectionDelta : snap.affectionDelta}）`
          )}
          {row(
            t('galTestLabelMemory'),
            `${snap.memoryCount} · ${t('galTestInjected', { count: snap.lastInjectChars })}`
          )}
          {row(t('galTestLabelTurn'), String(snap.turns))}
          {row(t('galTestLabelConsumed'), `${snap.consumed}/${snap.seenLen}`)}
          {row(t('galTestLabelScene'), `${snap.sceneId || '—'} · ${snap.sceneBg ? 'bg' : '—'}`)}
          {row(
            t('galTestLabelChar'),
            snap.charPos
              ? `pos ${snap.charPos.x.toFixed(2)},${snap.charPos.y.toFixed(2)} · scale ${snap.charScale ?? '—'}`
              : `pos — · scale ${snap.charScale ?? '—'}`
          )}
          {row(
            t('galTestLabelBranch'),
            snap.branch ? `‹${snap.branch.index + 1}/${snap.branch.count}›` : '—'
          )}
          {row(t('galTestLabelLine'), snap.linePreview || '—')}
          {row(
            t('galTestLabelTypewriter'),
            `${snap.typewriter ? 'on' : 'off'} · ${snap.cps} ${t('settingsGalCpsUnit')}`
          )}
          {row(t('galTestLabelQueue'), String(snap.queueLength))}
          {row(t('settingsGalAutoRead'), snap.autoRead ? 'on' : 'off')}
        </div>
      ) : null}
      <div className="gal-debug-actions">
        <button type="button" className="gal-debug-btn" onClick={onHideStage}>
          {t('galTestHideStage')}
        </button>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------ 新记忆通知（v0.2.0） */

const NOTICE_SHOW_MS = 3200 // 气泡停留时长（淡入后约 3s 自动消失）
const NOTICE_DETAIL_MAX = 4 // 详情卡最多展开的条目数
const NOTICE_CONTENT_PREVIEW = 60 // 内容预览截断字数

/** 新记忆通知浮层：memoryStore 落「新」条目（模型暗号结算路径）时展示
 *  「“人设名”已记忆一个场景」，点击展开详情卡；多条到达排队逐条展示不叠罗汉，
 *  批量结算已由 store 侧合并为一条事件。仅舞台模式挂载（本组件只在
 *  GalgameStage 内渲染），管理界面增删不经过订阅口、天然不触发 */
const MemoryNoticeOverlay = ({ personaName }: { personaName: string | undefined }) => {
  const t = useTranslate()
  const [entry, setEntry] = useState<MemoryNoticeEntry | null>(null)
  const [expanded, setExpanded] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const queueRef = useRef<MemoryNoticeEntry[]>([])
  const timerRef = useRef(0)
  const busyRef = useRef(false)
  const expandedRef = useRef(false)
  expandedRef.current = expanded
  const personaNameRef = useRef(personaName)
  personaNameRef.current = personaName

  useEffect(() => {
    const pump = () => {
      if (busyRef.current) {
        return // 当前一条还在展示，排队等它走完
      }
      const next = queueRef.current.shift()
      if (!next) {
        return
      }
      busyRef.current = true
      setEntry(next)
      setExpanded(false)
      const check = () => {
        if (expandedRef.current) {
          // 用户展开了详情卡：暂停自动消失，等收起后再走
          timerRef.current = window.setTimeout(check, NOTICE_SHOW_MS)
          return
        }
        busyRef.current = false
        setEntry(null)
        timerRef.current = window.setTimeout(pump, 0)
      }
      timerRef.current = window.setTimeout(check, NOTICE_SHOW_MS)
    }
    const off = onMemoryNotice((e) => {
      if (!personaNameRef.current) {
        return // 无人设不显示（需求口径）
      }
      queueRef.current.push(e)
      pump()
    })
    return () => {
      off()
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = 0
      }
      queueRef.current = []
      busyRef.current = false
    }
  }, [])

  /* 详情卡展开时点卡外 → 收起（再点气泡本体也可收起，见 onClick 取反） */
  useEffect(() => {
    if (!expanded) {
      return
    }
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && e.target instanceof Node && rootRef.current.contains(e.target)) {
        return
      }
      setExpanded(false)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [expanded])

  if (!entry) {
    return null
  }
  return (
    <div
      ref={rootRef}
      className="gal-memory-notice"
      role="button"
      tabIndex={0}
      onClick={() => setExpanded((e) => !e)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          setExpanded((v) => !v)
        }
      }}
    >
      <div className="gal-memory-notice-title">{t('memoryNoticeBanner', { name: personaNameRef.current ?? '' })}</div>
      {expanded ? (
        <div className="gal-memory-notice-detail">
          {entry.items.slice(0, NOTICE_DETAIL_MAX).map((item) => (
            <div className="gal-memory-notice-item" key={item.id}>
              <span className="gal-memory-notice-name">{item.name}</span>
              <span className="gal-memory-notice-type">{item.type}</span>
              <span className="gal-memory-notice-score">
                {t('memoryScoreLabel', { score: Math.round(memoryScore(item)) })}
              </span>
              <div className="gal-memory-notice-content">
                {Array.from(item.content).slice(0, NOTICE_CONTENT_PREVIEW).join('')}
              </div>
            </div>
          ))}
          {entry.items.length > NOTICE_DETAIL_MAX ? (
            <div className="gal-memory-notice-more">
              {t('memoryNoticeMore', { count: entry.items.length - NOTICE_DETAIL_MAX })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------------ 生图完成通知（测试版） */

const IMAGE_NOTICE_SHOW_MS = 4200 // 气泡停留时长（展开看图时暂停自动消失）

/**
 * 生图完成通知浮层（抄 onMemoryNotice→Overlay 卡的现有模式）：chat store 生图
 * 结算成功（onGalImageDone）时展示「✦ 已生成插画」小卡 + 缩略图；多条到达排队
 * 逐条展示不叠罗汉。缩略图 loadGenImage→objectURL，换图/卸载 revoke；
 * 点缩略图新窗口放大（vendor 无 lightbox，React 侧不往 vendor 里加）。
 * 仅舞台模式挂载（本组件只在 GalgameStage 内渲染）。
 */
const GalImageNoticeOverlay = () => {
  const t = useTranslate()
  const [notice, setNotice] = useState<GalImageNotice | null>(null)
  const [thumbUrl, setThumbUrl] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [zoomed, setZoomed] = useState(false)
  const queueRef = useRef<GalImageNotice[]>([])
  const timerRef = useRef(0)
  const busyRef = useRef(false)
  const expandedRef = useRef(false)
  expandedRef.current = expanded
  const urlRef = useRef<string | null>(null)

  const revokeThumb = () => {
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current)
      urlRef.current = null
    }
    setThumbUrl(null)
  }

  useEffect(() => {
    const pump = () => {
      if (busyRef.current) {
        return // 当前一条还在展示，排队等它走完
      }
      const next = queueRef.current.shift()
      if (!next) {
        return
      }
      busyRef.current = true
      setNotice(next)
      setExpanded(false)
      void loadGenImage(next.id)
        .then((blob) => {
          if (!blob) {
            return // 原件意外缺失：只出标题条，不出破图
          }
          revokeThumb()
          urlRef.current = URL.createObjectURL(blob)
          setThumbUrl(urlRef.current)
        })
        .catch(() => {})
      const check = () => {
        if (expandedRef.current) {
          // 用户展开细看：暂停自动消失，等收起后再走
          timerRef.current = window.setTimeout(check, IMAGE_NOTICE_SHOW_MS)
          return
        }
        busyRef.current = false
        setNotice(null)
        revokeThumb()
        timerRef.current = window.setTimeout(pump, 0)
      }
      timerRef.current = window.setTimeout(check, IMAGE_NOTICE_SHOW_MS)
    }
    const off = onGalImageDone((entry) => {
      queueRef.current.push(entry)
      pump()
    })
    return () => {
      off()
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = 0
      }
      queueRef.current = []
      busyRef.current = false
      revokeThumb()
    }
  }, [])

  if (!notice) {
    return null
  }
  return (
    <div
      className="gal-image-notice"
      role="button"
      tabIndex={0}
      onClick={() => setExpanded((value) => !value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          setExpanded((value) => !value)
        }
      }}
    >
      <div className="gal-image-notice-title">{t('galImageNoticeBanner')}</div>
      {thumbUrl ? (
        <img
          className="gal-image-notice-thumb"
          src={thumbUrl}
          alt=""
          decoding="async"
          title={t('galImageNoticeZoomHint')}
          onClick={(e) => {
            e.stopPropagation()
            // 应用内 lightbox 放大（blob 新窗口在 APK 打不开且与 revoke 竞态）；
            // 同时置展开态暂停自动消失——lightbox 开着时原件 URL 不能被 revoke
            setExpanded(true)
            setZoomed(true)
          }}
        />
      ) : null}
      {expanded ? <div className="gal-image-notice-hint">{t('galImageNoticeHint')}</div> : null}
      {zoomed && thumbUrl ? (
        <Lightbox src={thumbUrl} onClose={() => setZoomed(false)} />
      ) : null}
    </div>
  )
}

export const GalgameStage = () => {
  const containerRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<Stage>(null)
  const turnRef = useRef<TurnState | null>(null)
  const seenRef = useRef<Set<string>>(new Set())
  const replayKeyRef = useRef<string>('')
  const voiceRef = useRef<{ recording?: Recording; speakId: number }>({ speakId: 0 })
  const activeId = useChatStore((state) => state.activeId)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  /* 会话绑定人设（v1.0.1）：钉了 personaId 的会话永远用它；没钉的（旧会话）回退全局
     启用人设。在渲染体里派生（不能塞进 selector——selector 闭包捕获 session，
     换会话而 persona 库没变时不会重跑，会拿到上一条线的角色） */
  const personas = usePersonaStore((state) => state.personas)
  const globalActiveId = usePersonaStore((state) => state.activeId)
  const pid = session?.personaId ?? globalActiveId
  const persona = pid ? personas.find((p) => p.id === pid) : undefined
  const searchOn = useSettings((state) => state.search)
  /* 舞台画图键只在渠道配齐时显示；未配 Base URL/模型时点了也只会得到失败块 */
  const imageGenEnabled = useSettings(
    (state) =>
      state.imageGenEnabled &&
      state.imageGenBaseUrl.trim() !== '' &&
      state.imageGenModel.trim() !== ''
  )
  const galCps = useSettings((state) => state.galCps)
  const galTypewriter = useSettings((state) => state.galTypewriter)
  const galAutoDelay = useSettings((state) => state.galAutoDelay)
  const galAutoAdvance = useSettings((state) => state.galAutoAdvance)
  const galAutoClose = useSettings((state) => state.galAutoClose)
  /* v0.2.5：自动朗读（逐句 TTS，需要 DeepSeek Key）——真正生效条件在传入 vendor
     前按 Key 有无取与：没有 Key 时舞台照常打字/推进，不因朗读卡住 */
  const galAutoRead = useSettings((state) => state.galAutoRead)
  const apiKey = useSettings((state) => state.apiKey)
  /** 后台标签页恢复时 +1：切走期间舞台不驱动（省性能），回来补一帧把积压推进掉 */
  const [visibilityTick, setVisibilityTick] = useState(0)
  /** 正在播放的自动朗读（取消句柄）；换句/推进/停生成/卸载都要先掐掉 */
  const autoReadHandleRef = useRef<(() => void) | null>(null)
  /** 重播中：本回合强制开朗读与推进，结束后恢复用户设置（见 restoreStagePlayback） */
  const replayForceRef = useRef(false)
  const replayLastRef = useRef<() => void>(() => {})
  const replayRestoreTimerRef = useRef(0)
  const replayPollRef = useRef(0)
  // 舞台思考计时显示（v1.0.1，设置页「演出」区开关）
  const galThinkSeconds = useSettings((state) => state.galThinkSeconds)
  const isMobile = useIsMobile()
  // 舞台回调只在创建时绑定一次，isMobile 用 ref 直读最新值
  const isMobileRef = useRef(isMobile)
  isMobileRef.current = isMobile

  /* v0.2.5 性能：后台标签页不驱动舞台（rAF 暂停 + 流式攒批已经降载，这里再挡掉
     每帧的段切分/队列推进）；重新可见时 bump 一帧把积压补齐 */
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        setVisibilityTick((tick) => tick + 1)
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  /* ------------------------------------------------------------ 自动朗读 / 重播 */
  /** 掐掉正在念的自动朗读（换句、推进、停生成、卸载都会调） */
  const stopAutoRead = () => {
    autoReadHandleRef.current?.()
    autoReadHandleRef.current = null
  }
  /** 恢复用户设置里的演出参数（重播结束/被下一回合打断时调用） */
  const restoreStagePlayback = () => {
    replayForceRef.current = false
    if (replayRestoreTimerRef.current) {
      window.clearTimeout(replayRestoreTimerRef.current)
      replayRestoreTimerRef.current = 0
    }
    if (replayPollRef.current) {
      window.clearInterval(replayPollRef.current)
      replayPollRef.current = 0
    }
    const gal = useSettings.getState()
    stageRef.current?.setOptions?.({
      typewriter: gal.galTypewriter,
      cps: gal.galCps,
      autoDelay: gal.galAutoDelay,
      autoAdvance: gal.galAutoAdvance,
      autoCloseDialogue: gal.galAutoClose,
      autoRead: gal.galAutoRead && !!gal.apiKey,
    })
  }

  /* 重播最后一条回复：先把舞台重演到它之前，再把它的正文重新推一遍——打字机逐字
     重打、自动朗读逐句重念。只在已完结回复上生效；流式进行中点击无效果。 */
  replayLastRef.current = () => {
    const stage = stageRef.current
    const state = useChatStore.getState()
    const activeId = state.activeId
    if (!stage || activeId === null) {
      return
    }
    const active = Object.hasOwn(state.sessionCache, activeId)
      ? state.sessionCache[activeId]
      : undefined
    if (!active) {
      return
    }
    const visible = getVisibleMessages(active)
    let lastIndex = -1
    for (let i = visible.length - 1; i >= 0; i -= 1) {
      if (visible[i].role === 'assistant') {
        lastIndex = i
        break
      }
    }
    if (lastIndex < 0) {
      return
    }
    const target = visible[lastIndex]
    if (target.role !== 'assistant') {
      return
    }
    if (target.status === 'pending' || target.status === 'streaming') {
      return
    }
    const clean = DSHG().sanitizeText(stageVisibleText(target))
    if (!clean.trim()) {
      return
    }
    // 重播必须带语音：临时强开朗读+推进，播完（或下一回合开始）恢复用户设置
    replayForceRef.current = true
    stage.setOptions?.({ autoRead: true, autoAdvance: true })
    if (replayRestoreTimerRef.current) {
      window.clearTimeout(replayRestoreTimerRef.current)
    }
    replayRestoreTimerRef.current = window.setTimeout(restoreStagePlayback, 180000)
    if (replayPollRef.current) {
      window.clearInterval(replayPollRef.current)
    }
    replayPollRef.current = window.setInterval(() => {
      const current = stageRef.current?.getState?.()
      if (current && current.status === 'waiting' && !current.currentLine && !current.queueLength) {
        restoreStagePlayback()
      }
    }, 400)
    stage.setHistory?.(buildReplayTurns(visible.slice(0, lastIndex)))
    stage.setBranchInfo?.(siblingInfo(active, target))
    stage.beginAssistant?.()
    const committed = DSHG().commit(clean, {
      ended: true,
      hold: 48,
      minLen: 8,
      maxLen: 160,
      extractActions: true,
    })
    if (committed?.segments?.length) {
      stage.push(committed.segments)
    }
    const choices = DSHG().parseChoices?.(assistantRawText(target))?.choices ?? []
    stage.setSearchSources?.(searchSources(target))
    stage.endTurn({ choices: choices.length >= 2 ? choices.slice(0, 6) : null, speak: clean })
    // 回放期间 turnRef 与 seenRef 对齐到"本条已完结"，避免流式渲染再把同一段推一遍
    turnRef.current = { id: target.id, consumed: clean.length, seenPrefix: clean, pending: '', ended: true }
    seenRef.current = new Set(visible.map((message) => message.id))
  }

  /* 测试模式（v0.2.0）：开关在 settings（设置页与 ⋯ 菜单双入口共用）；数据面板
     在驱动层实现，vendor 只提供菜单条目与文案同步。
     v1.1.0 删掉「观察态」半透明（用户明确要求测试模式下舞台保持正常不透明）；
     「隐藏舞台」也不再给宿主设 display:none——那样底下没有任何界面、整块白屏。
     改为上报 zustand（stageVisibility），由 App 卸载本组件、改渲染普通聊天界面 */
  const testMode = useSettings((state) => state.galTestMode)
  const testModeRef = useRef(testMode)
  testModeRef.current = testMode
  // 隐藏舞台 = 置 hidden（App 接住后卸载本组件、改渲染 SessionView/Welcome）
  const setStageHidden = useStageVisibility((state) => state.setHidden)

  /** 舞台附件：vendor 给的是 {dataUrl,name}[]（选择时已读成 dataURL），转成 File 走草稿上传链路 */
  type StageAttachment = { dataUrl?: string; name?: string }

  const attachmentToFile = async (item: StageAttachment): Promise<File | null> => {
    const dataUrl = item.dataUrl ?? ''
    if (!dataUrl) {
      return null
    }
    /* v1.1.1：dataURL 本地解码——CSP connect-src 不放行 data: 方案，fetch(dataURL) 会被
       浏览器拦下，导致「附件选好了、看着也上传了，点发送却发不出去」 */
    if (dataUrl.startsWith('data:')) {
      return dataUrlToFile(dataUrl, item.name || 'attachment')
    }
    try {
      const response = await fetch(dataUrl)
      if (!response.ok) {
        return null
      }
      const blob = await response.blob()
      return new File([blob], item.name || 'attachment', { type: blob.type })
    } catch {
      return null
    }
  }

  /** 把文本作为用户消息发出去（草稿通道，复用 sendMessage 的新剧情/开场白逻辑） */
  const sendText = (text: string, attachments: StageAttachment[] = []) => {
    const state = useChatStore.getState()
    const target = state.activeId
    if (target !== null && state.streaming[target]) {
      // v1.1.1：回复还没收尾时点发送要給反馈——舞台发送钮没有 disabled 态，静默无反应会被当成"发送坏了"
      showToast('还在回复中，稍等再发')
      return
    }
    setDraftText(target, text)
    if (attachments.length === 0) {
      // 草稿里可能已有自动附带的立绘（首次对话）还没传完：等它，失败就撤掉再发
      const pending = getDraft(target).attachments
      if (pending.length === 0) {
        sendMessage(target)
        return
      }
      void (async () => {
        if (!(await waitForDraftUploads(pending.map((item) => item.id)))) {
          pending.forEach((item) => removeDraftAttachment(target, item.id))
        }
        sendMessage(target)
      })()
      return
    }
    void (async () => {
      const files = (
        await Promise.all(attachments.map((item) => attachmentToFile(item)))
      ).filter((file): file is File => file !== null)
      if (files.length === 0) {
        // 附件读不出来：别发半截消息，文字放回输入框让用户重选
        showToast('附件读不出来，换个文件试试')
        if (text) {
          stageRef.current?.fillInput?.(text)
        }
        return
      }
      const apiKey = useSettings.getState().apiKey
      if (!apiKey) {
        if (!text) {
          // 纯附件没有 Key 上传不了：保留 chips 提示去配置，不发空消息
          showToast('附件要配 DeepSeek Key')
          return
        }
        stageRef.current?.clearUserFiles?.()
        showToast('附件要配 DeepSeek Key，先发文字')
        sendMessage(target)
        return
      }
      const before = new Set(getDraft(target).attachments.map((item) => item.id))
      const error = addDraftFiles(target, files, apiKey)
      if (error) {
        // 格式/大小/数量不合规：chips 留着让用户删掉重发，文字放回输入框
        showToast(error)
        if (text) {
          stageRef.current?.fillInput?.(text)
        }
        return
      }
      const ids = getDraft(target)
        .attachments.filter((item) => !before.has(item.id))
        .map((item) => item.id)
      // v1.1.1：等本轮所有草稿附件（含首话自动附带的立绘）都传完再发——只等本次新加的
      // ids 会漏掉冷启动时还在上传的立绘，sendMessage 被 prepareDraftMessage 拦下变成
      // 「静默发不出去」；失败任务只撤失败项，别误删用户的图
      const pendingIds = getDraft(target).attachments.map((item) => item.id)
      if (!(await waitForDraftUploads(pendingIds))) {
        const failedIds = pendingIds.filter(
          (id) => useUploads.getState().tasks[id]?.status === 'error'
        )
        failedIds.forEach((id) => removeDraftAttachment(target, id))
        if (!text) {
          // 纯附件发送失败：chips 留着让用户重试，不发空消息
          showToast('附件没传上去，再点一次试试')
          return
        }
        stageRef.current?.clearUserFiles?.()
        showToast('附件没传上去，先发文字')
        sendMessage(target)
        return
      }
      if (sendMessage(target)) {
        stageRef.current?.clearUserFiles?.()
      } else {
        // 发送失败：草稿附件撤掉、chips 保留，用户可以原样再点一次
        ids.forEach((id) => removeDraftAttachment(target, id))
        showToast('没发出去，再点一次试试')
      }
    })()
  }

  /** 🎤 语音输入：点一下开始录音，再点一下停止→ASR→填进舞台输入框 */
  const handleVoiceClick = async () => {
    const stage = stageRef.current
    if (!stage) {
      return
    }
    // 正在录音 → 停止并转写
    if (voiceRef.current.recording) {
      const recording = voiceRef.current.recording
      voiceRef.current.recording = undefined
      stage.setVoiceRecording?.(false)
      try {
        const wav = await recording.stop()
        if (!wav) {
          return
        }
        const { apiKey } = useSettings.getState()
        if (!apiKey) {
          openSettings('data')
          return
        }
        const text = await transcribe(apiKey, wav)
        if (text.trim()) {
          stage.fillInput?.(text)
        }
      } catch {
        showToast('没听清你说什么…再说一遍好不好？')
      }
      return
    }
    // 开始录音；没有 DeepSeek Key 先去设置
    if (!useSettings.getState().apiKey) {
      openSettings('data')
      return
    }
    try {
      const recording = await startRecording(() => {
        // 到 120 秒上限自动收口：复用停止逻辑
        void handleVoiceClick()
      })
      voiceRef.current.recording = recording
      stage.setVoiceRecording?.(true)
    } catch {
      showToast('麦克风被藏起来了，检查一下权限？')
    }
  }

  /* ------------------------------------------------------------ 创建舞台 */
  useEffect(() => {
    const container = containerRef.current
    if (!container) {
      return
    }
    const stageHost = self as unknown as { DSHGStage?: { create: (o: unknown) => Stage }; DSHG_STAGE_MOUNT_TARGET?: HTMLElement }
    stageHost.DSHG_STAGE_MOUNT_TARGET = container
    const gal = useSettings.getState()
    const stage = stageHost.DSHGStage?.create({
      cps: gal.galCps,
      typewriter: gal.galTypewriter,
      autoAdvance: gal.galAutoAdvance,
      autoDelay: gal.galAutoDelay,
      autoCloseDialogue: gal.galAutoClose,
      // v0.2.5 自动朗读：没有 DeepSeek Key 时按关闭处理（vendor 不会停下等 TTS）
      autoRead: gal.galAutoRead && !!gal.apiKey,
      charPos: gal.galCharPos ?? undefined,
      charScale: gal.galCharScale,
      searchOn: gal.search,
      imageGenEnabled:
        gal.imageGenEnabled &&
        gal.imageGenBaseUrl.trim() !== '' &&
        gal.imageGenModel.trim() !== '',
      onSend: (text: string, files?: { dataUrl?: string; name?: string }[]) =>
        sendText(text, files ?? []),
      onChoice: (choice: { action?: string; text?: string; label?: string }) => {
        if (choice?.action === 'retry') {
          const id = useChatStore.getState().activeId
          if (id) {
            regenerateReply(id)
          }
          return
        }
        if (choice?.action === 'input' && stageRef.current?.fillInput) {
          stageRef.current.fillInput(choice.text ?? choice.label ?? '')
          return
        }
        const text = choice?.text ?? choice?.label ?? ''
        // 「点选项自动发送」关掉时只填进输入框，发送权留在用户手里
        if (useSettings.getState().galAutoSend) {
          sendText(text)
        } else {
          stageRef.current?.fillInput?.(text)
        }
      },
      onRetry: () => {
        const id = useChatStore.getState().activeId
        if (id) {
          regenerateReply(id)
        }
      },
      /* ‹ k/n › 分支翻页：同一问题的不同回答间切换（流式中 store 会拒绝切换） */
      onBranchSwitch: (delta: number) => {
        const state = useChatStore.getState()
        const id = state.activeId
        const active =
          id !== null && Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
        if (!active || id === null) {
          return
        }
        const visible = getVisibleMessages(active)
        const last = visible.at(-1)
        if (last?.role !== 'assistant') {
          return
        }
        const siblings = active.messages
          .filter((m) => m.role === 'assistant' && m.parentId === last.parentId)
          .sort((a, b) => a.createdAt - b.createdAt)
        const index = siblings.findIndex((m) => m.id === last.id)
        const target = siblings[index + (Number(delta) > 0 ? 1 : -1)]
        if (target) {
          selectMessageVersion(id, target.id)
        }
      },
      onNewChat: () => {
        newChat()
      },
      onPrompt: (text: string) => sendText(text),
      onSettings: () => {
        openSettings('general')
      },
      /* 旧「上传」按钮已删：附件统一走 composer 的「附件」按钮（onSend 第二参带文件） */
      /* ☰：Gal 模式下开/关应用侧栏（v0.1.11 改切换：会话按钮已删，侧栏是唯一入口）
         桌面=收起↔展开，移动端=抽屉开↔关 */
      onSider: () => {
        if (isMobileRef.current) {
          if (useMobileSider.getState().open) {
            closeMobileSider()
          } else {
            openMobileSider()
          }
        } else {
          setSiderCollapsed(!useSettings.getState().siderCollapsed)
        }
      },
      onVoiceClick: () => void handleVoiceClick(),
      onSearchToggle: (next: boolean) => setSearch(next),
      /* 立绘拖动/缩放落盘（老插件同款记忆，刷新不丢）；空值不落盘防写坏 */
      onCharMove: (pos: { x: number; y: number } | null) => setGalCharPos(pos ?? null),
      onCharScale: (scale: number) => {
        const n = Number(scale)
        if (Number.isFinite(n) && n > 0) {
          setGalCharScale(n)
        }
      },
      onSpeak: (text: string) => {
        if (!useSettings.getState().apiKey) {
          openSettings('data')
          return
        }
        const id = `stage-speak-${++voiceRef.current.speakId}`
        toggleReadAloud(id, text, () => showToast('嗓子今天罢工了，念不出来…'))
      },
      /* v0.2.5 自动朗读：vendor 每段打完把「页面上显示的文字」交过来，念完/失败都要
         回调 done 才能推进下一句；中途推进/换回合由 onAutoReadStop 掐断 */
      onAutoRead: (text: string, done: () => void) => {
        stopAutoRead()
        if (!useSettings.getState().apiKey) {
          done()
          return
        }
        autoReadHandleRef.current = speakTextLine(text, {
          onEnd: () => {
            autoReadHandleRef.current = null
            done()
          },
          onError: () => {
            // 单句合成失败不能让整段演出卡死：静默跳过，照常推进
            autoReadHandleRef.current = null
            done()
          },
        })
      },
      onAutoReadStop: () => stopAutoRead(),
      /* v0.2.5 重播：按 setHistory + 重新推段 把最后一条回复的打字机和语音再走一遍 */
      onReplay: () => replayLastRef.current(),
      /* ♥：打开好感度曲线浮层时按最新 store 重算可见路径曲线回推
         （stage.toggleAffCurve 打开瞬间触发，推完舞台自己重渲染） */
      onAffectionCurve: () => {
        const state = useChatStore.getState()
        const id = state.activeId
        const active =
          id !== null && Object.hasOwn(state.sessionCache, id)
            ? state.sessionCache[id]
            : undefined
        // 会话绑定人设：曲线按本线钉死的角色初始值画，不跟全局启用位
        const activePersona = sessionPersona(useChatStore.getState().activeId)
        stageRef.current?.setAffectionCurve(computeCurve(active, activePersona))
      },
      /* 场景浮层点选回写（vendor DeepGal-E.C.H.O. 扩展回调）：把选中场景的 src 写进人设
         当前背景，null=选了「无背景」写空串。落盘走 upsertPersona，store 更新后
         人设热更 effect 自动重推 setMeta({bgImage,bgs}) 与 setBgScenes，浮层高亮
         随之刷新，无需手动再推。没有启用人设时不落盘（vendor 已在本地把画面切
         过去，行为同旧版）。
         v0.1.11 修：upsertPersona 是替换式语义（normalize 展开 input，缺省字段
         归默认值）——只传 {id, background} 会把立绘/差分/backgrounds 全清掉
         （实测：点一次「无背景」后场景浮层只剩无背景一项），必须全量展开、
         只覆盖 background */
      onScenePick: (item: { id?: string; name?: string; src?: string } | null) => {
        // 会话绑定人设：场景写进本线钉死的角色档，防止切了全局后串档
        const activePersona = sessionPersona(useChatStore.getState().activeId)
        if (!activePersona) {
          return
        }
        // vendor 已在本地切好画面，落盘失败不能吞成未处理 rejection——提示用户
        void upsertPersona({ ...activePersona, background: item?.src ?? '' }).catch(() => {
          showToast('场景没记住，下次得重新摆一下')
        })
      },
      /* DeepGal-E.C.H.O. 扩展（v0.2.0 测试模式）：⋯ 菜单「测试模式」→ 切换开关
         （写 settings 记忆 + 同步菜单文案 + 更新观察态/数据面板；设置页同款开关联动） */
      onTestMode: () => {
        setGalTestMode(!testModeRef.current)
      },
    })
    stageRef.current = stage
    stage.mount()
    /* 测试模式调试句柄（仅测试模式开着时暴露）：E2E/排查可以直接读 vendor 运行时
       getState（队列/当前台词/自动朗读）而不用猜 DOM。关测试模式即删除 */
    const debugHost = self as unknown as { __ECHO_STAGE__?: Stage }
    if (testModeRef.current) {
      debugHost.__ECHO_STAGE__ = stage
    }
    // 挂载后同步「测试模式」菜单文案（开关态在 settings，v1.0.1 起双入口共用）
    stage.setTestMode?.(testModeRef.current)
    // 思考计时显示开关（v1.0.1）同步给 vendor（设置页「演出」区可改）
    stage.setThinkSeconds?.(useSettings.getState().galThinkSeconds)
    return () => {
      // v0.2.5：卸载要停掉自动朗读/重播定时器与手动朗读，别把声音带出舞台
      stopAutoRead()
      if (replayRestoreTimerRef.current) {
        window.clearTimeout(replayRestoreTimerRef.current)
        replayRestoreTimerRef.current = 0
      }
      if (replayPollRef.current) {
        window.clearInterval(replayPollRef.current)
        replayPollRef.current = 0
      }
      stopReadAloud()
      delete (self as unknown as { __ECHO_STAGE__?: Stage }).__ECHO_STAGE__
      try {
        stage.unmount()
      } catch {
        // 卸载失败不影响后续重挂
      }
      stageRef.current = null
      delete stageHost.DSHG_STAGE_MOUNT_TARGET
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* 搜索开关双向同步：设置里或别处改了也反映到舞台按钮 */
  useEffect(() => {
    stageRef.current?.setSearchOn?.(searchOn)
  }, [searchOn])

  /* Gal 演出设置热更：打字机/打字速度/推进停顿/自动推进/自动收框（老插件 OPTION_KEYS 同语义） */
  useEffect(() => {
    stageRef.current?.setOptions?.({
      imageGenEnabled,
      typewriter: galTypewriter,
      cps: galCps,
      autoDelay: galAutoDelay,
      autoAdvance: galAutoAdvance,
      autoCloseDialogue: galAutoClose,
      // 重播期间强制开着，不要被这次热更覆盖回去（结束由 restoreStagePlayback 恢复）
      ...(replayForceRef.current ? {} : { autoRead: galAutoRead && !!apiKey }),
    })
  }, [imageGenEnabled, galTypewriter, galCps, galAutoDelay, galAutoAdvance, galAutoClose, galAutoRead, apiKey])

  /* 测试模式/思考计时开关热更（v1.0.1）：设置页或 ⋯ 菜单改动都同步进 vendor */
  useEffect(() => {
    stageRef.current?.setTestMode?.(testMode)
    const host = self as unknown as { __ECHO_STAGE__?: Stage }
    if (testMode && stageRef.current) {
      host.__ECHO_STAGE__ = stageRef.current
    } else {
      delete host.__ECHO_STAGE__
    }
    return () => {
      delete host.__ECHO_STAGE__
    }
  }, [testMode])
  useEffect(() => {
    stageRef.current?.setThinkSeconds?.(galThinkSeconds)
  }, [galThinkSeconds])

  /* 卸载时停掉未完成的录音 */
  useEffect(() => {
    return () => {
      voiceRef.current.recording?.cancel()
      voiceRef.current.recording = undefined
    }
  }, [])

  /* ------------------------------------------------------------ 人设热更 */
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) {
      return
    }
    // 自定义差分键先注册进引擎（查表/图片归一化都认这些键），再灌 setMeta
    DSHG().setExtraEmotionKeys?.(
      Object.keys(persona?.emotions ?? {}).filter(
        (key) => !(EMOTION_KEYS as string[]).includes(key)
      )
    )
    /* DeepGal-E.C.H.O. 扩展：人设场景库推入舞台（背景图 + 命名场景 id/name/src），场景
       浮层列表数据源就是这一份；id 用 sceneIdFor 派生保证同一人设内稳定 */
    stage.setBgScenes?.(
      (persona?.backgrounds ?? []).map((bg, i) => ({
        id: sceneIdFor(bg, i),
        name: bg.name,
        src: bg.src,
      }))
    )
    stage.setMeta({
      charName: persona?.name || '她',
      charColor: persona?.color || '#9ab8ff',
      charMode: persona?.sprite ? 'image' : 'none',
      charImage: persona?.sprite || '',
      bgImage: persona?.background || '',
      /* DeepGal-E.C.H.O. 扩展：多背景当前场景 id（浮层高亮用）——按 background 的 src
         在 backgrounds 里反查，不匹配（直填图/无背景）传空串 */
      bgs: currentSceneId(persona),
      themeColor: persona?.themeColor || '#4c8dff',
      stageColor: '#070b12',
      emotionImages: persona?.emotions ?? {},
      emotion: '',
    })
    stage.setPrompts?.(
      (persona?.presets ?? []).map((preset) => ({ label: preset.label, text: preset.text }))
    )
  }, [persona])

  /* ------------------------------------------------------------ 会话重演 */
  useEffect(() => {
    // v0.2.5 性能：后台标签页不做整台重演（切会话/分支在后台很少发生，回前台补）
    if (document.hidden) {
      return
    }
    const stage = stageRef.current
    if (!stage) {
      return
    }
    const visible = session ? getVisibleMessages(session) : []
    /* key 带可见路径签名：分支切换/重演新增版本都会改变路径尾——整个舞台按
       当前路径整体重演（原版语义：切版本=原地替换内容，旧版本存留在树里） */
    const key = `${activeId ?? ''}|${session ? 'loaded' : 'empty'}|${visible
      .map((message) => message.id)
      .join(',')}`
    if (replayKeyRef.current === key) {
      return
    }
    replayKeyRef.current = key
    turnRef.current = null
    if (!session) {
      seenRef.current = new Set()
      stage.clear?.()
      return
    }
    const turns = buildReplayTurns(visible)
    /* 分支信息必须先于 setHistory——setHistory 内部就会挂最后回合的操作条 */
    const last = visible.at(-1)
    stage.setBranchInfo?.(last?.role === 'assistant' ? siblingInfo(session, last) : null)
    stage.setHistory?.(turns)
    // 重演顺带恢复表情：sanitizeText 已刷新 vendor 的 lastSeenEmotion（本路径最后一个
    // 表情标签），不恢复的话上一会话的最后表情残留到新会话，直到新回复带新标签
    stage.setEmotion?.(DSHG().lastSeenEmotion?.() || '')
    /* 来源条跟末回合走：setHistory 内部会先清，重演后按末条回答重挂 */
    if (last?.role === 'assistant') {
      stage.setSearchSources?.(searchSources(last))
    }
    seenRef.current = new Set(visible.map((message) => message.id))
    // 回合状态对齐到当前消息：已完结的不再重推（防 setHistory 后双播），
    // 流式中的从已重演长度继续增量推进
    if (last?.role === 'assistant') {
      // 与 driveTurn 同口径（过滤后的可见文本）：consumed 指针按同一份文本对齐
      const text = DSHG().sanitizeText(stageVisibleText(last))
      turnRef.current = {
        id: last.id,
        consumed: text.length,
        seenPrefix: text,
        pending: '',
        ended: last.status !== 'pending' && last.status !== 'streaming',
      }
      /* 流式回合重演后补回「思考」态（v0.2.x 修）：setHistory 只重建历史，
         而同一帧里紧跟着的 driveTurn 看到 turnRef 已有同 id 回合，不会再调
         beginAssistant —— 结果新回合永远进不了 thinking：省略号不出现、
         思考计时不启动、10 秒「殴打土豆服务器」也无从触发（慢响应实测）。
         这里只在回合进行中补一次；已完结回合走下面的选项恢复逻辑 */
      if (last.status === 'pending' || last.status === 'streaming') {
        stage.beginAssistant?.()
      }
    } else {
      turnRef.current = null
    }
    /* 重演后的选项按钮恢复（bug 9 顺手修）：vendor setHistory 会 clearChoices，
       但只有 live endTurn 才会 renderChoices——隐藏→显示舞台 / 切会话 / 切分支后，
       末回合已完结回复的选项按钮会整组消失（台词与操作条还在）。这里在重演末尾
       补发一次 endTurn({choices})（speak 传空：操作条 setHistory 已挂过，不能重复），
       让选项按钮重新可点；流式中的回合不补（等 live 结束自己渲染）。 */
    if (last?.role === 'assistant' && last.status !== 'pending' && last.status !== 'streaming') {
      const parsed = DSHG().parseChoices?.(assistantRawText(last))
      const choices = parsed?.choices ?? []
      if (choices.length >= 2) {
        stage.endTurn({ choices: choices.slice(0, 6) })
      }
    }
  }, [activeId, session, visibilityTick])

  /* ------------------------------------------------------------ 回合推进 */
  useEffect(() => {
    const stage = stageRef.current
    if (!stage || !session) {
      return
    }
    // v0.2.5 性能：后台标签页不推进舞台（流式在 store 侧已攒批）；回前台补一帧
    if (document.hidden) {
      return
    }
    const visible = getVisibleMessages(session)
    for (const message of visible) {
      if (seenRef.current.has(message.id)) {
        continue
      }
      seenRef.current.add(message.id)
      if (message.role === 'user') {
        // v0.2.4：同上——舞台用户气泡显示剥离 [memo] 后的台词；整条只有标记时不产生空气泡
        const userText = stripMemoMarkers(message.content).trim()
        if (userText) {
          stage.addUser(userText)
        }
      }
    }
    const last = visible.at(-1)
    if (!last || last.role !== 'assistant') {
      return
    }
    driveTurn(stage, last)
  })

  /* ------------------------------------------------------------ 好感度 HUD */
  // v1.2.1：HUD 与曲线同源（可见路径末点）；分支切换/重新生成后两边不会再对不上
  const hudCurve = session ? computeCurve(session, persona) : null
  const affectionValue =
    hudCurve && hudCurve.length > 0
      ? hudCurve[hudCurve.length - 1]
      : (session?.gal?.affection ?? persona?.affectionInitial)
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) {
      return
    }
    if (persona?.affectionEnabled) {
      stage.setAffection({ value: affectionValue ?? 0 })
    } else {
      stage.setAffection(null)
    }
  }, [persona, affectionValue])

  /* ------------------------------------------------------------ 好感度曲线 */
  /* activeId/session/persona 变化时（依赖口径与上面 setHistory 重演 effect 一致）
     把当前可见路径曲线推给舞台——跟随当前正在看的版本；没人设/未开启好感度
     推 null，舞台清空数据并保持浮层收起。浮层开着时舞台收到新数据会热更重绘 */
  useEffect(() => {
    stageRef.current?.setAffectionCurve?.(session ? computeCurve(session, persona) : null)
  }, [activeId, session, persona])

  /* ------------------------------------------------------------ 回合状态机 */
  const driveTurn = (stage: Stage, message: AssistantMessage) => {
    let turn = turnRef.current
    if (!turn || turn.id !== message.id) {
      // v0.2.5：新的真实回合开始——重播的临时「强开朗读/推进」到此结束
      if (replayForceRef.current) {
        restoreStagePlayback()
      }
      if (turn && !turn.ended) {
        turn.ended = true
        stage.endTurn({})
      }
      turn = { id: message.id, consumed: 0, seenPrefix: '', pending: '', ended: false }
      turnRef.current = turn
      stage.beginAssistant?.()
    }
    if (turn.ended) {
      return
    }
    const ended = message.status !== 'pending' && message.status !== 'streaming'
    const raw = assistantRawText(message)
    // 生图标记块先滤（测试版）：流式期间完整对+半截尾巴隐藏不闪；结算后缺块原样显示。
    // 后续表情/分段清洗都在滤后的可见文本上做；choices 解析仍用原文（choice 标签不受影响）
    const display = stageVisibleText(message)
    // 表情标签先剥：行内标签立即切差分；独占一行交给分段器随台词切
    const ex = DSHG().extractEmotion(display, { keepStandalone: true })
    if (ex.emotion && !hasStandaloneEmotionTag(ex.text)) {
      stage.setEmotion(ex.emotion)
    }
    const text = DSHG().sanitizeText(ex.text, { keepStandalone: true })
    // 文本回退收敛（标签补全后清洗结果变短）：不再以已见文本为前缀时收敛 consumed
    if (turn.seenPrefix && text.indexOf(turn.seenPrefix) !== 0) {
      turn.consumed = Math.min(turn.consumed, text.length)
    }
    turn.seenPrefix = text
    turn.pending = text.slice(turn.consumed)
    const result = DSHG().commit(turn.pending, {
      ended,
      hold: 48,
      minLen: 8,
      maxLen: 160,
      extractActions: true,
    })
    if (result.segments.length) {
      stage.push(result.segments)
    }
    turn.consumed += result.consumed
    turn.pending = turn.pending.slice(result.consumed)
    if (ended) {
      turn.ended = true
      /* parseChoices 返回 { text, choices } 对象（vendor galEngine 口径），不是数组——
         此前按 Array.isArray 判定恒 false，选项按钮整条链路（onChoice/自动发送）死掉 */
      const parsedChoices = DSHG().parseChoices?.(raw)
      const choices = parsedChoices?.choices ?? []
      /* 结束时同步兄弟版本信息（重演生成新版本后 ‹ k/n › 才能翻回旧版） */
      stage.setBranchInfo?.(siblingInfo(session, message))
      /* 检索来源条（预搜合成块 / OpenRouter annotations 归并块 / DeepSeek 原生块统一吃） */
      stage.setSearchSources?.(searchSources(message))
      stage.endTurn({
        choices: choices.length >= 2 ? choices.slice(0, 6) : null,
        // 操作条（复制/朗读）文本：滤生图块后再过协议清洗，标签不写进剪贴板；
        // 朗读链路另有 stripTagsForSpeech 兜底，两处口径一致
        speak: DSHG().sanitizeText(display),
      })
      /* 舞台没有「报错气泡」：回合以 error 收尾时把可爱版原因当一句旁白推进对话框。
         只弹 toast 不够——这一步会让挂起的 thinking 三点永远转下去；走 appendBeat
         则 pump 会把旁白打完并收尾。turn.ended 已置位，这句只会出现一次 */
      if (message.status === 'error') {
        stage.appendBeat?.(cuteReplyError(message), 'action')
      }
    }
  }

  return (
    <>
      {/* 舞台宿主体：不加任何 opacity/display 开关——测试模式不再是半透明观察态
          （v1.1.0 用户明确要求），隐藏舞台时由 App 直接卸载本组件 */}
      <div ref={containerRef} className="galgame-stage-host" />
      {testMode ? (
        <GalTestPanel stageRef={stageRef} turnRef={turnRef} onHideStage={() => setStageHidden(true)} />
      ) : null}
      {/* 新记忆通知（仅舞台模式；无人设时订阅口静默丢弃） */}
      <MemoryNoticeOverlay personaName={persona?.name} />
      {/* 生图完成通知（测试版，仅舞台模式）：结算成功后浮现「✦ 已生成插画」小卡 */}
      <GalImageNoticeOverlay />
    </>
  )
}

/**
 * 舞台版报错文案（v0.2.x 可爱化）：把技术错误换成角色口吻的说法，但不藏「该怎么办」
 * ——API Key 失效、余额不足这类仍给出明确动作，可爱化不能把人带进死胡同。
 * 技术原文继续进监控台（monitor.ts），需要排查时看那里。
 */
const cuteReplyError = (message: AssistantMessage): string => {
  const error = message.error
  if (!error) {
    return '出了点小状况，再试一次吧'
  }
  if (error.kind === 'upload') {
    return '附件没寄出去，这次先按纯文字发吧'
  }
  if (error.kind === 'network') {
    return '网络像断线的风筝…检查一下连接？'
  }
  if (error.kind === 'interrupted') {
    return '话说到一半被打断了，要不要重来？'
  }
  switch (classifyStatus(error.status)) {
    case 'unauthorized':
      return '钥匙不对…去设置里换一把 API Key 吧'
    case 'insufficientBalance':
      return '钱包见底啦，充好额度再继续吧'
    case 'rateLimited':
      return '前面排了好多人，等一小会儿再试'
    case 'serverBusy':
      return '服务器打了个喷嚏，稍后再试一次吧'
    default:
      return '走神了一下，再试一次吧'
  }
}

/** 回复的全部正文（含标签原文；清洗在驱动循环里做） */
const assistantRawText = (message: AssistantMessage): string =>
  message.blocks
    .filter((block) => block.type === 'text')
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')

/**
 * 舞台喂给 DSHG 的可见文本：生图标记块（测试版）过滤——流式期间完整标签对与
 * 未闭合的半截尾巴都隐藏，不闪标签；结算后两块齐全才剥（触发路径入库前已剥，
 * 这里兜底），缺一块不过滤、原样显示（让用户看出模型写错了）。
 * 只滤生图标记：表情/好感/记忆标签的现有清洗链路（DSHG().sanitizeText 等）不动。
 */
const stageVisibleText = (message: AssistantMessage): string =>
  hideGalImageTagsForDisplay(
    assistantRawText(message),
    message.status === 'pending' || message.status === 'streaming'
  )

/**
 * 可见路径 → vendor setHistory 的 turns（重演与「重播」共用）：
 * - 用户台词剥 [memo]（vendor 用 textContent 原样渲染，不能把备忘记号带进气泡）；
 * - 助理正文 sanitize 后既作台词也作操作条「复制/朗读」文本（否则复制会把
 *   [emotion:]/[memory:] 原文写进剪贴板）。
 */
const buildReplayTurns = (messages: (UserMessage | AssistantMessage)[]) =>
  messages.map((message) => {
    if (message.role === 'user') {
      return { role: 'user', text: stripMemoMarkers(message.content) }
    }
    const clean = DSHG().sanitizeText(stageVisibleText(message))
    return { role: 'assistant', text: clean, speak: clean }
  })
