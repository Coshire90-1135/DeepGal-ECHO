import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { Select } from '../base/Select.js'
import { closeMobileSim, useMobileSim } from './mobileSimState.js'
import styles from './MobileSim.module.css'

/** 设备预设：iframe 的宽高就是手机的真实布局视口（沿用旧独立页的同一套尺寸） */
type Preset = '390x844' | '412x915' | '360x800' | '768x1024'

const presets: { value: Preset; label: string }[] = [
  { value: '390x844', label: '390 × 844 · iPhone 14/15' },
  { value: '412x915', label: '412 × 915' },
  { value: '360x800', label: '360 × 800' },
  { value: '768x1024', label: '768 × 1024' },
]

/** 手机端模拟浮层：open 时才挂载（iframe 一并省掉），渲染到 body 顶层 */
export const MobileSim = () => {
  const open = useMobileSim((state) => state.open)
  if (!open) {
    return null
  }
  return <MobileSimOverlay />
}

const MobileSimOverlay = () => {
  const t = useTranslate()
  const [preset, setPreset] = useState<Preset>('390x844')
  const [width, height] = preset.split('x').map((part) => Number(part)) as [number, number]
  // 手机壳整体缩放：按窗口高度适配（transform 不改 iframe 布局视口，壳内仍是 1:1 真实像素）
  const [scale, setScale] = useState(1)
  const frameRef = useRef<HTMLIFrameElement>(null)

  // iframe 指向应用自身（web dev 即 dev server 同源地址），与主窗口共用 localStorage/IndexedDB
  const src = new URL('.', window.location.href).href

  // 顶栏与边距预留：手机壳缩放后连壳带边不超过可视高度（旧独立页 fit() 思路）
  useEffect(() => {
    const fit = () => {
      const reserved = 110
      const avail = Math.max(320, window.innerHeight - reserved)
      setScale(Math.min(1, (avail - 20) / (height + 20)))
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [height])

  // Esc 关闭（capture 阶段抢在设置弹窗 Modal 的 Esc 之前）；下拉菜单打开时先只关菜单。
  // 打开期间锁 body 滚动（全局样式本就 overflow:hidden，这里兜底设置并在卸载时还原）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return
      }
      if (document.querySelector('[role="listbox"]')) {
        return
      }
      event.stopPropagation()
      closeMobileSim()
    }
    document.addEventListener('keydown', onKeyDown, true)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.body.style.overflow = previousOverflow
    }
  }, [])

  // 重新加载：iframe.src 同值重赋也会触发重新导航（旧独立页同款做法）
  const reload = () => {
    const frame = frameRef.current
    if (frame) {
      frame.src = src
    }
  }

  return createPortal(
    <div
      className={styles.overlay}
      data-mobile-sim-overlay=""
      /* 点遮罩关闭：舞台空区域 pointer-events 穿透到遮罩，点到遮罩本体才算背景点击 */
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          closeMobileSim()
        }
      }}
    >
      <div className={styles.toolbar}>
        <span className={styles.title}>{t('mobileSimTitle')}</span>
        <label className={styles.presetLabel}>
          <span>{t('mobileSimPresetLabel')}</span>
          <Select
            ariaLabel={t('mobileSimPresetLabel')}
            value={preset}
            options={presets}
            onChange={setPreset}
          />
        </label>
        <Button variant="outlined" size="s" onClick={reload}>
          {t('mobileSimReload')}
        </Button>
        <IconButton
          className={styles.close}
          tone="primary"
          icon={<IconCloseOutline16 />}
          aria-label={t('mobileSimClose')}
          onClick={closeMobileSim}
        />
      </div>
      <div className={styles.stage}>
        <div className={styles.phone} style={{ transform: `scale(${scale.toFixed(3)})` }}>
          <iframe
            ref={frameRef}
            className={styles.frame}
            data-mobile-sim-frame=""
            src={src}
            title={t('mobileSimTitle')}
            style={{ width, height }}
            allow="microphone; camera; clipboard-read; clipboard-write"
          />
        </div>
      </div>
      <div className={styles.hint}>{t('mobileSimHint')}</div>
    </div>,
    document.body
  )
}
