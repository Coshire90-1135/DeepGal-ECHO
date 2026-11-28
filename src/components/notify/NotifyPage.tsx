import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { usePersonaStore } from '../../services/persona/service.js'
import {
  closePage,
  getRecord,
  isBuiltinSkillId,
  isNativePlatform,
  markClosed,
  markOpened,
  runSkill,
  sendFollowup,
  skillTitleOf,
  splitSentences,
  useNotifyUi,
  type NotifyRecord,
  type NotifySearchMeta,
} from '../../services/notify/index.js'
import { useKeyboardLift } from '../../app/viewport.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { IconGlobeLanguageOutline14, IconSendOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { SKILL_LABELS } from './skillLabels.js'
import { NotifyBackIcon } from './notifyIcons.js'
import styles from './NotifyPage.module.css'

/** 逐句回放的句间隔 */
const REPLAY_STEP_MS = 700
/** status='generating' 时轮询 getRecord 的间隔 */
const POLL_MS = 500

/** 展示层的气泡：char 句已按 splitSentences 拆开，user 一条一泡，search 是检索来源 chip */
type Bubble = {
  key: string
  role: 'char' | 'user' | 'search'
  text: string
  search?: NotifySearchMeta
}

/** 系统开了「减少动态效果」→ 跳过逐句回放，整段直接显示 */
const prefersReducedMotion = (): boolean => {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/* ---------------------------------------------------------------- 侧滑退出手势 */

/** 触发判定的边缘宽度：起点距屏幕左缘超过它就不接管 */
const SWIPE_EDGE_PX = 28
/** 横竖意图仲裁的死区：先移动满 8px 的一方赢 */
const SWIPE_SLOP_PX = 8
/** 跟手位移阻尼系数：手指划 100px 页面跟 60px */
const SWIPE_DAMPING = 0.6
/** 位移限幅：最多跟到屏宽 80% */
const SWIPE_MAX_RATIO = 0.8
/** 松手判定：位移达到 max(80px, 屏宽 1/4) 直接关闭 */
const SWIPE_DISTANCE_PX = 80
/** 或最后一段速度 ≥0.5px/ms（500px/s）的甩动且位移 ≥48px 也关闭 */
const SWIPE_FLICK_SPEED = 0.5
const SWIPE_FLICK_MIN_PX = 48
/** 回弹动画时长 */
const SWIPE_SNAP_MS = 220

/**
 * 侧滑退出：touchstart 落点距左缘 ≤28px 且横向意图（|dx|>|dy|）时接管，页面
 * 跟手 translateX（阻尼+限幅）；松手超阈值或速度足够触发 onClose，否则回弹归位。
 * 不干扰消息列表竖向滚动与文本长按选择。
 */
const useSwipeToClose = (pageRef: RefObject<HTMLDivElement>, onClose: () => void) => {
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  })

  useEffect(() => {
    const page = pageRef.current
    if (!page) {
      return
    }
    const reduced = prefersReducedMotion()
    let start: { x: number; y: number; time: number } | null = null
    let horizontal = false
    let dx = 0
    let prev = { x: 0, time: 0 }
    let snapTimer = 0

    const reset = () => {
      start = null
      horizontal = false
      dx = 0
    }

    /** 回弹归位：过渡滑回 0 后清掉内联样式 */
    const snapBack = () => {
      page.style.transition = `transform ${SWIPE_SNAP_MS}ms cubic-bezier(0.22, 0.8, 0.3, 1)`
      page.style.transform = 'translateX(0px)'
      window.clearTimeout(snapTimer)
      snapTimer = window.setTimeout(() => {
        page.style.removeProperty('transition')
        page.style.removeProperty('transform')
      }, SWIPE_SNAP_MS + 40)
    }

    const onTouchStart = (event: TouchEvent) => {
      window.clearTimeout(snapTimer)
      page.style.removeProperty('transition')
      page.style.removeProperty('transform')
      if (event.touches.length !== 1) {
        reset()
        return
      }
      const touch = event.touches[0]
      if (touch.clientX > SWIPE_EDGE_PX) {
        reset()
        return
      }
      start = { x: touch.clientX, y: touch.clientY, time: event.timeStamp }
      prev = { x: touch.clientX, time: event.timeStamp }
      horizontal = false
      dx = 0
    }

    const onTouchMove = (event: TouchEvent) => {
      if (!start) {
        return
      }
      if (event.touches.length !== 1) {
        if (horizontal && !reduced) {
          snapBack()
        }
        reset()
        return
      }
      const touch = event.touches[0]
      const moveX = touch.clientX - start.x
      const moveY = touch.clientY - start.y
      prev = { x: touch.clientX, time: event.timeStamp }
      if (!horizontal) {
        if (Math.abs(moveX) < SWIPE_SLOP_PX && Math.abs(moveY) < SWIPE_SLOP_PX) {
          return
        }
        if (Math.abs(moveY) >= Math.abs(moveX)) {
          reset()
          return
        }
        horizontal = true
      }
      dx = moveX
      if (reduced) {
        return
      }
      const offset = Math.min(Math.max(0, dx) * SWIPE_DAMPING, page.clientWidth * SWIPE_MAX_RATIO)
      page.style.transform = `translateX(${offset}px)`
      event.preventDefault()
    }

    const onTouchEnd = (event: TouchEvent) => {
      if (!start) {
        return
      }
      const dt = Math.max(1, event.timeStamp - prev.time)
      const endX = event.changedTouches[0]?.clientX ?? start.x + dx
      const velocity = (endX - prev.x) / dt
      const width = page.clientWidth
      const shouldClose =
        horizontal &&
        (dx >= Math.max(SWIPE_DISTANCE_PX, width / 4) ||
          (velocity >= SWIPE_FLICK_SPEED && dx >= SWIPE_FLICK_MIN_PX))
      reset()
      if (shouldClose) {
        page.style.removeProperty('transition')
        page.style.removeProperty('transform')
        onCloseRef.current()
        return
      }
      if (horizontal && !reduced) {
        snapBack()
      }
    }

    const onTouchCancel = () => {
      if (!start) {
        return
      }
      const wasHorizontal = horizontal
      reset()
      if (wasHorizontal && !reduced) {
        snapBack()
      }
    }

    page.addEventListener('touchstart', onTouchStart, { passive: true })
    page.addEventListener('touchmove', onTouchMove, { passive: false })
    page.addEventListener('touchend', onTouchEnd, { passive: true })
    page.addEventListener('touchcancel', onTouchCancel, { passive: true })
    return () => {
      window.clearTimeout(snapTimer)
      page.removeEventListener('touchstart', onTouchStart)
      page.removeEventListener('touchmove', onTouchMove)
      page.removeEventListener('touchend', onTouchEnd)
      page.removeEventListener('touchcancel', onTouchCancel)
      page.style.removeProperty('transition')
      page.style.removeProperty('transform')
    }
  }, [pageRef])
}

