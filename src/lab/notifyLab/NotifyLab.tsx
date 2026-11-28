import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import {
  checkAndRun,
  cleanupExpired,
  deleteRecord,
  describeNotifyModel,
  initNotifyScheduler,
  listRecords,
  newCustomSkill,
  NOTIFY_SKILL_IDS,
  notifyNowDate,
  openCenter,
  openRecord,
  reconcileNotify,
  runSkill,
  setSkillConfig,
  skillTitleOf,
  upsertCustomSkill,
  useNotifyConfig,
  type NotifyRecord,
} from '../../services/notify/index.js'
import {
  advanceSim,
  clearSimPending,
  clearSimPosted,
  jumpToTime,
  resetSim,
  setSimLaunchTap,
  setSimTime,
  simGoBackground,
  simLog,
  simNow,
  simReturnForeground,
  simState,
  subscribeSim,
  tapSimPlan,
  updateSim,
} from '../../services/notify/sim.js'
import {
  currentPersona,
  initPersonas,
  setActivePersona,
  upsertPersona,
  usePersonaStore,
} from '../../services/persona/service.js'
import { NotifyCenterPage } from '../../components/notify/NotifyCenterPage.js'
import { NotifyPage } from '../../components/notify/NotifyPage.js'
import styles from './notifyLab.module.css'

/** 时间格式（面板/日志用） */
const fmt = (epoch: number): string =>
  new Date(epoch).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })

const fmtShort = (epoch: number): string =>
  new Date(epoch).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })

/** 技能展示名（内置走服务层标题，自定义用事件名） */
const nameOfSkill = (skillId: string): string => skillTitleOf(skillId)

/**
 * v1.2.0：通知实验室（PC 独立页）。
 *
 * - 左边控制面板，右边手机壳里跑的是「真实通知界面」；
 * - 模拟原生运行时把权限、精确闹钟、预生成、原生闹钟投递、卓易通冻结、
 *   时间旅行、点通知全部复现，无需真机与 API Key；
 * - 所有动作都走生产代码（runSkill / reconcile / sendFollowup），不是假 UI。
 */
