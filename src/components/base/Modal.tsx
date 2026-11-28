import clsx from 'clsx'
import { useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { useKeyboardLift } from '../../app/viewport.js'
import { IconCloseOutline16 } from './icons.js'
import { IconButton } from './IconButton.js'
import styles from './Modal.module.css'

/** 当前打开的弹窗，后打开的在末尾；叠放时 Esc 只关闭最上层 */
const openModals: object[] = []

/** 遮罩 + 居中卡片，Esc / 点遮罩关闭 */
export const Modal = ({
  title,
  children,
  footer,
  closable = false,
  className,
  mainClassName,
  variant,
  onClose,
}: {
  title: ReactNode
  children?: ReactNode
  footer?: ReactNode
  /** 标题栏右侧显示关闭按钮 */
  closable?: boolean
  className?: string
  /** 内容区的 class */
  mainClassName?: string
  /** 学园清新变体（Galgame 视图侧栏等浅色场景） */
  variant?: 'gal'
  onClose: () => void
}) => {
  const t = useTranslate()
  const titleId = useId()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const contentRef = useRef<HTMLDivElement>(null)
  // v1.1.3 键盘解耦：adjustNothing 后系统不再缩放窗口，弹窗内输入框若位于屏幕
  // 下半部会被键盘遮住。这里用 useKeyboardLift 'above' 模式做最小抬升——键盘可见
  // 且焦点在弹窗内时，把卡片抬到焦点元素底边露出键盘上沿所需的最小位移
  // （transform 不改布局高度，弹窗内部不重排；无键盘/焦点在外时恒为 0）。
  const lift = useKeyboardLift(contentRef, { mode: 'above' })
  useEffect(() => {
    const token = {}
    openModals.push(token)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && openModals.at(-1) === token) {
        onCloseRef.current()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      openModals.splice(openModals.indexOf(token), 1)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  // 焦点管理：打开时记录触发元素并抢焦进弹窗，关闭后还原（元素已摘除则不还）
  useEffect(() => {
    const content = contentRef.current
    if (!content) {
      return
    }
    const previous = document.activeElement as HTMLElement | null
    content.focus()
    return () => {
      if (previous?.isConnected) {
        previous.focus()
      }
    }
  }, [])

  /** Tab 焦点环绕：Shift+Tab 从首元素往外绕到末尾，Tab 从末元素往外绕回头部 */
  const onTrapKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') {
      return
    }
    const container = contentRef.current
    if (!container) {
      return
    }
    const focusable = container.querySelectorAll<HTMLElement>(
      'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
    )
    if (focusable.length === 0) {
      return
    }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = document.activeElement
    if (event.shiftKey) {
      if (active === first || active === container) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || active === container) {
      event.preventDefault()
      first.focus()
    }
  }

  return createPortal(
    <div
      className={styles.overlay}
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        ref={contentRef}
        className={clsx(styles.content, variant === 'gal' && styles.gal, className)}
        style={lift > 0 ? { transform: `translateY(${-lift}px)` } : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onTrapKeyDown}
      >
        <div className={styles.header}>
          <div id={titleId} className={styles.title}>
            {title}
          </div>
          {closable ? (
            <IconButton
              className={styles.close}
              tone="primary"
              icon={<IconCloseOutline16 />}
              aria-label={t('close')}
              onClick={onClose}
            />
          ) : null}
        </div>
        {children ? <div className={clsx(styles.main, mainClassName)}>{children}</div> : null}
        {footer ? <div className={styles.footer}>{footer}</div> : null}
      </div>
    </div>,
    document.body
  )
}
