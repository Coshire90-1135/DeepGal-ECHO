import { Suspense, lazy, useEffect, useState } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../i18n/index.js'
import { useSettings } from '../services/settings.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import {
  bindChatPersistence,
  initChat,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store.js'
import { SearchPanel } from '../components/search/SearchPanel.js'
import { closeSearchPanel } from '../components/search/searchPanelState.js'
import { SessionView } from '../components/session/SessionView.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { Welcome } from '../components/session/Welcome.js'
import { ensureApiKey } from '../components/settings/settingsDialogState.js'
import { Toast } from '../components/base/Toast.js'
import { showToast } from '../components/base/toastState.js'
import { Capacitor } from '@capacitor/core'
import { Splash } from '../components/splash/Splash.js'
import { onUploadNotice } from '../services/attachments.js'
import { initPersonas } from '../services/persona/service.js'
import { useMemory } from '../services/gal/memoryStore.js'
import { initNotifyScheduler } from '../services/notify/index.js'
import { NotifyOnboarding } from '../components/notify/NotifyOnboarding.js'
import { Button } from '../components/base/Button.js'
import { stopReadAloud } from '../services/speech/readAloud.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { closeMobileSider } from '../components/sider/mobileSiderState.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
// 舞台隐藏态（测试模式「隐藏舞台」）：zustand 内存态，App 是唯一判定点（见渲染分支）
import { useStageVisibility } from '../galgame/stageVisibility.js'
import styles from './App.module.css'

/* 内存/首屏优化（v1.0.0.Prev）：两块与首屏渲染无关的重 UI 拆成异步 chunk——
   - GalgameStage 连带 vendor galEngine/galStage（约 200KB min）：原版纯净模式
     （galgameView=false）完全用不到，不再进主包常驻内存；
   - SettingsDialog 连带全部设置分区/人设编辑器：打开设置才用，按需加载。
   两块都在空闲时预热（设置弹窗首启可能自动弹出，故延迟预加载兜底），本地
   chunk 加载毫秒级，用户无感知。 */
const GalgameStage = lazy(() =>
  import('../galgame/GalgameStage.js').then((m) => ({ default: m.GalgameStage }))
)
const SettingsDialog = lazy(() =>
  import('../components/settings/SettingsDialog.js').then((m) => ({ default: m.SettingsDialog }))
)
/* 手机端模拟浮层（v1.1.1，web-only）：设置入口打开，open 才真正挂载 iframe，按需 chunk 不进主包 */
const MobileSim = lazy(() =>
  import('../components/mobileSim/MobileSim.js').then((m) => ({ default: m.MobileSim }))
)
/* 通知对话页（v1.1.0）：仅 APK 原生环境会真正渲染（桌面端组件自防呆 return null），
   按需 chunk 不进主包；点系统通知/铃铛进入，本地毫秒级加载无感 */
const NotifyPage = lazy(() =>
  import('../components/notify/NotifyPage.js').then((m) => ({ default: m.NotifyPage }))
)
/* 通知中心（v1.2.0 二级页）：铃铛/点通知回列表时进入；同样按需 chunk，非原生自渲染 null */
const NotifyCenterPage = lazy(() =>
  import('../components/notify/NotifyCenterPage.js').then((m) => ({ default: m.NotifyCenterPage }))
)
/* 测试模式数据面板（v1.0.1 临时增补）：原版 UI 模式 / 舞台隐藏态的浮层（舞台正常显示时
   用 GalgameStage 内置面板），按需 chunk 不进主包 */
const TestOverlayPanel = lazy(() =>
  import('../components/debug/TestOverlayPanel.js').then((m) => ({ default: m.TestOverlayPanel }))
)

const preloadGalChunk = () => void import('../galgame/GalgameStage.js')
const preloadSettingsChunk = () => void import('../components/settings/SettingsDialog.js')
const preloadMobileSimChunk = () => void import('../components/mobileSim/MobileSim.js')

// Gal 模式开启时模块求值期就预热舞台 chunk：开场动画（Splash）期间后台加载，
// ENTER 进场时基本已就绪；关闭 Gal 模式则永不加载。
if (useSettings.getState().galgameView) {
  preloadGalChunk()
}

