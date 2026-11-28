import { useEffect, useState } from 'react'
import { loadGenImage } from '../../services/chat/db.js'
import type { GalImagePart } from '../../services/chat/types.js'
import { useTranslate } from '../../i18n/index.js'
import { Lightbox } from '../base/Lightbox.js'
import styles from './GalImageView.module.css'

/**
 * Gal 生图块（测试版）的三态渲染（原版聊天气泡内）：
 * generating=细进度文案占位；error=错误原因+一段说明；done=loadGenImage → objectURL
 * 展示，组件卸载（或换图）时 revoke；点击放大走应用内 lightbox（blob URL 新窗口
 * 在 APK WebView 打不开，且 revoke 会与新窗口抓取竞态）。图片宽度限制在气泡内
 * （max-width:100%）。
 */
export const GalImageView = ({ block }: { block: GalImagePart }) => {
  const t = useTranslate()
  const [url, setUserUrl] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const [zoomed, setZoomed] = useState(false)

  useEffect(() => {
    if (block.status !== 'done') {
      return
    }
    let objectUrl: string | null = null
    let alive = true
    void loadGenImage(block.id)
      .then((blob) => {
        if (!alive) {
          return
        }
        if (!blob) {
          // 原件不在库里（换浏览器/清库/导入的旧档）：按失败兜底说明，不留破图
          setMissing(true)
          return
        }
        objectUrl = URL.createObjectURL(blob)
        setUserUrl(objectUrl)
      })
      .catch(() => {
        if (alive) {
          setMissing(true)
        }
      })
    return () => {
      alive = false
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl)
      }
    }
  }, [block.status, block.id])

  if (block.status === 'generating') {
    return (
      <div className={styles.wrap}>
        <span className={styles.generating}>
          <span className={styles.dot} />
          {t('galImageGenerating')}
        </span>
      </div>
    )
  }
  if (block.status === 'error') {
    return (
      <div className={styles.wrap}>
        <div className={styles.error}>{t('galImageFailed')}</div>
        <div className={styles.errorHint}>
          {t('galImageFailedHint', { message: block.error ?? '' })}
        </div>
      </div>
    )
  }
  if (missing) {
    return (
      <div className={styles.wrap}>
        <div className={styles.missing}>{t('galImageMissing')}</div>
      </div>
    )
  }
  if (!url) {
    // done 但 blob 还在读：瞬态，先不渲染
    return null
  }
  return (
    <div className={styles.wrap}>
      <img
        className={styles.image}
        src={url}
        alt={block.prompt ?? ''}
        decoding="async"
        onClick={() => setZoomed(true)}
      />
      {block.note ? <div className={styles.note}>{block.note}</div> : null}
      {block.revisedPrompt ? <div className={styles.revised}>{block.revisedPrompt}</div> : null}
      {zoomed ? <Lightbox src={url} alt={block.prompt ?? ''} onClose={() => setZoomed(false)} /> : null}
    </div>
  )
}
