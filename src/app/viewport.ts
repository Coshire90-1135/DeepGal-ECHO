import { Capacitor } from '@capacitor/core'
import type { PluginListenerHandle } from '@capacitor/core'
import { Keyboard } from '@capacitor/keyboard'
import type { KeyboardInfo } from '@capacitor/keyboard'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react'

/** 窄于 768px 按移动端布局 */
const query = window.matchMedia('not all and (min-width: 768px)')

const subscribe = (onChange: () => void) => {
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

export const useIsMobile = () => useSyncExternalStore(subscribe, () => query.matches)

const preventPageScroll = (event: TouchEvent) => {
  if (event.touches.length !== 1) {
    return
  }
  for (
    let element = event.target instanceof Element ? event.target : null;
    element && element !== document.body;
    element = element.parentElement
  ) {
    const style = getComputedStyle(element)
    const scrollsY =
      /auto|scroll/.test(style.overflowY) && element.scrollHeight > element.clientHeight
    const scrollsX =
      /auto|scroll/.test(style.overflowX) && element.scrollWidth > element.clientWidth
    if (scrollsY || scrollsX) {
      return
    }
  }
  event.preventDefault()
}

/** 阻止移动端整页滚动，保留内部可滚动区域的滚动和双指缩放。 */
export const usePreventPageScroll = (enabled: boolean) => {
  useEffect(() => {
    if (!enabled) {
      return
    }
    document.addEventListener('touchmove', preventPageScroll, { passive: false })
    return () => document.removeEventListener('touchmove', preventPageScroll)
  }, [enabled])
}

/** 与 websearch.ts 同款判定：Capacitor 键盘监听只在 APK/原生壳里挂，web 端走 visualViewport 原逻辑 */
const isNativePlatform = (): boolean => {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

/* ------------------------------------------------------------- 键盘高度 store */

/** 键盘状态：height 为键盘像素高度（CSS px），收起时 visible=false 且 height=0 */
export type EchoKeyboardState = { visible: boolean; height: number }

let keyboardState: EchoKeyboardState = { visible: false, height: 0 }
const keyboardSubscribers = new Set<() => void>()
let keyboardStoreStarted = false
/** 收到过至少一次原生插件事件后，visualViewport 兜底不再介入 */
let nativeEventSeen = false

/**
 * v1.1.3 键盘解耦：resize:'none' + manifest adjustNothing 后 webview 不再被键盘
 * 压缩，键盘高度改由本 store 统一供给。源码口径（@capacitor/keyboard 6.0.4）：
 * Android 端 KeyboardPlugin 只消费 resizeOnFullScreen，resize 配置是 iOS-only；
 * keyboardWillShow/DidShow 由 WindowInsetsAnimation 回调派发、与软输入模式无关，
 * 高度 = IME insets 底边距 / density（CSS px）。
 */
const setKeyboardState = (visible: boolean, height: number) => {
  const next = { visible, height: Math.max(0, Math.round(height)) }
  if (keyboardState.visible === next.visible && keyboardState.height === next.height) {
    return
  }
  keyboardState = next
  // 兼容口（v1.1.1 起）：`window.addEventListener('echo-keyboard', (e) => e.detail)`
  window.dispatchEvent(new CustomEvent('echo-keyboard', { detail: next }))
  for (const notify of keyboardSubscribers) {
    notify()
  }
}

const startKeyboardStore = () => {
  if (keyboardStoreStarted) {
    return
  }
  keyboardStoreStarted = true
  if (!isNativePlatform()) {
    return
  }
  const onShow = (info: KeyboardInfo) => {
    nativeEventSeen = true
    setKeyboardState(true, info.keyboardHeight ?? 0)
  }
  const onHide = () => {
    nativeEventSeen = true
    setKeyboardState(false, 0)
  }
  // willShow/didShow 都挂：不同机型只发其一，setKeyboardState 按状态去重
  const pushHandle = (handle: Promise<PluginListenerHandle>) => {
    void handle.catch(() => {
      // 插件未就绪/机型不支持时静默放弃，visualViewport 兜底仍在
    })
  }
  pushHandle(Keyboard.addListener('keyboardWillShow', onShow))
  pushHandle(Keyboard.addListener('keyboardDidShow', onShow))
  pushHandle(Keyboard.addListener('keyboardWillHide', onHide))
  pushHandle(Keyboard.addListener('keyboardDidHide', onHide))

  // 兜底：个别 ROM 不派发 insets 动画（事件始终不到）时，用 visualViewport 与
  // 窗口高度的差值估算键盘高度。adjustNothing 下窗口不缩，这条路只有在事件
  // 缺失且 visualViewport 仍报告收缩的机型上才生效，属纯保险。
  const viewport = window.visualViewport
  const inputSelector = 'textarea, input:not([type="file"])'
  viewport?.addEventListener('resize', () => {
    if (nativeEventSeen) {
      return
    }
    const focused = document.activeElement?.matches(inputSelector) ?? false
    const delta = Math.round(window.innerHeight - viewport.height - viewport.offsetTop)
    if (focused && delta > 80) {
      setKeyboardState(true, delta)
    } else {
      setKeyboardState(false, 0)
    }
  })
}

const subscribeKeyboard = (onChange: () => void) => {
  startKeyboardStore()
  keyboardSubscribers.add(onChange)
  return () => {
    keyboardSubscribers.delete(onChange)
  }
}

/** 当前键盘状态（native 外恒为收起态，桌面/web 行为不变） */
export const useKeyboardHeight = (): EchoKeyboardState =>
  useSyncExternalStore(subscribeKeyboard, () => keyboardState)

/**
 * 底部输入区的「键盘抬升」：键盘可见且焦点在容器内时返回需要抬升的像素，否则
 * 返回 0。组件把返回值用于 `transform: translateY(-px)`——不改布局高度、不触发
 * 整页重排，页面内容与输入区彻底解耦。焦点用 document.activeElement 与容器的
 * 包含关系判定，设置弹窗等其他输入框不会误触发对应容器的抬升。
 *
 * mode：
 * - 'full'（默认）：整体抬升键盘高度，输入区底边正好落在键盘上沿（微信式吸顶）。
 * - 'above'：只抬到「焦点元素底边露出键盘上沿」所需的最小值（弹窗卡片用——整卡
 *   抬满会把卡片顶部推出屏幕）。
 */
export const useKeyboardLift = (
  containerRef: RefObject<HTMLElement>,
  options?: { mode?: 'full' | 'above' }
): number => {
  const mode = options?.mode ?? 'full'
  const { visible, height } = useKeyboardHeight()
  const [focused, setFocused] = useState(false)
  // 上一次已提交到 DOM 的位移：'above' 模式测量焦点元素时要还原出未抬升的基准
  // 位置，否则「位移改变测量值→再位移」会振荡
  const appliedRef = useRef(0)

  useEffect(() => {
    let frame = 0
    const check = () => {
      const container = containerRef.current
      const active = document.activeElement
      setFocused(!!container && !!active && container.contains(active))
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(check)
    }
    check()
    document.addEventListener('focusin', schedule)
    // focusout 在新焦点落位前触发，下一帧再判定，避免输入框间切换时闪烁
    document.addEventListener('focusout', schedule)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('focusin', schedule)
      document.removeEventListener('focusout', schedule)
      setFocused(false)
    }
  }, [containerRef])

  // 本次应抬升的量（render 期间计算，'above' 需要读布局）
  let lift = 0
  if (focused && visible && height > 0) {
    if (mode === 'full') {
      lift = height
    } else {
      const container = containerRef.current
      const active = document.activeElement
      if (container && active instanceof Element && container.contains(active)) {
        // 当前 rect 含上一次已施加的位移，还原出基准底边再算需要补的量
        const baseBottom = active.getBoundingClientRect().bottom + appliedRef.current
        const keyboardTop = window.innerHeight - height
        lift = Math.max(0, Math.min(height, Math.round(baseBottom + 12 - keyboardTop)))
      }
    }
  }

  useLayoutEffect(() => {
    appliedRef.current = lift
  })

  return lift
}

/**
 * 移动端页面跟随视觉视口，键盘弹出后顶栏和输入框仍留在可见区域。
 * v1.1.3 键盘解耦：原生壳改走 resize:'none' + adjustNothing，webview 不再被键盘
 * 压缩，页面保持全高，输入区由 useKeyboardLift 独立抬升——所以原生端不再写
 * --app-viewport-height（那正是「页面被压扁」的来源），只把高度钉在窗口高度上，
 * 防 dvh/visualViewport 在个别机型跟随键盘收缩把 frame 压矮。整页跟随视觉视口
 * 的机制只保留给 web 浏览器（iOS Safari 等键盘仍会压缩 visualViewport）。
 */
export const useMobileViewport = (enabled: boolean) => {
  const frameRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const frame = frameRef.current
    if (!enabled || !frame) {
      return
    }
    if (isNativePlatform()) {
      // 原生：键盘与页面解耦，frame 高度恒为窗口高度（px 钉死，不吃 dvh）
      const pin = () => {
        frame.style.setProperty('--app-viewport-height', `${window.innerHeight}px`)
      }
      pin()
      window.addEventListener('resize', pin)
      return () => {
        window.removeEventListener('resize', pin)
        frame.style.removeProperty('--app-viewport-height')
      }
    }
    const viewport = window.visualViewport
    const inputSelector = 'textarea, input:not([type="file"])'
    let animationFrame = 0
    const reset = () => {
      frame.style.removeProperty('--app-viewport-height')
      frame.style.removeProperty('--app-viewport-top')
    }
    const update = () => {
      // 双指缩放由浏览器处理，保持当前布局尺寸。
      if (viewport && viewport.scale !== 1) {
        return
      }
      // 失焦后直接恢复 CSS 的全高布局，不等 Safari 收键盘后的 resize。
      if (!document.activeElement?.matches(inputSelector)) {
        reset()
        return
      }
      frame.style.setProperty(
        '--app-viewport-height',
        `${viewport?.height ?? window.innerHeight}px`
      )
      frame.style.setProperty('--app-viewport-top', `${viewport?.offsetTop ?? 0}px`)
    }
    const scheduleFrame = () => {
      cancelAnimationFrame(animationFrame)
      animationFrame = requestAnimationFrame(update)
    }
    const schedule = () => {
      // 先同步跟上键盘动画，下一帧再校准 Safari 延迟更新的视口读数。
      update()
      scheduleFrame()
    }
    const onFocusIn = () => {
      if (document.activeElement?.matches(inputSelector)) {
        schedule()
      }
    }

    update()
    viewport?.addEventListener('resize', schedule)
    viewport?.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    document.addEventListener('focusin', onFocusIn)
    // 等点击和焦点切换完成，避免按钮移动、或切换输入框时短暂恢复全高。
    document.addEventListener('focusout', scheduleFrame)
    return () => {
      cancelAnimationFrame(animationFrame)
      viewport?.removeEventListener('resize', schedule)
      viewport?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', scheduleFrame)
      reset()
    }
  }, [enabled])

  return frameRef
}