export const App = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const locale = useSettings((state) => state.locale)
  // 移动端侧边栏以独立抽屉管理开合状态
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !isMobile
  const ready = useChatStore((state) => state.ready)
  const initError = useChatStore((state) => state.initError)
  const saveError = useChatStore((state) => Object.values(state.sessionSaveErrors).some(Boolean))
  const importingHistory = useChatStore((state) => state.importingHistory)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const frameRef = useMobileViewport(isMobile)
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)
  const galgameView = useSettings((state) => state.galgameView)
  // 测试模式开关（原版 UI 模式也吃这个开关：浮层数据面板，v1.0.1）
  const galTestMode = useSettings((state) => state.galTestMode)
  /* 舞台隐藏态（v1.1.0）：hidden=true 表示用户在测试模式数据面板点了「隐藏舞台」，
     此时不渲染舞台、改渲染普通聊天界面；注意 galgameView 设置保持 true 不动，
     所以人设/表情/好感度/记忆协议照常注入与结算（store 侧的门控只看 galgameView） */
  const stageHidden = useStageVisibility((state) => state.hidden)
  const setStageHidden = useStageVisibility((state) => state.setHidden)
  const resetStageHidden = useStageVisibility((state) => state.reset)
  /* 舞台实际可见（App 是唯一判定点）：Gal 模式开且未处于测试模式「隐藏舞台」。
     舞台渲染分支与覆盖层布局标记（frame[data-stage-overlay]）共用这一判定 */
  const stageVisible = galgameView && !(galTestMode && stageHidden)
  // 启动页：默认每次冷加载显示；设置里可勾「跳过开场动画」直接进入（v0.1.12）
  const [splashShown, setSplashShown] = useState(() => !useSettings.getState().skipSplash)

  usePreventPageScroll(isMobile)

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onUploadNotice(showToast), [])
  // v1.2.1：长期记忆写入失败不再静默（localStorage/IndexedDB 任一失败都提示一次）
  const memoryStorageError = useMemory((state) => state.storageError)
  useEffect(() => {
    if (memoryStorageError) {
      showToast({ key: 'memoryStorageError', type: 'error' })
    }
  }, [memoryStorageError])
  useEffect(bindChatPersistence, [])
  // 人设库启动预载（v1.0.1 会话绑定人设）：新建会话钉人设是同步动作，不等库；
  // 此前只有打开设置弹窗才载入，冷启动直接发消息会拿不到人设
  useEffect(() => {
    void initPersonas()
  }, [])
  // v1.1.0：定时通知调度器（App 入口挂一次；桌面端内部 no-op 返回 native:false）
  useEffect(() => {
    void initNotifyScheduler()
  }, [])

  // 搜索结果面板只属于当前会话
  useEffect(closeSearchPanel, [activeId])
  // 切换会话时停止朗读
  useEffect(stopReadAloud, [activeId])
  // 移动端选中会话、切换布局后收起抽屉
  useEffect(closeMobileSider, [activeId, isMobile])
  /* 舞台隐藏态只在「galgameView 开 + 测试模式开」的语境里有意义：关掉任一都立刻复位，
     否则下次再开测试模式会直接停在普通界面（舞台不挂载），用户会以为舞台坏了 */
  useEffect(() => {
    if (!galgameView || !galTestMode) {
      resetStageHidden()
    }
  }, [galgameView, galTestMode, resetStageHidden])

  useEffect(() => {
    void initChat()
    // 首次打开先在设置里输入 API Key
    ensureApiKey()
    // 设置弹窗 chunk 空闲预热：首启可能自动弹出（无 Key 时），延迟加载兜底无感
    const timer = setTimeout(preloadSettingsChunk, 3000)
    // 手机端模拟 chunk 同样空闲预热（本地毫秒级，入口点开即现）；v1.1.1：APK 原生端
    // 入口被 isWebPage() 门控永不出现，预热与挂载一并跳过，不浪费包与内存
    const simTimer = Capacitor.isNativePlatform()
      ? undefined
      : setTimeout(preloadMobileSimChunk, 3000)
    return () => {
      clearTimeout(timer)
      if (simTimer !== undefined) {
        clearTimeout(simTimer)
      }
    }
  }, [])

  return (
    <>
      <div
        ref={frameRef}
        className={styles.frame}
        /* 舞台模式：侧栏切覆盖层（浮在舞台上，开合只动 transform/opacity，
           不改变舞台容器尺寸），见 App.module.css 与 Sider.module.css */
        data-stage-overlay={stageVisible ? '' : undefined}
      >
        {isMobile ? (
          <MobileSider />
        ) : (
          /* 润色（v0.1.8）：侧栏保持挂载，收起用宽度+透明度过渡取代生硬的卸载/挂载 */
          <div className={clsx(styles.siderSlot, siderCollapsed && styles.siderSlotCollapsed)}>
            <Sider />
          </div>
        )}
        <main className={styles.main}>
          {saveError ? (
            <div className={styles.saveError} role="alert">
              <span>{t('sessionSaveFailed')}</span>
              <Button
                variant="outlined"
                size="s"
                disabled={importingHistory}
                onClick={retrySaveSessions}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <div className={styles.content}>
            {siderCollapsed ? <CollapsedSider /> : null}
            {!ready || (activeId !== null && !session) ? (
              <div className={styles.loadingView}>
                {isMobile ? <MobileHeader /> : null}
                <div className={styles.loadingState} role="status" aria-live="polite">
                  <span>
                    {(!ready ? initError : sessionLoadError)
                      ? t(!ready ? 'sessionListLoadFailed' : 'sessionLoadFailed')
                      : t('sessionLoading')}
                  </span>
                  {(!ready ? initError : sessionLoadError) ? (
                    <Button
                      variant="outlined"
                      size="m"
                      onClick={() => {
                        if (!ready) {
                          void initChat()
                        } else if (activeId !== null) {
                          selectSession(activeId)
                        }
                      }}
                    >
                      {t('retry')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : stageVisible ? (
              /* 舞台隐藏（测试模式「隐藏舞台」）时不渲染舞台，落到下面的普通聊天界面——
                 这正是原实现只给舞台设 display:none、底下没有任何界面导致整块白屏的修复点 */
              <div className={styles.stageFill}>
                <Suspense fallback={null}>
                  <GalgameStage />
                </Suspense>
              </div>
            ) : session ? (
              <SessionView
                session={session}
                streaming={streaming}
                siderCollapsed={siderCollapsed}
              />
            ) : (
              <Welcome />
            )}
          </div>
        </main>
        <SearchPanel />
      </div>
      <Suspense fallback={null}>
        <SettingsDialog />
      </Suspense>
      {/* v1.2.0：通知中心二级页（z-index 1180）垫在会话页下面；关闭会话自然回到列表 */}
      <Suspense fallback={null}>
        <NotifyCenterPage />
      </Suspense>
      {/* v1.1.0：通知对话页（全屏浮层，z-index 高于通知中心；非原生/未打开时组件自渲染 null） */}
      <Suspense fallback={null}>
        <NotifyPage />
      </Suspense>
      {/* v1.1.1：首启通知权限引导弹窗（仅原生且权限 prompt 且未引导过才弹，桌面自渲染 null） */}
      <NotifyOnboarding />
      {/* 手机端模拟浮层（z-index 1100，高于设置弹窗、低于 Toast）：open 才挂载；
          v1.1.1：APK 原生端整个浮层不挂载（web 专属功能） */}
      {!Capacitor.isNativePlatform() ? (
        <Suspense fallback={null}>
          <MobileSim />
        </Suspense>
      ) : null}
      {/* 测试模式数据面板：原版 UI 模式的浮层；舞台被隐藏（已改为普通界面）时同样用它，
          面板里带「显示舞台」一键把舞台要回来。舞台正常显示时用舞台内置面板，避免两块同屏叠加 */}
      {galTestMode && (!galgameView || stageHidden) ? (
        <Suspense fallback={null}>
          <TestOverlayPanel
            /* 只有「Gal 模式 + 舞台确实隐藏」才给「显示舞台」按钮与提示；原版 UI 模式两者都不显示 */
            stageHidden={galgameView && stageHidden}
            onShowStage={() => setStageHidden(false)}
          />
        </Suspense>
      ) : null}
      <Toast />
      {/* 启动页盖在最上层（z-index 高于 Modal/Toast），ENTER 后整体卸载 */}
      {splashShown ? <Splash onEnter={() => setSplashShown(false)} /> : null}
    </>
  )
}
