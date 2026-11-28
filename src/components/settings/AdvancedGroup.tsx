import { useState, type ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import styles from './AdvancedGroup.module.css'

/**
 * v1.0.2：设置区通用「高级设置」折叠容器——次要条目（Gal 舞台/生图渠道/记忆参数等）
 * 默认收起，点标题展开。不持久化展开状态：设置弹窗关闭即卸载本组件，
 * 下次打开自动复位为收起。样式贴 cell 卡片（var(--dsw-alias-*) 描边圆角，
 * 与 Gal 演出卡/记忆注入卡同源参数），子项沿用 .cell + .cell 分隔线。
 */
export const AdvancedGroup = ({ children }: { children: ReactNode }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return (
    <div className={styles.advanced}>
      <button
        type="button"
        className={styles.advancedHead}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className={styles.advancedTitle}>{t('settingsAdvancedGroup')}</span>
        <span
          className={
            open ? `${styles.advancedChevron} ${styles.advancedChevronOpen}` : styles.advancedChevron
          }
          aria-hidden
        >
          ▸
        </span>
      </button>
      {open ? <div className={styles.advancedBody}>{children}</div> : null}
    </div>
  )
}
