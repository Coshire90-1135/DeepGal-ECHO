import clsx from 'clsx'
import { useEffect, useId, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useAnchoredPosition, useDismiss } from './anchored.js'
import { IconCheckOutline16, IconChevronDownOutline14 } from './icons.js'
import styles from './Select.module.css'

export type SelectOption<T extends string> = { value: T; label: string; lang?: string }

/**
 * 胶囊形选择器：触发器高 36px、圆角 18px、浅灰底，下拉菜单选中项右侧打勾；
 * 点外部或 Esc 关闭。value 不匹配任何选项时触发器显示 placeholder。
 *
 * variant='field'：设置页表单行里的直角描边样式（v0.2.4 起替换原生 <select>）——
 * 原生下拉浮层由浏览器/系统绘制，深色主题下会出现「白底白字」看不见选项
 * （用户实测截图：预设列表只认出高亮行），应用内菜单完全受主题令牌控制。
 *
 * 键盘：Enter/Space/↑/↓ 打开菜单，↑/↓ 移动高亮项，Enter 选中，Esc/Tab 关闭；
 * 高亮项通过 aria-activedescendant 暴露（v0.2.4：替换原生下拉后要保住键盘可达性）。
 */
export const Select = <T extends string>({
  value,
  options,
  onChange,
  placeholder,
  ariaLabel,
  className,
  disabled = false,
  variant = 'pill',
  size = 'm',
  block = false,
  menuAlign,
}: {
  value: T
  options: SelectOption<T>[]
  onChange: (value: T) => void
  placeholder?: string
  ariaLabel?: string
  className?: string
  disabled?: boolean
  /** pill（默认胶囊）| field（表单行直角描边、满宽） */
  variant?: 'pill' | 'field'
  /** field 变体的高度档：m=34px（设置页表单），s=30px（记忆页工具条） */
  size?: 'm' | 's'
  /** field 变体满宽（表单列里的下拉与输入框同宽） */
  block?: boolean
  /** 菜单对齐：默认胶囊贴右（end）、field 满宽贴左（start） */
  menuAlign?: 'start' | 'end'
}) => {
  const [open, setOpen] = useState(false)
  /** 键盘导航的高亮项下标（-1 = 无） */
  const [activeIndex, setActiveIndex] = useState(-1)
  const current = options.find((option) => option.value === value)
  const isField = variant === 'field'
  const listId = useId()
  // 菜单贴边展开，最多 320px 高，超出在菜单内滚动
  const { anchorRef, floatingRef, position } = useAnchoredPosition<
    HTMLButtonElement,
    HTMLDivElement
  >(open, { align: menuAlign ?? (isField ? 'start' : 'end'), maxHeight: 320, minSpace: 160 })
  // Esc 只关菜单，不让外层弹窗一起关闭
  useDismiss(open, [anchorRef, floatingRef], () => setOpen(false), { captureEscape: true })

  const currentIndex = () => {
    const index = options.findIndex((option) => option.value === value)
    return index >= 0 ? index : 0
  }
  const openMenu = () => {
    setActiveIndex(currentIndex())
    setOpen(true)
  }
  const choose = (index: number) => {
    const option = options[index]
    if (!option) {
      return
    }
    setOpen(false)
    onChange(option.value)
  }

  // 键盘移动高亮时把选项滚进可视区（菜单自身有 maxHeight 滚动）
  useEffect(() => {
    if (!open || activeIndex < 0) {
      return
    }
    const item = floatingRef.current?.children[activeIndex] as HTMLElement | undefined
    item?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, floatingRef, open])

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const { key } = event
    if (!open) {
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') {
        event.preventDefault()
        openMenu()
      }
      return
    }
    if (key === 'Tab') {
      setOpen(false)
      return
    }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((index) => {
        const from = index < 0 ? currentIndex() : index
        const delta = key === 'ArrowDown' ? 1 : -1
        return Math.min(options.length - 1, Math.max(0, from + delta))
      })
      return
    }
    if (key === 'Home' || key === 'End') {
      event.preventDefault()
      setActiveIndex(key === 'Home' ? 0 : options.length - 1)
      return
    }
    if (key === 'Enter' || key === ' ') {
      event.preventDefault()
      choose(activeIndex)
    }
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={clsx(
          styles.trigger,
          open && styles.open,
          isField && styles.field,
          isField && size === 's' && styles.fieldSmall,
          isField && block && styles.block,
          className
        )}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={
          open && activeIndex >= 0 ? `${listId}-opt-${activeIndex}` : undefined
        }
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={onTriggerKeyDown}
      >
        {current ? (
          <span lang={current.lang}>{current.label}</span>
        ) : (
          <span className={styles.placeholder}>{placeholder}</span>
        )}
        <span className={styles.arrow}>
          <IconChevronDownOutline14 />
        </span>
      </button>
      {open && !disabled
        ? createPortal(
            <div
              ref={floatingRef}
              id={listId}
              className={clsx(styles.menu, isField && styles.menuField)}
              style={position ?? undefined}
              role="listbox"
              aria-label={ariaLabel}
            >
              {options.map((option, index) => (
                <div
                  key={option.value}
                  id={`${listId}-opt-${index}`}
                  role="option"
                  lang={option.lang}
                  aria-selected={option.value === value}
                  className={clsx(styles.option, index === activeIndex && styles.optionActive)}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => choose(index)}
                >
                  <span>{option.label}</span>
                  {option.value === value ? <IconCheckOutline16 /> : null}
                </div>
              ))}
            </div>,
            document.body
          )
        : null}
    </>
  )
}