/**
 * record 缺失时从 id 前缀解析 skillId（id = `${skillId}:${dateKey}`）。
 */
const skillIdOfRecordId = (id: string): string => {
  const sep = id.indexOf(':')
  return sep > 0 ? id.slice(0, sep) : id
}

/** record id 里的事件日（YYYY-MM-DD） */
const dateKeyOfRecordId = (id: string): string => {
  const sep = id.indexOf(':')
  return sep > 0 ? id.slice(sep + 1) : ''
}

/** 事件日 → 目标 Date（时刻无关紧要，只要 dateKey 对；缺省今天 08:00） */
const targetOfRecordId = (id: string): Date => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKeyOfRecordId(id))
  if (!match) {
    return new Date()
  }
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 8, 0, 0, 0)
}

/** 正在输入的三点动画 */
const TypingDots = () => (
  <span className={styles.typing} aria-hidden>
    <i />
    <i />
    <i />
  </span>
)

/**
 * v1.1.0：通知对话页（全屏浮层，仅原生/模拟原生渲染）。
 * v1.2.0：返回箭头 + 角色头像头部、检索来源 chip、搜索开关、多轮追问修复。
 */
export const NotifyPage = () => {
  const openPage = useNotifyUi((state) => state.openPage)
  const activeRecordId = useNotifyUi((state) => state.activeRecordId)
  // 防呆：非原生（桌面浏览器误挂）或没有目标记录一律不渲染
  if (!openPage || !activeRecordId || !isNativePlatform()) {
    return null
  }
  // key=recordId：切记录即重挂，回放进度/输入草稿/定时器全部随实例丢弃
  return <NotifyPageInner key={activeRecordId} recordId={activeRecordId} />
}

