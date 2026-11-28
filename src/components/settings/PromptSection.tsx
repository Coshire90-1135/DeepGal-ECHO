import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { usePersonaStore } from '../../services/persona/service.js'
import { birthdayPromptFor, buildSystemPrompt } from '../../services/gal/protocol.js'
import { isBirthdayToday } from '../../utils/birthday.js'
import { memoryProtocolPrompt } from '../../services/gal/memory.js'
import { createCurrentTimeBlock } from '../../services/chat/latestReminder.js'
import { downloadFile } from '../../services/download.js'
import {
  clearPromptAudits,
  exportPromptAudits,
  listPromptAudits,
  PROMPT_AUDIT_EVENT,
  type PromptAuditEntry,
} from '../../services/promptAudit.js'
import {
  buildPromptCatalog,
  PROMPT_GROUP_LABEL_KEYS,
  type PromptCatalogEntry,
  type PromptGroup,
} from '../../services/promptCatalog.js'
import {
  exportPromptOverridesJson,
  importPromptOverridesJson,
  resolvePrompt,
  usePromptOverrides,
} from '../../services/promptOverrides.js'
import { Button } from '../base/Button.js'
import { showToast } from '../base/toastState.js'
import styles from './PromptSection.module.css'

const GROUP_ORDER: PromptGroup[] = ['identity', 'performance', 'context']

/** 从模板里抽出 {{占位符}} 名单（去重、保持出现顺序），用于卡片上的提示 */
const placeholdersOf = (text: string): string[] => {
  const out: string[] = []
  for (const match of text.matchAll(/\{\{\s*([\w-]+)\s*\}\}/g)) {
    const name = match[1]
    if (!out.includes(name)) {
      out.push(name)
    }
  }
  return out
}

/** 导出文件名用时间戳：可读、可排序，多次导出不会互相覆盖 */
const timestampName = (): string => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')

const formatAuditTime = (at: number): string => {
  const date = new Date(at)
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : '-'
}

/** 单条提示词卡：折叠标题 + 可编辑文本 + 占位符说明 + 保存/恢复默认 */
const PromptCard = ({ entry }: { entry: PromptCatalogEntry }) => {
  const t = useTranslate()
  const override = usePromptOverrides((state) => state.overrides[entry.key])
  const setOverride = usePromptOverrides((state) => state.setOverride)
  const resetOverride = usePromptOverrides((state) => state.resetOverride)
  const [draft, setDraft] = useState(override ?? entry.defaultText)

  // 保存/恢复/切换语言后同步回生效值；打字过程中 override 不变，不会被冲掉
  useEffect(() => {
    setDraft(override ?? entry.defaultText)
  }, [override, entry.defaultText])

  const effective = override ?? entry.defaultText
  const placeholders = placeholdersOf(entry.defaultText)

  return (
    <details className={styles.card}>
      <summary className={styles.cardHead}>
        <span className={styles.cardTitle}>{t(entry.titleKey)}</span>
        {override ? <span className={styles.badge}>{t('promptCustomized')}</span> : null}
      </summary>
      <div className={styles.cardBody}>
        {entry.hintKey ? <div className={styles.cardHint}>{t(entry.hintKey)}</div> : null}
        {placeholders.length ? (
          <div className={styles.placeholders}>
            <span>{t('promptPlaceholders')}</span>
            {placeholders.map((name) => (
              <code key={name}>{`{{${name}}}`}</code>
            ))}
          </div>
        ) : null}
        <textarea
          className={styles.textarea}
          value={draft}
          spellCheck={false}
          aria-label={t(entry.titleKey)}
          onChange={(event) => setDraft(event.target.value)}
        />
        <div className={styles.cardActions}>
          <Button
            size="s"
            variant="outlined"
            disabled={!override && draft === entry.defaultText}
            onClick={() => {
              setDraft(entry.defaultText)
              resetOverride(entry.key)
            }}
          >
            {t('promptReset')}
          </Button>
          <Button
            size="s"
            disabled={draft === effective}
            onClick={() => {
              setOverride(entry.key, draft)
              showToast({ key: 'promptSaved' })
            }}
          >
            {t('promptSave')}
          </Button>
        </div>
      </div>
    </details>
  )
}

/** 一条「标签要求」核对块：期望有 & 实际有 → ✓；期望有 & 实际无 → ✗；不要求则不渲染 */
const AuditTag = ({
  label,
  expected,
  present,
}: {
  label: string
  expected: boolean
  present: boolean
}) => {
  if (!expected) {
    return null
  }
  return (
    <span className={`${styles.auditTag} ${present ? styles.auditTagOk : styles.auditTagFail}`}>
      {label} {present ? '✓' : '✗'}
    </span>
  )
}

/**
 * 实际发送记录（v0.2.x「提示词真正落盘」的核对面）：
 * 每轮真正发给模型的 system prompt + messages 都在本机留档（store.ts 请求前
 * 调 recordPromptAudit 写入，最多保留最近若干条）。这里只读：
 * 列表给「标签要求是否真的发出去了」的结论，点开看原文，可导出 JSON / 清空。
 * 监听 PROMPT_AUDIT_EVENT：面板开着时聊一轮，列表自动刷新。
 */
