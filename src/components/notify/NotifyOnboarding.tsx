import { useEffect, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { LocalNotifications } from '@capacitor/local-notifications'
import { useTranslate } from '../../i18n/index.js'
import { getNotifyPermissionState } from '../../services/notify/index.js'
import { openNotificationSettings } from '../../services/native/echoSettings.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import styles from './NotifyOnboarding.module.css'

/**
 * v1.1.1：首启通知权限引导弹窗（仅 APK 原生环境生效；桌面自渲染 null）。
 *
 * 背景：scheduler 启动期不再静默请求权限/把用户拽去系统设置（v1.1.1 改造），
 * 第一次进入软件时由这里给一句解释再让用户决定是否开启。
 *
 * 触发时序（挂载后异步判定）：
 * 1. 非原生直接跳过；
 * 2. 已有 chatbox:notify-onboarded 标记 → 只引导一次，永不再弹；
 * 3. 通知权限是 denied/granted → 不弹（denied 避免每次启动骚扰，靠设置区按钮引导；
 *    granted 无需引导）；
 * 4. 仅 prompt 且无标记 → 延迟 SPLASH_GRACE_MS 后弹 Modal。Splash 组件没有可订阅的
 *    完成态（内部状态机等用户点 ENTER 才退场），只能用固定延迟兜底等它进场；Modal
 *    （z-index 1000）低于 Splash（2147483000），若用户还没点 ENTER，弹窗先压在启动页
 *    下面，退场后自然露出。
 *
 * 标记在「决定要弹」时就写入：无论用户走哪条路径（去开启 / 暂不 / Esc / 点遮罩关闭）
 * 都保证只引导这一次。
 */

/** 首启已引导标记：直接 localStorage，不经 settings.ts（纯一次性引导 flag，非用户设置） */
const ONBOARDED_KEY = 'chatbox:notify-onboarded'

/** 等 Splash 进场的兜底延迟（Splash 约在 1s 打字 + 停顿后进入问候段） */
const SPLASH_GRACE_MS = 1600

export const NotifyOnboarding = () => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) {
      return
    }
    let cancelled = false
    let timer = 0
    void (async () => {
      try {
        if (localStorage.getItem(ONBOARDED_KEY)) {
          return
        }
        const state = await getNotifyPermissionState()
        if (cancelled || state !== 'prompt') {
          return
        }
        // 弹出前就写标记：任何关闭路径都只引导这一次
        localStorage.setItem(ONBOARDED_KEY, '1')
        timer = window.setTimeout(() => {
          if (!cancelled) {
            setOpen(true)
          }
        }, SPLASH_GRACE_MS)
      } catch {
        // 权限探测失败不弹也不写标记：下次启动再试一次
      }
    })()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [])

  /** 「去开启」：先走系统权限对话框；仍被拒（Android 拒过一次后对话框不再弹）时
      转跳系统通知设置页补救。无论结果如何弹窗都关闭（flag 已写）。 */
  const goEnable = () => {
    setOpen(false)
    void LocalNotifications.requestPermissions()
      .then((status) => {
        if (status.display !== 'granted') {
          return openNotificationSettings()
        }
        return undefined
      })
      .catch(() => openNotificationSettings())
  }

  if (!open) {
    return null
  }
  return (
    <Modal
      title={t('notifyOnboardTitle')}
      onClose={() => setOpen(false)}
      footer={
        <>
          <Button variant="outlined" autoFocus onClick={() => setOpen(false)}>
            {t('notifyOnboardLater')}
          </Button>
          <Button onClick={goEnable}>{t('notifyOnboardGo')}</Button>
        </>
      }
    >
      <p className={styles.body}>{t('notifyOnboardBody')}</p>
    </Modal>
  )
}
