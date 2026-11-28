import { useEffect } from 'react'
import styles from './Lightbox.module.css'

/**
 * 极简图片 lightbox：全屏遮罩 + 图片 contain，点遮罩/Esc 关闭。
 * 应用内放大（替代 window.open 新窗口）：blob URL 新窗口在 APK WebView 打不开
 * （Android WebView 默认丢弃新窗口请求），且来源 URL 的 revoke 会与新窗口抓取
 * 竞态导致放大窗白屏；应用内展示与来源组件的生命周期彻底解耦。
 */
export const Lightbox = ({
  src,
  alt,
  onClose,
}: {
  src: string
  alt?: string
  onClose: () => void
}) => {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])
  return (
    <div className={styles.overlay} onClick={onClose} role="button" tabIndex={-1} aria-label={alt}>
      <img
        className={styles.image}
        src={src}
        alt={alt ?? ''}
        decoding="async"
        onClick={(e) => e.stopPropagation()}
      />
    </div>
  )
}