const PromptAuditPanel = () => {
  const t = useTranslate()
  const [entries, setEntries] = useState<PromptAuditEntry[]>([])
  const [expandedId, setExpandedId] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const refresh = () => {
      void listPromptAudits().then((list) => {
        if (alive) {
          setEntries(list)
        }
      })
    }
    refresh()
    window.addEventListener(PROMPT_AUDIT_EVENT, refresh)
    return () => {
      alive = false
      window.removeEventListener(PROMPT_AUDIT_EVENT, refresh)
    }
  }, [])

  const clearAll = () => {
    void clearPromptAudits().then(() => {
      setEntries([])
      setExpandedId(null)
      showToast({ key: 'promptAuditCleared' })
    })
  }

  return (
    <div className={styles.audit}>
      {/* v1.0.2：说明块独立成 .headText（flex-basis 兜底），窄屏不再被按钮组挤成竖排 */}
      <div className={styles.head}>
        <div className={styles.headText}>
          <div className={styles.auditTitle}>{t('promptAuditTitle')}</div>
          <div className={styles.hint}>{t('promptAuditHint')}</div>
        </div>
        <div className={styles.headActions}>
          <Button
            size="s"
            variant="outlined"
            disabled={!entries.length}
            onClick={() => void exportPromptAudits()}
          >
            {t('promptAuditExport')}
          </Button>
          <Button size="s" variant="dangerOutlined" disabled={!entries.length} onClick={clearAll}>
            {t('promptAuditClear')}
          </Button>
        </div>
      </div>
      {entries.length === 0 ? (
        <div className={styles.auditEmpty}>{t('promptAuditEmpty')}</div>
      ) : (
        <div className={styles.auditList}>
          {entries.map((entry) => {
            // v0.2.3：记忆要求也纳入「标签要求是否真的发出」核对；老记录没有 memory 字段
            // （undefined）按「不要求」处理，兼容历史审计条目
            const required =
              entry.tagsExpected.emotion || entry.tagsExpected.affection || entry.tagsExpected.memory
            const missing =
              (entry.tagsExpected.emotion && !entry.tagsPresent.emotion) ||
              (entry.tagsExpected.affection && !entry.tagsPresent.affection) ||
              (entry.tagsExpected.memory && !entry.tagsPresent.memory)
            const expanded = expandedId === entry.id
            return (
              <div key={entry.id} className={styles.auditItem}>
                <div className={styles.auditHead}>
                  <span className={styles.auditTime}>{formatAuditTime(entry.at)}</span>
                  <span className={styles.auditMeta}>
                    {entry.provider || '-'} · {entry.model || '-'}
                  </span>
                  {/* v1.1.0：通知链路的审计条目标「通知」（主聊天不标，保持一行干净） */}
                  {entry.source === 'notify' ? (
                    <span className={styles.auditTag}>{t('auditSourceNotify')}</span>
                  ) : null}
                  {required ? (
                    <span
                      className={`${styles.auditTag} ${missing ? styles.auditTagFail : styles.auditTagOk}`}
                    >
                      {missing ? t('promptAuditTagsMissing') : t('promptAuditTagsOk')}
                    </span>
                  ) : null}
                  {entry.tagsExpected.memoRequested ? (
                    // [memo] 强制轮：模型必须写 memory:save，面板单独标出来方便对照
                    <span className={styles.auditTag}>{t('promptAuditMemoForced')}</span>
                  ) : null}
                  <Button
                    size="s"
                    variant="outlined"
                    onClick={() => setExpandedId(expanded ? null : entry.id)}
                  >
                    {expanded ? t('monitorCollapse') : t('promptAuditOpen')}
                  </Button>
                </div>
                {expanded ? (
                  <div className={styles.auditBody}>
                    <div className={styles.auditTags}>
                      <AuditTag
                        label={t('promptAuditTagEmotion')}
                        expected={entry.tagsExpected.emotion}
                        present={entry.tagsPresent.emotion}
                      />
                      <AuditTag
                        label={t('promptAuditTagAffection')}
                        expected={entry.tagsExpected.affection}
                        present={entry.tagsPresent.affection}
                      />
                      <AuditTag
                        label={t('promptAuditTagMemory')}
                        expected={!!entry.tagsExpected.memory}
                        present={!!entry.tagsPresent.memory}
                      />
                    </div>
                    <div className={styles.auditSectionTitle}>{t('promptAuditSystem')}</div>
                    <pre className={styles.pre}>{entry.system}</pre>
                    <div className={styles.auditSectionTitle}>{t('promptAuditMessages')}</div>
                    <div className={styles.auditMessages}>
                      {entry.messages.map((message, index) => (
                        <div key={`${entry.id}-${index}`} className={styles.auditMessage}>
                          <span className={styles.auditRole}>{message.role}</span>
                          <pre className={styles.auditMessageText}>{message.content}</pre>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/**
 * 监控台 → 提示词（v0.1.13；v0.2.x 落盘核对 + 导入导出）：
 * 把每一轮真正拼给模型的 system prompt 全量摊开——可查看、可逐块修改、可一键恢复。
 * 完整预览按当前人设/称呼/时间实时生成；记忆清单按会话注入、检索块只在本轮开搜索时
 * 追加，所以预览里不含这两块（各自的提示词卡片仍在下方可改）。
 * 顶部「实际发送记录」是真正发出去的快照（用户可核对标签要求是否真的落到了请求里）。
 */
export const PromptSection = () => {
  const t = useTranslate()
  const settings = useSettings((state) => state)
  const personas = usePersonaStore((state) => state.personas)
  const activeId = usePersonaStore((state) => state.activeId)
  const overrides = usePromptOverrides((state) => state.overrides)
  const resetAll = usePromptOverrides((state) => state.resetAll)
  const importRef = useRef<HTMLInputElement>(null)

  // 目录与预览都很便宜，直接同步重建：translate()/resolvePrompt() 都读调用时的当前值，
  // 语言切换、保存覆盖后本组件随订阅重渲染即成最新，不需要 useMemo（也避开误报依赖）。
  const catalog = buildPromptCatalog()
  const persona = personas.find((item) => item.id === activeId)
  const clock = settings.sendCurrentDate ? createCurrentTimeBlock(settings) : undefined
  const preview = persona
    ? buildSystemPrompt(
        persona,
        persona.affectionInitial,
        undefined,
        // 预览必须和 store.ts 同一口径：走 resolvePrompt 才会显示用户改过的记忆协议覆盖，
        // 否则面板里改了协议、顶部预览却还是内置默认（核对时会被误导）
        settings.memoryEnabled
          ? resolvePrompt('memoryProtocol', memoryProtocolPrompt())
          : undefined,
        {
          userName: settings.userName,
          currentTime: clock,
          // v1.1.0：生日命中时预览也带生日块（与 store.ts 同口径：isBirthdayToday + birthdayPromptFor）
          birthday:
            persona.birthday && isBirthdayToday(persona.birthday, new Date())
              ? birthdayPromptFor(persona.name, settings.userName)
              : undefined,
        }
      )
    : buildSystemPrompt(undefined, 0, undefined, undefined, { currentTime: clock })

  /** 导出当前全部覆盖为 JSON；导入失败不动现有覆盖（校验在 promptOverrides 里） */
  const handleExportPrompts = () => {
    const blob = new Blob([exportPromptOverridesJson()], { type: 'application/json' })
    downloadFile(`echo-prompts-${timestampName()}.json`, blob)
  }

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // 清空 value：同一个文件改完再导入一次也要能触发 change
    event.target.value = ''
    if (!file) {
      return
    }
    let text: string
    try {
      text = await file.text()
    } catch {
      showToast({ key: 'promptOverridesImportFailed' })
      return
    }
    if (importPromptOverridesJson(text)) {
      showToast({ key: 'promptOverridesImported' })
    } else {
      showToast({ key: 'promptOverridesImportFailed' })
    }
  }

  return (
    <div className={styles.section}>
      {/* v1.0.2：说明块独立成 .headText（flex-basis 兜底），窄屏不再被按钮组挤成竖排 */}
      <div className={styles.head}>
        <div className={styles.headText}>
          <div className={styles.title}>{t('promptSectionTitle')}</div>
          <div className={styles.hint}>{t('promptSectionHint')}</div>
        </div>
        <div className={styles.headActions}>
          <Button size="s" variant="outlined" onClick={handleExportPrompts}>
            {t('promptOverridesExport')}
          </Button>
          <Button size="s" variant="outlined" onClick={() => importRef.current?.click()}>
            {t('promptOverridesImport')}
          </Button>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json"
            className={styles.fileInput}
            onChange={handleImportFile}
          />
          <Button
            size="s"
            variant="dangerOutlined"
            disabled={Object.keys(overrides).length === 0}
            onClick={() => {
              resetAll()
              showToast({ key: 'promptResetDone' })
            }}
          >
            {t('promptResetAll')}
          </Button>
        </div>
      </div>

      <PromptAuditPanel />

      <details className={styles.preview}>
        <summary className={styles.previewHead}>{t('promptPreviewTitle')}</summary>
        <div className={styles.cardHint}>{t('promptPreviewHint')}</div>
        <pre className={styles.pre}>{preview}</pre>
      </details>

      {GROUP_ORDER.map((group) => (
        <div key={group} className={styles.group}>
          <div className={styles.groupTitle}>{t(PROMPT_GROUP_LABEL_KEYS[group])}</div>
          <div className={styles.cards}>
            {catalog
              .filter((entry) => entry.group === group)
              .map((entry) => (
                <PromptCard key={entry.key} entry={entry} />
              ))}
          </div>
        </div>
      ))}
    </div>
  )
}
