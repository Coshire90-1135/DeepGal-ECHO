import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import styles from './Splash.module.css'

/** TIME 行的时钟刷新间隔（保持走秒无感；启动页存活期短，一秒一帧毫无压力） */
const CLOCK_MS = 1000

/**
 * 开机启动页（Splash Screen）：电子屏终端打字机效果 + ENTER 进入。
 *
 * 状态机：boot（终端行逐字）→ pause（约 1s 停顿）→ greeting（「{称呼}，你好」
 * 逐字）→ enter（ENTER 按钮显现）→ leaving（淡出后调 onEnter 卸载）。
 * - 打字期间点击任意处 / 按任意键 = 立即补完所有行到 ENTER 步骤；
 * - ENTER 点击或按 Enter 键 = 淡出关闭进入应用；
 * - 每次页面冷加载都显示（无持久化跳过开关）；
 * - 本项目原则：prefers-reduced-motion 不旁路——OS 无障碍设置不越权，
 *   打字机与光标闪烁照常播放，这里刻意不加任何 reduced-motion 媒体查询。
 * - 版本号 APP_VERSION 由 rspack.config.ts 的 DefinePlugin 构建期注入
 *   （取 package.json 的 version），随版本更新自动变。
 */

const CHAR_MS = 26 // 每个字符的打字间隔
const LINE_GAP_MS = 300 // 换行 / 行尾的额外停顿
const PAUSE_MS = 1000 // 终端行打完后的停顿
const EXIT_MS = 360 // ENTER 后淡出时长

/**
 * 版本显示格式化：package.json 的 semver（如 `1.0.0-prev`）转展示串
 * （`v1.0.0.Prev`）——prerelease 段的连字符换点号、段首字母大写。
 * 数据源仍是构建期注入的 package.json version，这里只做展示层转换。
 */
const formatVersion = (raw: string): string => {
  const match = raw.match(/^(\d+(?:\.\d+)*)(?:-(.+))?$/)
  if (!match) {
    return `v${raw}`
  }
  const [, core, pre] = match
  if (!pre) {
    return `v${core}`
  }
  const preDisplay = pre.charAt(0).toUpperCase() + pre.slice(1)
  return `v${core}.${preDisplay}`
}

/** TIME 行格式化：本地 24 小时制 HH:MM（启动页只要「现在几点」，不带日期） */
const formatClock = (now: Date): string =>
  `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`

/** 终端引导行：用户钦定的英文原文；版本行取构建期注入的 package.json version */
const BOOT_LINES = [
  '> INITIALIZING...',
  '> LOADING CORE MODULES...',
  `> E.C.H.O. SYSTEM ${formatVersion(APP_VERSION)}`,
  '> CONNECTION ESTABLISHED.',
]

type SplashPhase = 'boot' | 'pause' | 'greeting' | 'enter' | 'leaving'

export const Splash = ({ onEnter }: { onEnter: () => void }) => {
  const t = useTranslate()
  const userName = useSettings((state) => state.userName)
  const [phase, setPhase] = useState<SplashPhase>('boot')
  const [bootShown, setBootShown] = useState('')
  const [greetingShown, setGreetingShown] = useState('')
  // TIME 行的当前时间（走秒刷新；不参与打字机， greeting 拼好即静态展示）
  const [clock, setClock] = useState(() => new Date())
  const onEnterRef = useRef(onEnter)
  onEnterRef.current = onEnter

  const bootText = BOOT_LINES.join('\n')
  /* v1.1.2 修复：t() 对缺失参数会原样保留 {name} 占位——没设置称呼时启动页
     一直显示「{name}，你好」。这里先落兜底称呼（设置里有就用，没有回 i18n
     的通用称呼），保证插值永远有值；TIME 行为独立元素，不进打字机文案。 */
  const greeting = t('splashGreeting', {
    name: userName.trim() || t('splashNameFallback'),
  })

  /** 打字期任意点击/按键：立即补完所有行到 ENTER 步骤 */
  const skipToEnd = useCallback(() => {
    if (phase === 'leaving' || phase === 'enter') {
      return
    }
    setBootShown(bootText)
    setGreetingShown(greeting)
    setPhase('enter')
  }, [phase, bootText, greeting])

  /** ENTER 点击 / Enter 键：淡出后由 leaving 分支调 onEnter */
  const enterApp = useCallback(() => {
    if (phase === 'leaving') {
      return
    }
    setBootShown(bootText)
    setGreetingShown(greeting)
    setPhase('leaving')
  }, [phase, bootText, greeting])

  // TIME 行走秒（启动页存活期短，一秒一帧无压力；卸载即清理）
  useEffect(() => {
    const id = window.setInterval(() => setClock(new Date()), CLOCK_MS)
    return () => window.clearInterval(id)
  }, [])

  // 打字推进：每个 effect 周期只走一步，靠状态变化驱动下一步
  useEffect(() => {
    if (phase === 'boot') {
      if (bootShown.length >= bootText.length) {
        const id = window.setTimeout(() => setPhase('pause'), LINE_GAP_MS)
        return () => window.clearTimeout(id)
      }
      const id = window.setTimeout(
        () => setBootShown(bootText.slice(0, bootShown.length + 1)),
        bootShown.endsWith('\n') ? LINE_GAP_MS : CHAR_MS
      )
      return () => window.clearTimeout(id)
    }
    if (phase === 'pause') {
      const id = window.setTimeout(() => setPhase('greeting'), PAUSE_MS)
      return () => window.clearTimeout(id)
    }
    if (phase === 'greeting') {
      if (greetingShown.length >= greeting.length) {
        setPhase('enter')
        return undefined
      }
      const id = window.setTimeout(
        () => setGreetingShown(greeting.slice(0, greetingShown.length + 1)),
        CHAR_MS
      )
      return () => window.clearTimeout(id)
    }
    if (phase === 'leaving') {
      const id = window.setTimeout(() => onEnterRef.current(), EXIT_MS)
      return () => window.clearTimeout(id)
    }
    return undefined
  }, [phase, bootShown, bootText, greetingShown, greeting])

  // 按键：打字期任意键跳过补完；enter 期按 Enter 进入
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      if (phase === 'enter') {
        if (event.key === 'Enter') {
          event.preventDefault()
          enterApp()
        }
        return
      }
      skipToEnd()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [phase, skipToEnd, enterApp])

  const handleOverlayClick = () => {
    if (phase === 'enter') {
      // enter 阶段点击任意处也算进入
      enterApp()
      return
    }
    skipToEnd()
  }

  const bootDone = phase !== 'boot'
  const showEnter = phase === 'enter' || phase === 'leaving'

  return (
    <div
      className={[styles.overlay, phase === 'leaving' && styles.leaving].filter(Boolean).join(' ')}
      onClick={handleOverlayClick}
    >
      <div className={styles.terminal}>
        <div className={styles.lines}>
          {bootShown}
          {bootDone ? null : <span className={styles.cursor} />}
        </div>
        {bootDone ? (
          <div className={styles.greeting}>
            {greetingShown}
            <span className={styles.cursor} />
          </div>
        ) : null}
        {/* v1.1.2：TIME 行——当前本地时间，引导行打完即常驻（不进打字机） */}
        {bootDone ? <div className={styles.timeLine}>TIME：{formatClock(clock)}</div> : null}
        {showEnter ? (
          <div className={styles.enterSlot}>
            <button type="button" className={styles.enterButton} onClick={enterApp}>
              {t('splashEnter')}
            </button>
            <span className={styles.enterHint}>{t('splashEnterHint')}</span>
          </div>
        ) : null}
      </div>
    </div>
  )
}
