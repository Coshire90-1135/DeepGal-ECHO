import clsx from 'clsx'
import { useMemo, useRef, useState } from 'react'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { useTranslate } from '../../i18n/index.js'
import {
  setMemInjectEvery,
  setMemoryBudget,
  setMemoryEnabled,
  useSettings,
} from '../../services/settings.js'
import {
  addManualMemory,
  clearMemoryAll,
  deleteMemoryItem,
  exportMemoryJson,
  importMemoryState,
  MEMORY_ITEMS_MAX,
  setMemoryArchived,
  setMemoryPinned,
  updateManualMemory,
  useMemory,
} from '../../services/gal/memoryStore.js'
import { MEMORY_TYPES, memoryScore, type MemoryItem } from '../../services/gal/memory.js'
import styles from './Settings.module.css'
import mem from './MemorySection.module.css'
import { AdvancedGroup } from './AdvancedGroup.js'

/** 时间列：MM-DD HH:mm（条目 meta 用） */
const timeOf = (at: number): string => {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 类型筛选下拉选项（老插件锁定三种类型） */
const TYPE_OPTIONS = MEMORY_TYPES as unknown as string[]

/**
 * 设置 → 记忆：权重记忆系统的管理界面（老插件 popup 记忆卡 + DeepGal-E.C.H.O. 美术）。
 * 统计行（总数/各类型/归档）、注入设置卡（开关/预算/增量阈值）、
 * 筛选（类型/含归档）、条目列表（类型/来源/权重/置顶/归档/访问）、
 * 新增与行内编辑、删除（Modal 确认）、导出/导入 JSON。
 * 机制语义与老插件 preview.5 全量一致，见 src/services/gal/memory.ts。
 */
export const MemorySection = () => {
  const t = useTranslate()
  const memoryEnabled = useSettings((state) => state.memoryEnabled)
  const memoryBudget = useSettings((state) => state.memoryBudget)
  const memInjectEvery = useSettings((state) => state.memInjectEvery)
  const items = useMemory((state) => state.memory.items)

  const [typeFilter, setTypeFilter] = useState<string>('')
  const [showArchived, setShowArchived] = useState(false)
  /** 行内编辑的条目 id；null = 无；'new' = 新增表单 */
  const [editingId, setEditingId] = useState<number | 'new' | null>(null)
  const [formType, setFormType] = useState<string>('事件')
  const [formName, setFormName] = useState('')
  const [formContent, setFormContent] = useState('')
  /** 删除确认对象：all=true 为清空全部；否则为单条删除 */
  const [deleting, setDeleting] = useState<{ item: MemoryItem; all: boolean } | null>(null)
  const importInputRef = useRef<HTMLInputElement>(null)

  const stats = useMemo(() => {
    const counts = { '设定': 0, '偏好': 0, '事件': 0 } as Record<string, number>
    let archived = 0
    for (const item of items) {
      if (item.archived) {
        archived++
        continue
      }
      if (counts[item.type] !== undefined) {
        counts[item.type] += 1
      }
    }
    return { total: items.length, archived, counts }
  }, [items])

  const visibleItems = useMemo(() => {
    const now = Date.now()
    return items
      .filter((item) => (showArchived || !item.archived) && (!typeFilter || item.type === typeFilter))
      .map((item) => ({ item, score: Math.round(memoryScore(item, now)) }))
  }, [items, typeFilter, showArchived])

  const openEdit = (item: MemoryItem) => {
    setEditingId(item.id)
    setFormType(item.type)
    setFormName(item.name)
    setFormContent(item.content)
  }

  const openNew = () => {
    setEditingId('new')
    setFormType('事件')
    setFormName('')
    setFormContent('')
  }

  const closeForm = () => {
    setEditingId(null)
    setFormName('')
    setFormContent('')
  }

  const submitForm = () => {
    if (!formName.trim() || !formContent.trim()) {
      return
    }
    if (editingId === 'new') {
      addManualMemory({ type: formType, name: formName, content: formContent })
      showToast({ key: 'memoryAdded' })
    } else if (typeof editingId === 'number') {
      updateManualMemory(editingId, { type: formType, name: formName, content: formContent })
      showToast({ key: 'memoryUpdated' })
    }
    closeForm()
  }

  const handleImportFile = (file: File) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (importMemoryState(String(reader.result ?? ''))) {
        showToast({ key: 'memoryImported' })
      } else {
        showToast({ key: 'memoryImportFailed', type: 'error' })
      }
    }
    reader.readAsText(file)
  }

  return (
    <div className={mem.section}>
      {/* 说明 + 统计 */}
      <div className={mem.hint}>{t('memoryHint')}</div>
      <div className={mem.stats}>
        <span>
          {t('memoryStatsTotal')}
          <span className={mem.statsVal}>{stats.total}/{MEMORY_ITEMS_MAX}</span>
        </span>
        {TYPE_OPTIONS.map((type) => (
          <span key={type}>
            {type}
            <span className={mem.statsVal}>{stats.counts[type] ?? 0}</span>
          </span>
        ))}
        <span>
          {t('memoryStatsArchived')}
          <span className={mem.statsVal}>{stats.archived}</span>
        </span>
      </div>

      {/* v1.0.2：注入设置拆常用/高级——总开关常驻，预算/增量阈值等参数进高级折叠 */}
      <div className={mem.card}>
        <div className={mem.cardTitle}>{t('memoryInjectionTitle')}</div>
        <label className={mem.checkRow}>
          <input
            type="checkbox"
            className={mem.check}
            checked={memoryEnabled}
            onChange={(event) => setMemoryEnabled(event.target.checked)}
          />
          <span>{t('memoryEnabledLabel')}</span>
        </label>
      </div>
      <AdvancedGroup>
        <label className={mem.sliderRow}>
          <span className={mem.sliderLabel}>{t('memoryBudgetLabel')}</span>
          <input
            className={mem.slider}
            type="range"
            min={500}
            max={10000}
            step={100}
            value={memoryBudget}
            onChange={(event) => setMemoryBudget(Number(event.target.value))}
          />
          <span className={mem.sliderVal}>
            {memoryBudget} {t('memoryBudgetUnit')}
          </span>
        </label>
        <label className={mem.sliderRow}>
          <span className={mem.sliderLabel}>{t('memInjectEveryLabel')}</span>
          <input
            className={mem.slider}
            type="range"
            min={0}
            max={50000}
            step={500}
            value={memInjectEvery}
            onChange={(event) => setMemInjectEvery(Number(event.target.value))}
          />
          <span className={mem.sliderVal}>
            {memInjectEvery === 0
              ? t('memInjectEveryOff')
              : `${memInjectEvery} ${t('memoryBudgetUnit')}`}
          </span>
        </label>
        <div className={styles.description}>{t('memInjectEveryHint')}</div>
      </AdvancedGroup>

      {/* 筛选 + 导出/导入/新增/清空 */}
      <div className={mem.toolbar}>
        <div className={mem.toolbarFilters}>
          <Select
            className={mem.filterSelect}
            variant="field"
            size="s"
            ariaLabel={t('memoryFilterType')}
            value={typeFilter}
            options={[
              { value: '', label: t('memoryFilterAll') },
              ...TYPE_OPTIONS.map((type) => ({ value: type, label: type })),
            ]}
            onChange={setTypeFilter}
          />
          <label className={mem.checkRow}>
            <input
              type="checkbox"
              className={mem.check}
              checked={showArchived}
              onChange={(event) => setShowArchived(event.target.checked)}
            />
            <span>{t('memoryShowArchived')}</span>
          </label>
        </div>
        <div className={mem.toolbarActions}>
          <Button size="s" onClick={openNew}>
            {t('memoryAdd')}
          </Button>
          <Button size="s" variant="outlined" onClick={exportMemoryJson} disabled={items.length === 0}>
            {t('memoryExport')}
          </Button>
          <Button
            size="s"
            variant="outlined"
            onClick={() => importInputRef.current?.click()}
          >
            {t('memoryImport')}
          </Button>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                handleImportFile(file)
              }
            }}
          />
          <Button
            size="s"
            variant="dangerOutlined"
            disabled={items.length === 0}
            onClick={() => setDeleting({ item: EMPTY_CONFIRM_ITEM, all: true })}
          >
            {t('memoryClearAll')}
          </Button>
        </div>
      </div>

      {/* 新增/编辑表单 */}
      {editingId !== null ? (
        <div className={mem.card}>
          <div className={mem.cardTitle}>
            {editingId === 'new' ? t('memoryAddTitle') : t('memoryEditTitle')}
          </div>
          <div className={mem.formGrid}>
            <div className={mem.formRow}>
              <span className={mem.formLabel}>{t('memoryTypeLabel')}</span>
              <Select
                className={mem.formSelect}
                variant="field"
                size="s"
                ariaLabel={t('memoryTypeLabel')}
                value={formType}
                options={TYPE_OPTIONS.map((type) => ({ value: type, label: type }))}
                onChange={setFormType}
              />
              <span className={mem.formLabel}>{t('memoryNameLabel')}</span>
              <input
                className={clsx(mem.formInput, mem.formInputName)}
                value={formName}
                maxLength={30}
                placeholder={t('memoryNamePlaceholder')}
                onChange={(event) => setFormName(event.target.value)}
              />
            </div>
            <textarea
              className={mem.formArea}
              value={formContent}
              maxLength={200}
              placeholder={t('memoryContentPlaceholder')}
              onChange={(event) => setFormContent(event.target.value)}
            />
            <div className={mem.formActions}>
              <Button size="s" variant="outlined" onClick={closeForm}>
                {t('memoryCancel')}
              </Button>
              <Button
                size="s"
                disabled={!formName.trim() || !formContent.trim()}
                onClick={submitForm}
              >
                {editingId === 'new' ? t('memorySave') : t('memoryUpdate')}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* 条目列表 */}
      {visibleItems.length === 0 ? (
        <div className={mem.empty}>{t('memoryEmpty')}</div>
      ) : (
        <div className={mem.list}>
          {visibleItems.map(({ item, score }) => (
            <div key={item.id} className={clsx(mem.row, item.archived && mem.rowArchived)}>
              <div className={mem.line1}>
                <span className={mem.badge}>{item.type}</span>
                <span className={clsx(mem.badge, item.src === 'manual' ? null : mem.badgeModel)}>
                  {t(item.src === 'manual' ? 'memorySrcManual' : 'memorySrcModel')}
                </span>
                <span className={mem.name}>{item.name || t('memoryNoName')}</span>
                {item.pinned ? <span className={clsx(mem.badge, mem.badgePinned)}>{t('memoryPinned')}</span> : null}
                {item.archived ? <span className={clsx(mem.badge, mem.badgeArchived)}>{t('memoryArchived')}</span> : null}
                <span className={mem.score}>{t('memoryScoreLabel', { score })}</span>
              </div>
              {item.content ? <div className={mem.content}>{item.content}</div> : null}
              <div className={mem.meta}>
                {item.char ? t('memoryChar', { name: item.char }) : t('memoryCharGlobal')}
                {' · '}
                {t('memoryUpdatedAt', { time: timeOf(item.updatedAt || item.createdAt) })}
                {' · '}
                {t('memoryAccessCount', { count: Math.max(0, Math.round(item.accessCount || 0)) })}
                {' · '}
                {t('memoryCreatedAt', { time: timeOf(item.createdAt) })}
              </div>
              <div className={mem.ops}>
                <Button size="s" variant="outlined" onClick={() => openEdit(item)}>
                  {t('memoryRowEdit')}
                </Button>
                <Button size="s" variant="outlined" onClick={() => setMemoryPinned(item.id, !item.pinned)}>
                  {item.pinned ? t('memoryRowUnpin') : t('memoryRowPin')}
                </Button>
                <Button
                  size="s"
                  variant="outlined"
                  onClick={() => setMemoryArchived(item.id, !item.archived)}
                >
                  {item.archived ? t('memoryRowRestore') : t('memoryRowArchive')}
                </Button>
                <Button
                  size="s"
                  variant="dangerOutlined"
                  onClick={() => setDeleting({ item, all: false })}
                >
                  {t('memoryRowDelete')}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 删除/清空确认（Modal，走人设删除同款 Button 模式） */}
      {deleting ? (
        <Modal
          title={
            deleting.all
              ? t('memoryClearConfirmTitle')
              : t('memoryDeleteConfirmTitle', { name: deleting.item.name })
          }
          onClose={() => setDeleting(null)}
          footer={
            <div className={styles.deleteActions}>
              <Button variant="outlined" autoFocus onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  if (deleting.all) {
                    clearMemoryAll()
                    showToast({ key: 'memoryCleared' })
                  } else {
                    deleteMemoryItem(deleting.item.id)
                    showToast({ key: 'memoryDeleted' })
                  }
                  setDeleting(null)
                }}
              >
                {t('delete')}
              </Button>
            </div>
          }
        >
          {deleting.all
            ? t('memoryClearConfirmDescription')
            : t('memoryDeleteConfirmDescription', { name: deleting.item.name })}
        </Modal>
      ) : null}
    </div>
  )
}

/** 「清空全部」确认占位条目（不参与删除逻辑，只借类型） */
const EMPTY_CONFIRM_ITEM: MemoryItem = {
  id: 0,
  char: '',
  name: '',
  content: '',
  type: '事件',
  tags: [],
  src: 'manual',
  pinned: false,
  archived: false,
  createdAt: 0,
  updatedAt: 0,
  accessCount: 0,
  lastAccessedAt: 0,
}
