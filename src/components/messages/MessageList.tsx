import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import {
  buildMessageVersions,
  getVisibleMessages,
  type MessageVersions,
} from '../../services/chat/branches.js'
import { selectMessageVersion } from '../../services/chat/store.js'
import type {
  AssistantMessage as AssistantMessageType,
  Session,
  TextPart,
} from '../../services/chat/types.js'
import { closeSearchPanel } from '../search/searchPanelState.js'
import { AssistantMessage } from './AssistantMessage.js'
import { ScrollToBottomContext } from './scrollContext.js'
import { UserMessage } from './UserMessage.js'
import type { Message } from '../../services/chat/types.js'

/**
 * 会话共用可重试的附件上传失败入口，覆盖当前提问与历史消息中的附件。
 * 点击后按失败的回答重新补传附件并请求。
 */
const getUploadRetryId = (messages: Message[], streaming: boolean) => {
  const last = messages.at(-1)
  return !streaming &&
    last?.role === 'assistant' &&
    last.status === 'error' &&
    last.error?.kind === 'upload' &&
    last.error.retryable
    ? last.id
    : null
}
import styles from './MessageList.module.css'

/** 距底部小于该值时视为在底部，流式内容增长时跟随 */
const STICKY_THRESHOLD = 40
const EMPTY_VERSIONS: MessageVersions = { ids: [], index: -1 }

/* ---------------------------------------------------------------- 历史消息懒渲染 */

/**
 * 懒渲染预加载边距：元素距视口 1200px 内就提前跑完整渲染，滚动时用户基本
 * 看不到占位→完整内容的替换瞬间（替换发生在屏外）。
 */
const LAZY_ROOT_MARGIN = '1200px 0px'
/** 首帧同步渲染的末尾条数：打开会话默认钉在底部，这些消息一定在视口附近，
 *  同步给完整渲染避免首帧占位闪一下。 */
const EAGER_TAIL_COUNT = 8
/** 占位纯文本的截断字数：粗略近似原文高度，减小滚动条跳动 */
const PLACEHOLDER_MAX_CHARS = 1200

/**
 * 长会话的性能占位：离屏的历史 assistant 消息不跑 mdast 解析 + 完整 React/DOM
 * 渲染，只放一段纯文本截断；IntersectionObserver 进入视口（含预加载边距）后
 * 换完整渲染，且此后不再降级——来回滚动不闪、不重复解析。
 * 程序化滚动兼容：本应用没有滚动到任意消息的入口（分支切换/滚动条/拖动都走
 * 视口进入路径），IO 对任何方式引起的位置变化都会正常触发。
 */
const LazyAssistantMessage = memo(function LazyAssistantMessage({
  message,
  rendered,
  onVisible,
  sessionId,
  isLast,
  streaming,
  busy,
  versions,
  onSelectVersion,
}: {
  message: AssistantMessageType
  rendered: boolean
  onVisible: (id: string) => void
  sessionId: string
  isLast: boolean
  streaming: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: (messageId: string, anchorTop: number) => void
}) {
  const placeholderRef = useRef<HTMLDivElement>(null)
  // 进入视口（含边距）后换完整渲染；渲染过的不再降级，观察器随即拆除。
  useEffect(() => {
    if (rendered) {
      return
    }
    const el = placeholderRef.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      onVisible(message.id) // 环境不支持 IO 时直接全量渲染，宁可多花内存不坏功能
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          onVisible(message.id)
        }
      },
      { rootMargin: LAZY_ROOT_MARGIN }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [rendered, message.id, onVisible])

  const full = (
    <AssistantMessage
      sessionId={sessionId}
      message={message}
      isLast={isLast}
      streaming={streaming}
      busy={busy}
      versions={versions}
      onSelectVersion={onSelectVersion}
    />
  )
  if (rendered) {
    return full
  }
  // 占位：正文纯文本截断（消息结构/代码块的高度差异靠预加载边距兜住）
  const preview = message.blocks
    .filter((block): block is TextPart => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim()
  const truncated =
    preview.length > PLACEHOLDER_MAX_CHARS
      ? `${Array.from(preview).slice(0, PLACEHOLDER_MAX_CHARS).join('')}…`
      : preview
  return (
    <div ref={placeholderRef} className={styles.message}>
      {truncated ? <p className={styles.lazyPreview}>{truncated}</p> : null}
    </div>
  )
})