const NotifyPageInner = ({ recordId }: { recordId: string }) => {
  const t = useTranslate()
  const persona = usePersonaStore((state) =>
    state.personas.find((item) => item.id === state.activeId)
  )
  const [record, setRecord] = useState<NotifyRecord | undefined>()
  const [phase, setPhase] = useState<'loading' | 'generating' | 'ready' | 'error'>('loading')
  const [bubbles, setBubbles] = useState<Bubble[]>([])
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [searching, setSearching] = useState(false)
  const [searchOn, setSearchOn] = useState(false)
  const [sourceSheet, setSourceSheet] = useState<NotifySearchMeta | null>(null)
  const messagesRef = useRef<HTMLDivElement | null>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLElement>(null)
  const keyboardLift = useKeyboardLift(composerRef)
  const aliveRef = useRef(true)
  // 逐句回放进度：本地 ref——关闭/切 record 随组件重挂整体丢弃
  const targetRef = useRef<Bubble[]>([])
  const cursorRef = useRef(0)
  const timerRef = useRef<number | null>(null)
  const revealingRef = useRef(false)
  // runSkill 防重入（重试连点/缺失态并发）
  const runningRef = useRef(false)

  const skillId = record?.skillId ?? skillIdOfRecordId(recordId)
  const skillTitle = isBuiltinSkillId(skillId)
    ? t(SKILL_LABELS[skillId].titleKey)
    : skillTitleOf(skillId)
  const eventDateKey = record?.dateKey ?? dateKeyOfRecordId(recordId)

  const pushBubble = (bubble: Bubble) => {
    setBubbles((prev) => [...prev, bubble])
  }

  /** 逐句揭示：user/search 即时出，char 句按 700ms 逐条入列 */
  const startReveal = () => {
    if (revealingRef.current) {
      return
    }
    revealingRef.current = true
    const step = () => {
      while (
        cursorRef.current < targetRef.current.length &&
        targetRef.current[cursorRef.current].role !== 'char'
      ) {
        pushBubble(targetRef.current[cursorRef.current])
        cursorRef.current += 1
      }
      if (cursorRef.current >= targetRef.current.length) {
        revealingRef.current = false
        timerRef.current = null
        return
      }
      pushBubble(targetRef.current[cursorRef.current])
      cursorRef.current += 1
      timerRef.current = window.setTimeout(step, REPLAY_STEP_MS)
    }
    step()
  }

  /** 以记录内容重建回放目标：reduce-motion 整段直出，否则从零逐句放 */
  const adoptRecord = (next: NotifyRecord) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    revealingRef.current = false
    const target: Bubble[] = []
    next.turns.forEach((turn, turnIndex) => {
      if (turn.role === 'user') {
        target.push({ key: `t${turnIndex}-u`, role: 'user', text: turn.text })
        return
      }
      if (turn.search) {
        target.push({
          key: `t${turnIndex}-s`,
          role: 'search',
          text: '',
          search: turn.search,
        })
      }
      splitSentences(turn.text).forEach((sentence, index) => {
        target.push({ key: `t${turnIndex}-c${index}`, role: 'char', text: sentence })
      })
    })
    targetRef.current = target
    if (prefersReducedMotion()) {
      cursorRef.current = target.length
      setBubbles(target)
      return
    }
    cursorRef.current = 0
    setBubbles([])
    startReveal()
  }

  /** 补跑（缺失态重试 / error 档重试共用）：force 时删旧记录重生成 */
  const runGenerate = async (force = false) => {
    if (runningRef.current) {
      return
    }
    runningRef.current = true
    setPhase('generating')
    const outcome = await runSkill(skillIdOfRecordId(recordId), {
      forDate: targetOfRecordId(recordId),
      force,
    })
    runningRef.current = false
    if (!aliveRef.current) {
      return
    }
    if (outcome.ok) {
      const created = await getRecord(outcome.recordId)
      if (!aliveRef.current) {
        return
      }
      if (created) {
        void markOpened(created.id)
        setRecord(created)
        if (created.status === 'ready') {
          setPhase('ready')
          adoptRecord(created)
        } else {
          setPhase(created.status === 'error' ? 'error' : 'generating')
        }
        return
      }
    }
    setPhase('error')
  }

  /* 挂载：读记录（存在才 markOpened）；缺失态补跑一次 */
  useEffect(() => {
    const load = async () => {
      const existing = await getRecord(recordId)
      if (!aliveRef.current) {
        return
      }
      if (existing) {
        void markOpened(recordId)
        setRecord(existing)
        if (existing.status === 'ready') {
          setPhase('ready')
          adoptRecord(existing)
        } else {
          setPhase(existing.status === 'error' ? 'error' : 'generating')
        }
        return
      }
      await runGenerate(false)
    }
    void load()
    return () => {
      aliveRef.current = false
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
    // recordId 恒定（key 重挂保证），依赖只列它
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordId])

  /* status='generating'：500ms 轮询直到 ready/error（组件卸载清理） */
  useEffect(() => {
    if (phase !== 'generating' || !record) {
      return
    }
    const polling = window.setInterval(() => {
      void getRecord(record.id).then((next) => {
        if (!aliveRef.current || !next) {
          return
        }
        if (next.status === 'ready') {
          setRecord(next)
          setPhase('ready')
          adoptRecord(next)
        } else if (next.status === 'error') {
          setRecord(next)
          setPhase('error')
        }
      })
    }, POLL_MS)
    return () => window.clearInterval(polling)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, record])

  /* 新气泡/状态变化后滚到底 */
  useEffect(() => {
    const el = messagesRef.current
    if (el) {
      el.scrollTop = el.scrollHeight
    }
  }, [bubbles.length, phase, searching])

  /** 关闭 / 侧滑关闭共用：记录存在才 markClosed → closePage（回通知中心） */
  const handleClose = useCallback(() => {
    if (record) {
      void markClosed(record.id)
    }
    closePage()
  }, [record])
  useSwipeToClose(pageRef, handleClose)

  /**
   * 追问：乐观插入 user 气泡 → sendFollowup（本轮可选联网检索）→
   * 成功立即追加检索 chip + 角色句子，并重新拉记录保证多轮状态最新。
   */
  const handleSend = async () => {
    const text = draft.trim()
    if (!text || sending || phase !== 'ready') {
      return
    }
    setSending(true)
    setDraft('')
    const optimisticKey = `u-send-${Date.now()}`
    pushBubble({ key: optimisticKey, role: 'user', text })
    if (searchOn) {
      setSearching(true)
    }
    try {
      const outcome = await sendFollowup(recordId, text, { search: searchOn })
      if (!aliveRef.current) {
        return
      }
      if (!outcome.ok) {
        showToast({ key: 'notifyPageSendFailed', type: 'error' })
        // 撤掉乐观插入的气泡，避免失败重试时出现两条一样的用户消息
        setBubbles((prev) => prev.filter((bubble) => bubble.key !== optimisticKey))
        setDraft(text)
        return
      }
      const base = Date.now()
      if (outcome.search) {
        pushBubble({
          key: `s-send-${base}`,
          role: 'search',
          text: '',
          search: outcome.search,
        })
      } else if (searchOn && outcome.searchNote) {
        showToast({ key: 'notifyPageSearchFailed' })
      }
      outcome.sentences.forEach((sentence, index) => {
        pushBubble({ key: `c-send-${base}-${index}`, role: 'char', text: sentence })
      })
      // 重新拉记录：连续追问时下一次使用的是最新 turns/状态
      const fresh = await getRecord(recordId)
      if (fresh && aliveRef.current) {
        setRecord(fresh)
        setPhase(
          fresh.status === 'error'
            ? 'error'
            : fresh.status === 'generating'
              ? 'generating'
              : 'ready'
        )
      }
    } finally {
      if (aliveRef.current) {
        setSending(false)
        setSearching(false)
      }
    }
  }

  const searchCount = (meta: NotifySearchMeta): number => meta.hits.length

  return (
    <div ref={pageRef} className={styles.page} role="dialog" aria-label={skillTitle}>
      <header className={styles.header}>
        <button
          type="button"
          className={styles.iconBtn}
          aria-label={t('notifyPageBack')}
          onClick={handleClose}
        >
          <NotifyBackIcon />
        </button>
        <span
          className={styles.avatar}
          style={
            persona?.color
              ? { backgroundColor: `${persona.color}22`, color: persona.color }
              : undefined
          }
          aria-hidden
        >
          {persona?.sprite ? (
            <img className={styles.avatarImg} src={persona.sprite} alt="" />
          ) : (
            (persona?.name ?? '她').slice(0, 1)
          )}
        </span>
        <div className={styles.heading}>
          <span className={styles.title}>{skillTitle}</span>
          <span className={styles.role}>
            {persona?.name ? `${persona.name} · ${eventDateKey}` : eventDateKey}
          </span>
        </div>
      </header>

      <div className={styles.messages} ref={messagesRef}>
        <div className={styles.dateChip}>{eventDateKey}</div>
        {bubbles.map((bubble) => {
          if (bubble.role === 'search') {
            const meta = bubble.search
            if (!meta) {
              return null
            }
            return (
              <div key={bubble.key} className={styles.rowSearch}>
                <button
                  type="button"
                  className={styles.searchChip}
                  onClick={() => setSourceSheet(meta)}
                >
                  <IconGlobeLanguageOutline14 />
                  <span>{t('notifyPageSearchDone', { count: searchCount(meta) })}</span>
                </button>
              </div>
            )
          }
          return bubble.role === 'char' ? (
            <div key={bubble.key} className={styles.rowChar}>
              <div
                className={styles.bubbleChar}
                style={persona?.color ? { borderLeftColor: persona.color } : undefined}
              >
                {bubble.text}
              </div>
            </div>
          ) : (
            <div key={bubble.key} className={styles.rowUser}>
              <div className={styles.bubbleUser}>{bubble.text}</div>
            </div>
          )
        })}
        {searching ? (
          <div className={styles.rowSearch} role="status">
            <span className={styles.searchingChip}>
              <TypingDots />
              {t('notifyPageSearching')}
            </span>
          </div>
        ) : null}
        {phase === 'generating' ? (
          <div className={styles.stateHint} role="status">
            <TypingDots />
            {t('notifyPageGenerating')}
          </div>
        ) : null}
        {sending && !searching ? (
          <div className={styles.rowChar} aria-hidden>
            <div className={styles.bubbleTyping}>
              <TypingDots />
            </div>
          </div>
        ) : null}
        {phase === 'error' ? (
          <div className={styles.stateError}>
            <span>{t('notifyPageError')}</span>
            {record?.error ? <span className={styles.errorDetail}>{record.error}</span> : null}
            <Button size="s" variant="outlined" onClick={() => void runGenerate(true)}>
              {t('retry')}
            </Button>
          </div>
        ) : null}
      </div>

      <footer
        ref={composerRef}
        className={styles.composer}
        style={keyboardLift > 0 ? { transform: `translateY(${-keyboardLift}px)` } : undefined}
      >
        <button
          type="button"
          className={clsx(styles.searchToggle, searchOn && styles.searchToggleOn)}
          aria-label={t('notifySearchToggle')}
          aria-pressed={searchOn}
          disabled={sending || phase !== 'ready'}
          onClick={() => setSearchOn((value) => !value)}
        >
          <IconGlobeLanguageOutline14 />
        </button>
        <input
          className={styles.input}
          value={draft}
          placeholder={t('notifyPageInputPlaceholder')}
          aria-label={t('notifyPageInputPlaceholder')}
          disabled={sending || phase !== 'ready'}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              void handleSend()
            }
          }}
        />
        <button
          type="button"
          className={styles.sendBtn}
          aria-label={t('send')}
          disabled={sending || phase !== 'ready' || !draft.trim()}
          onClick={() => void handleSend()}
        >
          <IconSendOutline16 />
        </button>
      </footer>

      {sourceSheet ? (
        <Modal title={t('notifyPageSearchSources')} onClose={() => setSourceSheet(null)}>
          <div className={styles.sources}>
            {sourceSheet.hits.map((hit, index) => (
              <a
                key={`${hit.url}-${index}`}
                className={styles.sourceCard}
                href={hit.url}
                target="_blank"
                rel="noreferrer"
              >
                <span className={styles.sourceTitle}>{hit.title}</span>
                <span className={styles.sourceSnippet}>{hit.snippet}</span>
                <span className={styles.sourceUrl}>{hit.url}</span>
              </a>
            ))}
          </div>
        </Modal>
      ) : null}
    </div>
  )
}
