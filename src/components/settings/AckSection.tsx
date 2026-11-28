import { useTranslate } from '../../i18n/index.js'
import { IconRightUpOutline14 } from '../base/icons.js'
import styles from './AckSection.module.css'

/**
 * 设置 → 致谢：致谢本项目依赖/灵感的开源项目与开源协议。
 * 美术沿用监控台/供应商列表同款边框行卡与设计令牌，不引入新依赖；
 * 链接一律新窗口打开（target="_blank" + rel="noopener noreferrer"）。
 */
export const AckSection = () => {
  const t = useTranslate()
  return (
    <div className={styles.section}>
      <div className={styles.title}>{t('settingsAckTitle')}</div>
      <div className={styles.card}>
        <div className={styles.cardText}>{t('settingsAckDeepseek')}</div>
        <a
          className={styles.link}
          href="https://github.com/deepseek-ai/chat-demo"
          target="_blank"
          rel="noopener noreferrer"
        >
          github.com/deepseek-ai/chat-demo
          <IconRightUpOutline14 />
        </a>
      </div>
      <div className={styles.card}>
        <div className={styles.cardText}>{t('settingsAckWebtool')}</div>
        <a
          className={styles.link}
          href="https://github.com/illegal-xd/WebTool-DeepSeek"
          target="_blank"
          rel="noopener noreferrer"
        >
          github.com/illegal-xd/WebTool-DeepSeek
          <IconRightUpOutline14 />
        </a>
      </div>
      <div className={styles.card}>
        <div className={styles.cardText}>{t('settingsAckLicense')}</div>
      </div>
    </div>
  )
}