export const NotifyLab = () => {
  const sim = useSyncExternalStore(subscribeSim, simState, simState)
  const config = useNotifyConfig((state) => state.config)
  const persona = usePersonaStore((state) =>
    state.personas.find((item) => item.id === state.activeId)
  )
  const [ready, setReady] = useState(false)
  const [records, setRecords] = useState<NotifyRecord[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [replyDraft, setReplyDraft] = useState(sim.mockReply)
  const [hitsDraft, setHitsDraft] = useState(() => JSON.stringify(sim.mockSearchHits, null, 2))
  const [hitsError, setHitsError] = useState<string | null>(null)

  const refreshRecords = useCallback(async () => {
    setRecords(await listRecords())
  }, [])

  /* 种子：示例人设（没有就建一个）→ 启动调度器 → 默认打开通知中心 */
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        await initPersonas()
        if (!currentPersona()) {
          const created = await upsertPersona({
            name: '小夏',
            color: '#e8699c',
            prompt:
              '你是小夏，用户的恋人，语气自然、有点黏人但不腻。说话短句为主，不用旁白和括号动作。',
            greeting: '你来啦，今天过得怎么样？',
          })
          setActivePersona(created.id)
        }
        if (cancelled) {
          return
        }
        // 先打开中心再启动调度器：冷启动点通知的载荷会在 init 里 openRecord，
        // 若 init 之后再 openCenter 会把刚恢复的会话页关掉。
        openCenter()
        await initNotifyScheduler()
        await refreshRecords()
        if (!cancelled) {
          setReady(true)
          simLog('通知实验室已就绪（模拟原生运行时）', 'info')
        }
      } catch (error) {
        simLog(
          '实验室初始化失败：' + (error instanceof Error ? error.message : String(error)),
          'error'
        )
      }
    })()
    return () => {
      cancelled = true
    }
    // 只跑一次；refreshRecords 是稳定回调
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* 记录轮询：2s 刷新（生成是异步的，页面不在 lab 内等回调） */
  useEffect(() => {
    if (!ready) {
      return
    }
    const timer = window.setInterval(() => {
      void refreshRecords()
    }, 2000)
    return () => window.clearInterval(timer)
  }, [ready, refreshRecords])

  const runAction = async (label: string, action: () => Promise<unknown>) => {
    setBusy(label)
    try {
      await action()
    } catch (error) {
      simLog('操作失败：' + (error instanceof Error ? error.message : String(error)), 'error')
    } finally {
      setBusy(null)
      await refreshRecords()
    }
  }

  const ensureSkill = (skillId: (typeof NOTIFY_SKILL_IDS)[number], time: string) => {
    const current = useNotifyConfig.getState().config.skills[skillId]
    if (!current?.enabled || current.time !== time) {
      setSkillConfig(skillId, { enabled: true, time })
    }
  }

  const runSkillNow = (skillId: string) =>
    runAction('试跑 ' + nameOfSkill(skillId), async () => {
      const outcome = await runSkill(skillId, { force: true, via: 'test' })
      simLog(
        outcome.ok
          ? `试跑成功：${nameOfSkill(skillId)}（记录 ${outcome.recordId}）`
          : `试跑失败：${nameOfSkill(skillId)} · ${outcome.reason}`,
        outcome.ok ? 'info' : 'error'
      )
    })

  const runMorningNow = () =>
    runAction('早安快讯', async () => {
      ensureSkill('morningBriefing', '07:30')
      await runSkillNow('morningBriefing')
    })

  const runGoodnightNow = () =>
    runAction('晚安', async () => {
      ensureSkill('goodnight', '23:00')
      await runSkillNow('goodnight')
    })

  const runCustomNow = () =>
    runAction('自定义通知', async () => {
      const existing = useNotifyConfig.getState().config.custom[0]
      let skillId = existing?.id
      if (!skillId) {
        const template = {
          ...newCustomSkill(),
          title: '下午茶',
          time: '15:00',
          enabled: true,
          useSearch: false,
          useChatDigest: true,
          task: '提醒我放下手上的事，喝口水、活动一下肩膀，再用你的口吻催我一句。',
        }
        upsertCustomSkill(template)
        skillId = template.id
      }
      await runSkillNow(skillId)
    })

  const pregenNext = () =>
    runAction('预生成 10 秒后', async () => {
      ensureSkill('morningBriefing', '07:30')
      const target = new Date(simNow() + 10_000)
      const outcome = await runSkill('morningBriefing', {
        forDate: target,
        via: 'pregen',
        force: true,
      })
      simLog(
        outcome.ok
          ? `已预生成 10 秒后的通知，并交给原生排程（${fmtShort(target.getTime())}）`
          : '预生成失败：' + outcome.reason,
        outcome.ok ? 'info' : 'error'
      )
    })

  const pregenTomorrow = () =>
    runAction('预生成明早', async () => {
      ensureSkill('morningBriefing', '07:30')
      const target = new Date(simNow())
      target.setDate(target.getDate() + 1)
      target.setHours(7, 30, 0, 0)
      const outcome = await runSkill('morningBriefing', {
        forDate: target,
        via: 'pregen',
        force: true,
      })
      simLog(
        outcome.ok
          ? `已预生成明天 07:30 的通知（${fmt(target.getTime())}）`
          : '预生成失败：' + outcome.reason,
        outcome.ok ? 'info' : 'error'
      )
    })

  const tick = () =>
    runAction('tick', async () => {
      const ran = await checkAndRun()
      const result = await reconcileNotify()
      simLog(
        `tick：补生成 ${result.generated} / 预生成 ${result.preGenerated} / 补投 ${result.delivered} / 清理 ${result.cleaned}${ran ? '' : ''}`,
        'info'
      )
    })

  const tapLatest = () => {
    const latest = sim.posted[0]
    if (!latest) {
      simLog('通知栏为空：先跑一条通知', 'warn')
      return
    }
    tapSimPlan(latest.id)
  }

  const coldStartTap = () => {
    const latest = sim.posted[0]
    if (!latest) {
      simLog('通知栏为空：先跑一条通知', 'warn')
      return
    }
    setSimLaunchTap(latest)
    simLog('模拟冷启动：1 秒后刷新页面并消费点通知载荷', 'tap')
    window.setTimeout(() => {
      window.location.reload()
    }, 1000)
  }

  const demoFreeze = () =>
    runAction('卓易通冻结演示', async () => {
      updateSim({ platform: 'zhuoyi', freezeInBackground: true, guardRunning: false })
      ensureSkill('morningBriefing', '07:30')
      const target = new Date(simNow() + 10_000)
      const outcome = await runSkill('morningBriefing', {
        forDate: target,
        via: 'pregen',
        force: true,
      })
      if (!outcome.ok) {
        simLog('冻结演示准备失败：' + outcome.reason, 'error')
        return
      }
      simGoBackground()
      advanceSim(12_000)
      simLog('时间已前进 12 秒：卓易通冻结，系统闹钟投不出去（通知栏没有新通知）', 'warn')
    })

  const raiseForeground = () =>
    runAction('回前台补发', async () => {
      simReturnForeground()
      const result = await reconcileNotify()
      simLog(`回前台补发完成：补投 ${result.delivered} 条`, 'info')
    })

  const demoGuard = () =>
    runAction('守护演示', async () => {
      updateSim({ platform: 'zhuoyi', freezeInBackground: true, guardRunning: true })
      ensureSkill('morningBriefing', '07:30')
      const target = new Date(simNow() + 10_000)
      const outcome = await runSkill('morningBriefing', {
        forDate: target,
        via: 'pregen',
        force: true,
      })
      if (!outcome.ok) {
        simLog('守护演示准备失败：' + outcome.reason, 'error')
        return
      }
      simGoBackground()
      advanceSim(12_000)
      simLog('守护运行中：同样冻结后台，但系统闹钟照常投递', 'info')
    })

  const applyReply = () => {
    updateSim({ mockReply: replyDraft })
    simLog('已更新模拟模型回复', 'info')
  }

  const applyHits = () => {
    try {
      const parsed: unknown = JSON.parse(hitsDraft)
      if (!Array.isArray(parsed)) {
        throw new Error('必须是数组')
      }
      const hits = parsed
        .map((item) => item as Record<string, unknown>)
        .map((item) => ({
          title: String(item.title ?? ''),
          url: String(item.url ?? ''),
          snippet: String(item.snippet ?? ''),
        }))
        .filter((item) => item.title && item.url)
      updateSim({ mockSearchHits: hits })
      setHitsError(null)
      simLog(`已更新模拟检索结果（${hits.length} 条）`, 'info')
    } catch {
      setHitsError('JSON 解析失败：需要 [{title,url,snippet}] 数组')
    }
  }

  const deleteRecordById = async (id: string) => {
    await deleteRecord(id)
    await refreshRecords()
  }

  const cleanupNow = () =>
    runAction('清理过期', async () => {
      const cleaned = await cleanupExpired(config.behavior.retentionDays, notifyNowDate())
      simLog(`清理完成：删除 ${cleaned} 条过期记录`, 'info')
    })

  const resetAll = () => {
    resetSim()
    setReplyDraft(simState().mockReply)
    setHitsDraft(JSON.stringify(simState().mockSearchHits, null, 2))
    simLog('模拟状态已重置（配置与记录保留）', 'warn')
  }

  const nowText = fmt(simNow())
  const modelInfo = describeNotifyModel()

  if (!ready) {
    return (
      <div className={styles.loading}>
        <div className={styles.loadingCard}>正在准备通知实验室…</div>
      </div>
    )
  }

  return (
    <div className={styles.app}>
      <header className={styles.topbar}>
        <div className={styles.brand}>
          <span className={styles.logo}>◉</span>
          <div>
            <div className={styles.brandTitle}>E.C.H.O. 通知实验室</div>
            <div className={styles.brandSub}>模拟原生运行时 · 无需真机与 Key · 时间旅行</div>
          </div>
        </div>
        <div className={styles.topStatus}>
          <span className={styles.pill}>⏱ {nowText}</span>
          <span className={styles.pill}>
            {sim.platform === 'zhuoyi' ? '华为卓易通' : '普通 Android'}
          </span>
          <span className={styles.pill}>{sim.appState === 'foreground' ? '前台' : '后台'}</span>
          <span className={styles.pill}>
            {sim.permission === 'granted'
              ? '通知已授权'
              : sim.permission === 'denied'
                ? '通知被拒'
                : '通知未询问'}
          </span>
          <span className={styles.pill}>待触发 {sim.pending.length}</span>
          <span className={styles.pill}>已投递 {sim.posted.length}</span>
          <a className={styles.link} href="/" target="_blank" rel="noreferrer">
            打开真实应用
          </a>
        </div>
      </header>

      <div className={styles.body}>
        <aside className={styles.panel}>
          <section className={styles.section}>
            <div className={styles.sectionTitle}>场景（作弊级）</div>
            <div className={styles.buttonGrid}>
              <button
                type="button"
                className={styles.action}
                disabled={!!busy}
                onClick={() => void runMorningNow()}
              >
                立即生成早安快讯
              </button>
              <button
                type="button"
                className={styles.action}
                disabled={!!busy}
                onClick={() => void runGoodnightNow()}
              >
                立即生成晚安
              </button>
              <button
                type="button"
                className={styles.action}
                disabled={!!busy}
                onClick={() => void runCustomNow()}
              >
                立即生成自定义通知
              </button>
              <button
                type="button"
                className={styles.action}
                disabled={!!busy}
                onClick={() => void pregenNext()}
              >
                预生成 10 秒后（不推送）
              </button>
              <button
                type="button"
                className={styles.action}
                disabled={!!busy}
                onClick={() => void pregenTomorrow()}
              >
                预生成明早 07:30
              </button>
              <button
                type="button"
                className={styles.action}
                disabled={!!busy}
                onClick={() => void tick()}
              >
                触发一次 tick / 对账
              </button>
              <button type="button" className={styles.action} onClick={tapLatest}>
                模拟点最新通知
              </button>
              <button type="button" className={styles.action} onClick={coldStartTap}>
                模拟冷启动点通知
              </button>
            </div>
            {busy ? <div className={styles.busy}>正在执行：{busy}…</div> : null}
          </section>

          <section className={styles.section}>
            <div className={styles.sectionTitle}>卓易通冻结演示</div>
            <div className={styles.buttonGrid}>
              <button
                type="button"
                className={styles.action}
                disabled={!!busy}
                onClick={() => void demoFreeze()}
              >
                冻结后丢失（旧 bug）
              </button>
              <button
                type="button"
                className={styles.action}
                disabled={!!busy}
                onClick={() => void demoGuard()}
              >
                守护开启后照常投递
              </button>
              <button
                type="button"
                className={styles.action}
                disabled={!!busy}
                onClick={() => void raiseForeground()}
              >
                回前台补发
              </button>
            </div>
            <div className={styles.muted}>
              演示逻辑：预生成一条 10 秒后的通知 → 退到后台 → 时间前进；卓易通且未开守护时投不出去，
              回前台由 reconcile 补发。开启常驻守护则系统闹钟照常弹。
            </div>
          </section>

          <section className={styles.section}>
            <div className={styles.sectionTitle}>时间旅行</div>
            <div className={styles.buttonRow}>
              <button type="button" className={styles.chipBtn} onClick={() => advanceSim(3600_000)}>
                +1h
              </button>
              <button
                type="button"
                className={styles.chipBtn}
                onClick={() => advanceSim(6 * 3600_000)}
              >
                +6h
              </button>
              <button
                type="button"
                className={styles.chipBtn}
                onClick={() => advanceSim(24 * 3600_000)}
              >
                +1d
              </button>
              <button type="button" className={styles.chipBtn} onClick={() => jumpToTime('07:30')}>
                跳到 07:30
              </button>
              <button type="button" className={styles.chipBtn} onClick={() => jumpToTime('22:30')}>
                跳到 22:30
              </button>
              <button
                type="button"
                className={styles.chipBtn}
                onClick={() => setSimTime(Date.now())}
              >
                回到现在
              </button>
            </div>
            <div className={styles.muted}>
              模拟时钟：{nowText}（偏移 {(sim.timeOffsetMs / 3600_000).toFixed(2)} 小时）
            </div>
          </section>

          <section className={styles.section}>
            <div className={styles.sectionTitle}>环境</div>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>平台</span>
              <div className={styles.segmented}>
                <button
                  type="button"
                  className={sim.platform === 'android' ? styles.segOn : styles.seg}
                  onClick={() => updateSim({ platform: 'android' })}
                >
                  普通 Android
                </button>
                <button
                  type="button"
                  className={sim.platform === 'zhuoyi' ? styles.segOn : styles.seg}
                  onClick={() => updateSim({ platform: 'zhuoyi' })}
                >
                  华为卓易通
                </button>
              </div>
            </div>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>App 状态</span>
              <div className={styles.segmented}>
                <button
                  type="button"
                  className={sim.appState === 'foreground' ? styles.segOn : styles.seg}
                  onClick={simReturnForeground}
                >
                  前台
                </button>
                <button
                  type="button"
                  className={sim.appState === 'background' ? styles.segOn : styles.seg}
                  onClick={simGoBackground}
                >
                  后台
                </button>
              </div>
            </div>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>通知权限</span>
              <select
                className={styles.select}
                value={sim.permission}
                onChange={(event) =>
                  updateSim({ permission: event.target.value as 'granted' | 'denied' | 'prompt' })
                }
              >
                <option value="granted">granted</option>
                <option value="denied">denied</option>
                <option value="prompt">prompt</option>
              </select>
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>精确闹钟</span>
              <select
                className={styles.select}
                value={sim.exactAlarm}
                onChange={(event) =>
                  updateSim({ exactAlarm: event.target.value as 'granted' | 'denied' | 'prompt' })
                }
              >
                <option value="granted">granted</option>
                <option value="denied">denied</option>
                <option value="prompt">prompt</option>
              </select>
            </label>
            <label className={styles.checkRow}>
              <input
                type="checkbox"
                checked={sim.freezeInBackground}
                onChange={(event) => updateSim({ freezeInBackground: event.target.checked })}
              />
              <span>卓易通退后台冻结（关掉用于对照实验）</span>
            </label>
            <label className={styles.checkRow}>
              <input
                type="checkbox"
                checked={sim.guardRunning}
                onChange={(event) => {
                  updateSim({ guardRunning: event.target.checked })
                  simLog(
                    event.target.checked ? '模拟：常驻守护已开启' : '模拟：常驻守护已关闭',
                    'info'
                  )
                }}
              />
              <span>常驻通知守护</span>
            </label>
            <label className={styles.checkRow}>
              <input
                type="checkbox"
                checked={sim.batteryUnrestricted}
                onChange={(event) => updateSim({ batteryUnrestricted: event.target.checked })}
              />
              <span>电池优化白名单</span>
            </label>
          </section>

          <section className={styles.section}>
            <div className={styles.sectionTitle}>模型 / 检索打桩</div>
            <label className={styles.checkRow}>
              <input
                type="checkbox"
                checked={sim.mockModel}
                onChange={(event) => updateSim({ mockModel: event.target.checked })}
              />
              <span>使用假模型回复（关闭后走真实 API，失败会落 error 档）</span>
            </label>
            <textarea
              className={styles.textarea}
              rows={4}
              value={replyDraft}
              onChange={(event) => setReplyDraft(event.target.value)}
              onBlur={applyReply}
              aria-label="模拟模型回复"
            />
            <label className={styles.checkRow}>
              <input
                type="checkbox"
                checked={sim.mockSearch}
                onChange={(event) => updateSim({ mockSearch: event.target.checked })}
              />
              <span>使用假检索结果</span>
            </label>
            <textarea
              className={styles.textarea}
              rows={5}
              value={hitsDraft}
              onChange={(event) => setHitsDraft(event.target.value)}
              aria-label="模拟检索结果 JSON"
            />
            {hitsError ? <div className={styles.error}>{hitsError}</div> : null}
            <button type="button" className={styles.chipBtn} onClick={applyHits}>
              应用检索结果
            </button>
            <div className={styles.muted}>
              当前通知模型：{modelInfo.providerName} / {modelInfo.model}
            </div>
          </section>

          <section className={styles.section}>
            <div className={styles.sectionTitle}>技能开关</div>
            {NOTIFY_SKILL_IDS.map((skillId) => (
              <div key={skillId} className={styles.skillRow}>
                <label className={styles.checkRow}>
                  <input
                    type="checkbox"
                    checked={config.skills[skillId].enabled}
                    onChange={(event) => setSkillConfig(skillId, { enabled: event.target.checked })}
                  />
                  <span>{nameOfSkill(skillId)}</span>
                </label>
                <input
                  type="time"
                  className={styles.time}
                  value={config.skills[skillId].time}
                  onChange={(event) => setSkillConfig(skillId, { time: event.target.value })}
                />
                <button
                  type="button"
                  className={styles.miniBtn}
                  onClick={() => void runSkillNow(skillId)}
                >
                  试跑
                </button>
              </div>
            ))}
            {config.custom.map((skill) => (
              <div key={skill.id} className={styles.skillRow}>
                <label className={styles.checkRow}>
                  <input
                    type="checkbox"
                    checked={skill.enabled}
                    onChange={(event) =>
                      upsertCustomSkill({ ...skill, enabled: event.target.checked })
                    }
                  />
                  <span>{skill.title.trim() || '自定义通知'}</span>
                </label>
                <button
                  type="button"
                  className={styles.miniBtn}
                  onClick={() => void runSkillNow(skill.id)}
                >
                  试跑
                </button>
              </div>
            ))}
          </section>
        </aside>

        <main className={styles.stage}>
          <div className={styles.phone}>
            <div className={styles.statusBar}>
              <span>{fmtShort(simNow())}</span>
              <span className={styles.statusIcons}>
                {sim.platform === 'zhuoyi' ? '卓易通' : 'Android'} ·{' '}
                {sim.guardRunning ? '守护' : '无守护'} · ▮▮▮
              </span>
            </div>
            <div className={styles.screen}>
              <div className={styles.screenInner}>
                <NotifyCenterPage />
                <NotifyPage />
              </div>
            </div>
            <div className={styles.homeBar} />
          </div>
          {persona ? (
            <div className={styles.stageHint}>
              当前人设：{persona.name} · 通知界面是真实组件（不是截图）
            </div>
          ) : null}

          <div className={styles.shade}>
            <div className={styles.shadeHead}>
              <span>模拟通知栏（点一条 = 点系统通知）</span>
              <button type="button" className={styles.miniBtn} onClick={clearSimPosted}>
                清空
              </button>
            </div>
            {sim.posted.length === 0 ? (
              <div className={styles.empty}>还没有投递的通知</div>
            ) : (
              <div className={styles.shadeList}>
                {sim.posted.slice(0, 6).map((plan) => (
                  <button
                    key={plan.id}
                    type="button"
                    className={styles.shadeItem}
                    onClick={() => tapSimPlan(plan.id)}
                  >
                    <span className={styles.shadeTitle}>{plan.title}</span>
                    <span className={styles.shadeBody}>{plan.body}</span>
                    <span className={styles.shadeTime}>{fmt(plan.postedAt ?? plan.at)}</span>
                  </button>
                ))}
              </div>
            )}
            <div className={styles.shadeHead}>
              <span>原生排程（待触发）</span>
              <button type="button" className={styles.miniBtn} onClick={clearSimPending}>
                清空
              </button>
            </div>
            {sim.pending.length === 0 ? (
              <div className={styles.empty}>没有待触发计划</div>
            ) : (
              <div className={styles.planList}>
                {sim.pending.map((plan) => (
                  <div key={plan.id} className={styles.planItem}>
                    <span>{plan.title}</span>
                    <span className={styles.planTime}>
                      {fmt(plan.at)} {plan.missedAt ? '· 已错过' : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className={styles.dataPane}>
            <div className={styles.shadeHead}>
              <span>通知记录（IndexedDB）</span>
              <div className={styles.buttonRow}>
                <button type="button" className={styles.miniBtn} onClick={() => void cleanupNow()}>
                  清理过期
                </button>
                <button type="button" className={styles.miniBtn} onClick={resetAll}>
                  重置模拟
                </button>
              </div>
            </div>
            {records.length === 0 ? (
              <div className={styles.empty}>还没有记录，点上面的场景按钮生成一条</div>
            ) : (
              <div className={styles.recordList}>
                {records.slice(0, 12).map((record) => (
                  <div key={record.id} className={styles.recordRow}>
                    <button
                      type="button"
                      className={styles.recordMain}
                      onClick={() => openRecord(record.id)}
                    >
                      <span className={styles.recordTitle}>{nameOfSkill(record.skillId)}</span>
                      <span className={styles.recordMeta}>
                        {record.dateKey} · {record.status}
                        {record.preGenerated ? ' · 预生成' : ''}
                        {record.deliveredAt ? ' · 已投递 ' + fmtShort(record.deliveredAt) : ''}
                      </span>
                    </button>
                    <button
                      type="button"
                      className={styles.miniBtn}
                      onClick={() => void deleteRecordById(record.id)}
                    >
                      删除
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className={styles.logPane}>
            <div className={styles.shadeHead}>
              <span>事件日志</span>
              <span className={styles.muted}>最近 40 条</span>
            </div>
            <div className={styles.logList}>
              {[...sim.log]
                .reverse()
                .slice(0, 40)
                .map((entry) => (
                  <div key={entry.id} className={styles.logLine} data-level={entry.level}>
                    <span className={styles.logTime}>{fmtShort(entry.at)}</span>
                    <span>{entry.text}</span>
                  </div>
                ))}
            </div>
          </div>
        </main>
      </div>
    </div>
  )
}
