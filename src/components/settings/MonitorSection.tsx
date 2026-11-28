import { useState } from 'react'
import { useMonitor, setMonitorEnabled, clearMonitor, exportMonitorLog, type MonitorEntry } from '../../services/monitor.js'
import { useTranslate } from '../../i18n/index.js'
import { showToast } from '../base/toastState.js'
import { Button } from '../base/Button.js'
import { PromptSection } from './PromptSection.js'
import styles from './MonitorSection.module.css'

/** 时间列：HH:mm:ss */
const timeOf = (at: number): string => {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/**
 * 监控台：每一次对外 API 调用的流水（模型请求 / 语音 TTS·ASR / 文件上传 / 连通性测试）。
 * 美术沿用原版设计语言——与供应商列表同款的边框行卡 + 状态圆点 + 弱色元信息。
 * 每条记录默认收起为一行摘要（时间 · 类型 · 成败 · 耗时 · tokens），点击展开完整
 * 详情（端点 / 模型 / detail 附加说明，等宽字体可换行，超高一屏内滚动）。
 * v1.0.1：调用记录整段（说明/工具栏/列表）也能折叠——标题行常驻，默认收起。
 */
export const MonitorSection = () => {
  const t = useTranslate()
  const entries = useMonitor((state) => state.entries)
  const enabled = useMonitor((state) => state.enabled)
  // 展开态：Set 保存各条目的展开与否（互不影响，可同时展开多条）
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  // 整段折叠：默认收起（列表长了把设置页顶得老长），点标题展开
  const [collapsed, setCollapsed] = useState(true)

  const kindLabel = (kind: MonitorEntry['kind']): string => {
    switch (kind) {
      case 'chat':
        return t('monitorKindChat')
      case 'tts':
        return t('monitorKindTts')
      case 'asr':
        return t('monitorKindAsr')
      case 'image':
        return t('monitorKindImage')
      case 'upload':
        return t('monitorKindUpload')
      default:
        return t('monitorKindVerify')
    }
  }

  /** 点击摘要行：切换该条目的展开/收起 */
  const toggleEntry = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }

  return (
    <div className={styles.section}>
      {/* v1.0.1 整段折叠头：说明/工具栏/列表全在折叠范围内，提示词面板（下方）不受影响 */}
      <button
        type="button"
        className={styles.panelHead}
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((prev) => !prev)}
      >
        <span className={styles.panelTitle}>{t('monitorLogTitle')}</span>
        {entries.length > 0 ? <span className={styles.panelCount}>{entries.length}</span> : null}
        <span
          className={collapsed ? styles.panelChevron : `${styles.panelChevron} ${styles.panelChevronOpen}`}
          aria-hidden
        >
          ▸
        </span>
      </button>
      {collapsed ? null : (
        <>
          <div className={styles.hint}>{t('monitorHint')}</div>
          <div className={styles.toolbar}>
            <label className={styles.toggle}>
              <input
                type="checkbox"
                checked={enabled}
                onChange={(event) => setMonitorEnabled(event.target.checked)}
              />
              <span>{t('monitorEnabled')}</span>
            </label>
            <div className={styles.toolbarActions}>
              <Button size="s" variant="outlined" onClick={exportMonitorLog} disabled={entries.length === 0}>
                {t('monitorExport')}
              </Button>
              <Button
                size="s"
                variant="dangerOutlined"
                disabled={entries.length === 0}
                onClick={() => {
                  clearMonitor()
                  showToast({ key: 'monitorCleared' })
                }}
              >
                {t('monitorClear')}
              </Button>
            </div>
          </div>
          {entries.length === 0 ? (
        <div className={styles.empty}>{t('monitorEmpty')}</div>
      ) : (
        <div className={styles.list}>
          {entries.map((entry) => {
            const open = expanded.has(entry.id)
            return (
              <div key={entry.id} className={open ? `${styles.row} ${styles.rowOpen}` : styles.row}>
                <div
                  className={styles.summary}
                  role="button"
                  tabIndex={0}
                  aria-expanded={open}
                  aria-label={open ? t('monitorCollapse') : t('monitorExpand')}
                  onClick={() => toggleEntry(entry.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      toggleEntry(entry.id)
                    }
                  }}
                >
                  <span
                    className={entry.ok ? styles.dotOk : styles.dotFail}
                    aria-hidden
                    title={entry.ok ? t('monitorOk') : t('monitorFail')}
                  />
                  <div className={styles.rowMain}>
                    <span className={styles.time}>{timeOf(entry.at)}</span>
                    <span className={styles.kind}>{kindLabel(entry.kind)}</span>
                    <span className={styles.provider}>{entry.provider}</span>
                    {entry.model ? <span className={styles.model}>{entry.model}</span> : null}
                    <span className={entry.ok ? styles.statusOk : styles.statusFail}>
                      {entry.ok ? t('monitorOk') : t('monitorFail')}
                    </span>
                  </div>
                  <div className={styles.rowSide}>
                    <span className={styles.ms}>{(entry.ms / 1000).toFixed(1)}s</span>
                    {entry.tokensIn !== undefined || entry.tokensOut !== undefined ? (
                      <span className={styles.tokens}>
                        {entry.tokensIn ?? 0}/{entry.tokensOut ?? 0} tok
                      </span>
                    ) : null}
                  </div>
                  <span className={open ? `${styles.chevron} ${styles.chevronOpen}` : styles.chevron} aria-hidden>
                    ▸
                  </span>
                </div>
                {open ? (
                  <div className={styles.detail}>
                    {entry.endpoint ? <div className={styles.detailLine}>{entry.endpoint}</div> : null}
                    {entry.model ? <div className={styles.detailLine}>{entry.model}</div> : null}
                    {entry.detail ? <div className={styles.detailText}>{entry.detail}</div> : null}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
        </>
      )}
      {/* v0.1.13：提示词面板——所有系统提示词可见可改，附完整预览 */}
      <PromptSection />
    </div>
  )
}