export const MessageList = ({
  session,
  streaming,
  footer,
}: {
  session: Session
  streaming: boolean
  footer: React.ReactNode
}) => {
  const isMobile = useIsMobile()
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const stickyRef = useRef(true)
  const scrollTopRef = useRef(0)
  const restoreScrollRef = useRef<{ messageId: string; top: number } | null>(null)
  const messages = getVisibleMessages(session)
  const [previousVersions, setPreviousVersions] = useState(() =>
    buildMessageVersions(session, new Map())
  )
  const versions = useMemo(
    () => buildMessageVersions(session, previousVersions),
    [session, previousVersions]
  )
  if (versions !== previousVersions) {
    setPreviousVersions(versions)
  }
  const lastMessageId = messages.at(-1)?.id
  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current
    if (el && stickyRef.current) {
      el.scrollTop = el.scrollHeight
      scrollTopRef.current = el.scrollTop
    }
  }, [])

  // 内容、键盘和输入框高度变化时，继续遵循当前跟随状态。
  useLayoutEffect(() => {
    const content = contentRef.current
    const scroll = scrollRef.current
    if (!content || !scroll) {
      return
    }
    const observer = new ResizeObserver(scrollToBottom)
    observer.observe(content)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [isMobile, scrollToBottom])

  // 切换版本后将选择器留在原位置，避免回答长短变化导致操作区跳出视口。
  useLayoutEffect(() => {
    const anchor = restoreScrollRef.current
    const scroll = scrollRef.current
    if (anchor && scroll) {
      const switcher = scroll.querySelector<HTMLElement>(
        `[data-message-version="${CSS.escape(anchor.messageId)}"]`
      )
      if (switcher) {
        scroll.scrollTop += switcher.getBoundingClientRect().top - anchor.top
      }
      restoreScrollRef.current = null
      return
    }
    stickyRef.current = true
    scrollToBottom()
  }, [session.id, lastMessageId, scrollToBottom])

  useEffect(closeSearchPanel, [session.id, lastMessageId])

  const selectVersion = useCallback(
    (messageId: string, anchorTop: number) => {
      if (streaming) {
        return
      }
      restoreScrollRef.current = { messageId, top: anchorTop }
      stickyRef.current = false
      closeSearchPanel()
      selectMessageVersion(session.id, messageId)
    },
    [session.id, streaming]
  )

  // 跨移动端断点时切换滚动层，并保持输入框及当前阅读位置。
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    if (stickyRef.current) {
      scrollToBottom()
    } else {
      el.scrollTop = scrollTopRef.current
    }
    const onScroll = () => {
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICKY_THRESHOLD
      // 仅在用户向上滚动时停止跟随底部，布局或内容增高时保持跟随状态。
      if (nearBottom) {
        stickyRef.current = true
      } else if (el.scrollTop < scrollTopRef.current) {
        stickyRef.current = false
      }
      scrollTopRef.current = el.scrollTop
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [isMobile, scrollToBottom])

  const lastIndex = messages.length - 1
  const uploadRetryId = getUploadRetryId(messages, streaming)
  /* 懒渲染账本：按会话重置；末尾 EAGER_TAIL_COUNT 条经 rendered 计算直接全量渲染
     （打开会话默认钉底，这批一定在视口附近），更早的历史先占位、进视口（IO）再升级。
     渲染过的永不降级。 */
  const [renderedState, setRenderedState] = useState<{ sessionId: string; ids: Set<string> }>(
    () => ({ sessionId: session.id, ids: new Set<string>() })
  )
  if (renderedState.sessionId !== session.id) {
    setRenderedState({ sessionId: session.id, ids: new Set<string>() })
  }
  const markRendered = useCallback(
    (messageId: string) => {
      setRenderedState((prev) => {
        if (prev.ids.has(messageId)) {
          return prev
        }
        const next = new Set(prev.ids)
        next.add(messageId)
        return { sessionId: prev.sessionId, ids: next }
      })
    },
    []
  )
  return (
    <ScrollToBottomContext.Provider value={scrollToBottom}>
      <div ref={isMobile ? undefined : scrollRef} className={styles.container}>
        <div ref={isMobile ? scrollRef : undefined} className={styles.scroll}>
          <div ref={contentRef} className={styles.column}>
            {messages.map((message, index) =>
              message.role === 'user' ? (
                <UserMessage
                  key={message.id}
                  sessionId={session.id}
                  message={message}
                  retryUploadId={uploadRetryId}
                  isFirst={index === 0}
                  isLast={index === lastIndex || index === lastIndex - 1}
                  busy={streaming}
                  versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                  onSelectVersion={selectVersion}
                />
              ) : (
                <LazyAssistantMessage
                  key={message.id}
                  sessionId={session.id}
                  message={message}
                  isLast={index === lastIndex}
                  streaming={streaming && index === lastIndex}
                  busy={streaming}
                  versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                  onSelectVersion={selectVersion}
                  rendered={
                    index === lastIndex ||
                    index + EAGER_TAIL_COUNT > lastIndex ||
                    renderedState.ids.has(message.id)
                  }
                  onVisible={markRendered}
                />
              )
            )}
          </div>
        </div>
        {footer}
      </div>
    </ScrollToBottomContext.Provider>
  )
}
