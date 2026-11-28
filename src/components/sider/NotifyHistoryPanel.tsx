import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  isNativePlatform,
  notifyNowDate,
  openCenter,
  unreadCount,
  useNotifyUi,
} from '../../services/notify/index.js'
import { NotifyBellIcon } from '../notify/notifyIcons.js'
import siderStyles from './Sider.module.css'
import styles from './NotifyHistoryPanel.module.css'

/**
 * v1.1.0：侧栏通知铃铛入口。
 * v1.2.0：不再弹小面板——直接打开「通知中心」二级页（记录列表）；
 * 图标右上角显示未读条数（>99 → 99+）。
 */
export const NotifyBell = () => {
  const t = useTranslate()
  const [unread, setUnread] = useState(0)
  const centerOpen = useNotifyUi((state) => state.centerOpen)
  const openPage = useNotifyUi((state) => state.openPage)

  // 未读数：进入/退出中心、关闭会话后重算（通知页 markClosed 是异步落库）
  useEffect(() => {
    if (!isNativePlatform()) {
      return
    }
    let alive = true
    void unreadCount(notifyNowDate().getTime()).then((count) => {
      if (alive) {
        setUnread(count)
      }
    })
    return () => {
      alive = false
    }
  }, [centerOpen, openPage])

  // 防呆：非原生平台整个入口不渲染（hooks 先行，规则顺序不受早退影响）
  if (!isNativePlatform()) {
    return null
  }

  return (
    <button
      type="button"
      className={siderStyles.settings}
      aria-label={t('settingDialogAsideNotifyOptionLabel')}
      onClick={openCenter}
    >
      <span className={siderStyles.settingsIcon}>
        <NotifyBellIcon />
        {unread > 0 ? (
          <span className={styles.badge} aria-hidden>
            {unread > 99 ? '99+' : unread}
          </span>
        ) : null}
      </span>
      <span className={siderStyles.settingsLabel}>{t('settingDialogAsideNotifyOptionLabel')}</span>
    </button>
  )
}
