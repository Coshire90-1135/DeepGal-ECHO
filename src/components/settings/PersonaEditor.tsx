import clsx from 'clsx'
import { useRef, useState, type ReactNode } from 'react'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconCloseFill14, IconTrashOutline16 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { useTranslate } from '../../i18n/index.js'
import { upsertPersona } from '../../services/persona/service.js'
import { createId } from '../../utils/id.js'
import {
  EMOTION_KEYS,
  EMOTION_NOTE_MAX,
  IMAGE_CAPS,
  sanitizeEmotionKey,
  type Persona,
} from '../../services/persona/types.js'
import styles from './PersonaSection.module.css'

/** 编辑器里的表单草稿：不含 id 之外的服务层字段（createdAt/updatedAt 由 upsertPersona 维护） */
type PersonaDraft = {
  id?: string
  name: string
  color: string
  prompt: string
  greeting: string
  sprite: string
  /** 立绘描述（生图测试版）：生图时自动拼进绘画提示词，保持人物一致 */
  appearance: string
  /** v1.1.0：角色生日（MM-DD）；草稿存原文，保存时由 normalizePersona 校验并清除非法值 */
  birthday: string
  emotions: Record<string, string>
  emotionNotes: Record<string, string>
  background: string
  backgrounds: { name: string; src: string }[]
  themeColor: string
  affectionEnabled: boolean
  affectionInitial: number
  voice: 'stella' | 'tide'
  presets: { id: string; label: string; text: string }[]
}

const fromPersona = (persona: Persona | null): PersonaDraft => ({
  id: persona?.id,
  name: persona?.name ?? '',
  color: persona?.color ?? '#9ab8ff',
  prompt: persona?.prompt ?? '',
  greeting: persona?.greeting ?? '',
  sprite: persona?.sprite ?? '',
  appearance: persona?.appearance ?? '',
  birthday: persona?.birthday ?? '',
  emotions: { ...(persona?.emotions ?? {}) },
  emotionNotes: { ...(persona?.emotionNotes ?? {}) },
  background: persona?.background ?? '',
  backgrounds: persona?.backgrounds.map((bg) => ({ ...bg })) ?? [],
  themeColor: persona?.themeColor ?? '#4c8dff',
  affectionEnabled: persona?.affectionEnabled ?? false,
  affectionInitial: persona?.affectionInitial ?? 0,
  voice: persona?.voice ?? 'stella',
  presets: persona?.presets.map((preset) => ({ ...preset })) ?? [],
})

/** 读图为 dataURL；超过上限（字符数）抛 too-large，由调用方提示 */
const readImage = (file: File, cap: number): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const data = String(reader.result)
      if (data.length > cap) {
        reject(new Error('too-large'))
      } else {
        resolve(data)
      }
    }
    reader.onerror = () => reject(reader.error ?? new Error('read-failed'))
    reader.readAsDataURL(file)
  })

/** 通用字段：短语标签 + 控件 */
const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className={styles.field}>
    <div className={styles.fieldLabel}>{label}</div>
    {children}
  </div>
)

/** 人设编辑器：Modal 表单，保存调 upsertPersona（新建不传 id） */
export const PersonaEditor = ({
  persona,
  onClose,
}: {
  persona: Persona | null
  onClose: () => void
}) => {
  const t = useTranslate()
  const [draft, setDraft] = useState<PersonaDraft>(() => fromPersona(persona))
  const [saving, setSaving] = useState(false)
  /** 新增自定义差分的表单：键名/说明/图一次填齐 */
  const [newCustom, setNewCustom] = useState({ key: '', note: '', src: '' })
  /** 每条差分的说明折叠状态 */
  const [openNotes, setOpenNotes] = useState<Record<string, boolean>>({})
  const fileRef = useRef<HTMLInputElement>(null)
  const pending = useRef<((file: File) => void) | null>(null)
  /** 差分库条目：固定键（有图的）在前，自定义键在后 */
  const emotionEntries: { key: string; custom: boolean }[] = [
    ...EMOTION_KEYS.filter((key) => draft.emotions[key]).map((key) => ({ key, custom: false })),
    ...Object.keys(draft.emotions)
      .filter((key) => !(EMOTION_KEYS as string[]).includes(key))
      .map((key) => ({ key, custom: true })),
  ]

  const set = (patch: Partial<PersonaDraft>) => setDraft((value) => ({ ...value, ...patch }))

  // 所有选图共用一个隐藏 input；点击前记住这张图要写到哪个字段
  const openPicker = (apply: (file: File) => void) => {
    pending.current = apply
    fileRef.current?.click()
  }
  const pickImage = (cap: number, apply: (src: string) => void) =>
    openPicker((file) => {
      void readImage(file, cap)
        .then(apply)
        .catch((error: unknown) => {
          if (error instanceof Error && error.message === 'too-large') {
            showToast({ key: 'personaImageTooLarge', type: 'error' })
          }
        })
    })

  /** 删掉一个差分键（图与说明一起清；固定键/自定义键通用） */
  const removeEmotionKey = (key: string) => {
    const emotions: Record<string, string> = {}
    for (const [name, value] of Object.entries(draft.emotions)) {
      if (name !== key) {
        emotions[name] = value
      }
    }
    const emotionNotes: Record<string, string> = {}
    for (const [name, value] of Object.entries(draft.emotionNotes)) {
      if (name !== key) {
        emotionNotes[name] = value
      }
    }
    set({ emotions, emotionNotes })
  }

  /** 新增自定义差分：键名必填，图/说明可选，一次落全；上限 32（引擎侧） */
  const addCustomKey = () => {
    const key = sanitizeEmotionKey(newCustom.key)
    if (!key) {
      return
    }
    if ((EMOTION_KEYS as string[]).includes(key) || key in draft.emotions) {
      showToast({ key: 'personaCustomDuplicate', type: 'error' })
      return
    }
    if (emotionEntries.filter((entry) => entry.custom).length >= 32) {
      showToast({ key: 'personaCustomTooMany', type: 'error' })
      return
    }
    const emotions = { ...draft.emotions, [key]: newCustom.src }
    const emotionNotes = { ...draft.emotionNotes }
    if (newCustom.note.trim()) {
      emotionNotes[key] = newCustom.note.trim()
    }
    set({ emotions, emotionNotes })
    setNewCustom({ key: '', note: '', src: '' })
  }

  const save = async () => {
    if (saving) {
      return
    }
    setSaving(true)
    try {
      // upsertPersona 是替换式语义（normalize 展开草稿、缺省字段归空）：必须整份 draft
      // 一起传（v1.1.0 起含 birthday），只传部分字段会把没传的字段清空。
      // 唯一化闸门可能改名（重名自动追加（1））：保存后同步编辑框的名字并提示，
      // 不弹窗打断——保存动作本身照常完成
      const persona = await upsertPersona(draft)
      if (persona.name !== draft.name.trim()) {
        set({ name: persona.name })
        showToast({ key: 'personaNameAutoRenamed', params: { name: persona.name } })
      } else {
        showToast({ key: 'personaSaved' })
      }
      onClose()
    } catch {
      showToast({ key: 'personaSaveFailed', type: 'error' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={persona ? t('personaEditorEditTitle') : t('personaEditorNewTitle')}
      closable
      className={styles.editor}
      mainClassName={styles.editorMain}
      onClose={onClose}
      footer={
        <>
          <Button variant="outlined" size="m" autoFocus onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button size="m" disabled={saving} onClick={() => void save()}>
            {t('confirm')}
          </Button>
        </>
      }
    >
      <Field label={t('personaName')}>
        <input
          className={styles.input}
          value={draft.name}
          onChange={(event) => set({ name: event.target.value })}
        />
      </Field>
      <Field label={t('personaColor')}>
        <div className={styles.inlineRow}>
          <input
            className={styles.colorInput}
            type="color"
            value={draft.color}
            onChange={(event) => set({ color: event.target.value })}
          />
          <input
            className={clsx(styles.input, styles.colorText)}
            value={draft.color}
            onChange={(event) => set({ color: event.target.value })}
          />
        </div>
      </Field>
      <Field label={t('personaPrompt')}>
        <textarea
          className={clsx(styles.textArea, styles.textAreaPrompt)}
          rows={6}
          value={draft.prompt}
          onChange={(event) => set({ prompt: event.target.value })}
        />
      </Field>
      <Field label={t('personaGreeting')}>
        <textarea
          className={clsx(styles.textArea, styles.textAreaGreeting)}
          rows={2}
          value={draft.greeting}
          onChange={(event) => set({ greeting: event.target.value })}
        />
      </Field>
      <Field label={t('personaSprite')}>
        <div className={styles.imageRow}>
          <button
            type="button"
            className={clsx(styles.thumb, styles.thumbLarge, !draft.sprite && styles.thumbEmpty)}
            onClick={() => pickImage(IMAGE_CAPS.sprite, (src) => set({ sprite: src }))}
          >
            {draft.sprite ? <img src={draft.sprite} alt="" decoding="async" /> : '+'}
          </button>
          {draft.sprite ? (
            <IconButton
              icon={<IconCloseFill14 />}
              tooltip={t('personaClear')}
              onClick={() => set({ sprite: '' })}
            />
          ) : null}
        </div>
      </Field>
      <Field label={t('personaAppearance')}>
        {/* 立绘描述（生图测试版）：贴 greeting 文本框样式；说明文案讲清用途 */}
        <textarea
          className={clsx(styles.textArea, styles.textAreaGreeting)}
          rows={3}
          placeholder={t('personaAppearanceHint')}
          value={draft.appearance}
          onChange={(event) => set({ appearance: event.target.value })}
        />
      </Field>
      <Field label={t('personaBirthday')}>
        {/* v1.1.0：角色生日（MM-DD）：草稿存原文便于输入，保存时 normalizePersona
            校验 BIRTHDAY_RE，非法/空一律清除为未设置；生日当天注入 system prompt */}
        <input
          className={styles.input}
          placeholder={t('personaBirthdayPlaceholder')}
          title={t('personaBirthdayHint')}
          value={draft.birthday}
          onChange={(event) => set({ birthday: event.target.value })}
        />
      </Field>
      <Field label={t('personaEmotions')}>
        <div className={styles.emotionGrid}>
          {EMOTION_KEYS.map((key) => {
            const src = draft.emotions[key]
            return (
              <div key={key} className={styles.emotionWrap}>
                <button
                  type="button"
                  className={clsx(styles.emotionCell, !src && styles.emotionCellEmpty)}
                  title={key}
                  // 读图回调异步完成，须基于最新 draft 合并（两张图同时在读时后者会覆盖前者）
                  onClick={() =>
                    pickImage(IMAGE_CAPS.emotion, (value) =>
                      setDraft((cur) => ({ ...cur, emotions: { ...cur.emotions, [key]: value } }))
                    )
                  }
                >
                  {src ? <img src={src} alt={key} decoding="async" /> : key}
                </button>
                {src ? (
                  <button
                    type="button"
                    className={styles.cellClear}
                    aria-label={t('personaClear')}
                    onClick={() => removeEmotionKey(key)}
                  >
                    <IconCloseFill14 />
                  </button>
                ) : null}
              </div>
            )
          })}
        </div>
      </Field>
      <Field label={t('personaEmotionNotes')}>
        {/* 差分库：图 + 键名 + 折叠说明 一体；固定键配了图的与自定义键合并展示，
            整节用 details 折叠，逐条说明也可折叠（v0.1.4 按用户要求重构） */}
        <details className={styles.emotionDetails}>
          <summary>{t('personaEmotionNotesSummary')}</summary>
          {/* 新增自定义差分：图 / 键名 / 说明三个位置都留好 */}
          <div className={styles.emotionEntry}>
            <button
              type="button"
              className={clsx(styles.thumb, styles.thumbSmall, !newCustom.src && styles.thumbEmpty)}
              title={t('personaCustomPickImage')}
              onClick={() =>
                pickImage(IMAGE_CAPS.emotion, (src) => setNewCustom((cur) => ({ ...cur, src })))
              }
            >
              {newCustom.src ? <img src={newCustom.src} alt="" decoding="async" /> : '+'}
            </button>
            <div className={styles.emotionEntryMain}>
              <input
                className={clsx(styles.input, styles.customKeyInput)}
                placeholder={t('personaCustomKeyPlaceholder')}
                value={newCustom.key}
                maxLength={12}
                onChange={(event) => setNewCustom((cur) => ({ ...cur, key: event.target.value }))}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    addCustomKey()
                  }
                }}
              />
              <input
                className={clsx(styles.input, styles.customNote)}
                placeholder={t('personaEmotionNotePlaceholder')}
                maxLength={EMOTION_NOTE_MAX}
                value={newCustom.note}
                onChange={(event) => setNewCustom((cur) => ({ ...cur, note: event.target.value }))}
              />
            </div>
            <button type="button" className={styles.addRow} onClick={addCustomKey}>
              ＋ {t('personaAdd')}
            </button>
          </div>
          {emotionEntries.length ? (
            emotionEntries.map(({ key, custom }) => {
              const open = !!openNotes[key]
              return (
                <div key={key} className={styles.emotionEntry}>
                  <button
                    type="button"
                    className={clsx(styles.thumb, styles.thumbSmall, !draft.emotions[key] && styles.thumbEmpty)}
                    title={t('personaCustomPickImage')}
                    onClick={() =>
                      pickImage(IMAGE_CAPS.emotion, (src) =>
                        // 同上：基于最新 draft 合并
                        setDraft((cur) => ({ ...cur, emotions: { ...cur.emotions, [key]: src } }))
                      )
                    }
                  >
                    {draft.emotions[key] ? <img src={draft.emotions[key]} alt={key} decoding="async" /> : '+'}
                  </button>
                  <div className={styles.emotionEntryMain}>
                    <div className={styles.emotionEntryHead}>
                      <span className={styles.emotionEntryKey}>{key}</span>
                      <button
                        type="button"
                        className={styles.emotionNoteToggle}
                        aria-expanded={open}
                        onClick={() => setOpenNotes((cur) => ({ ...cur, [key]: !open }))}
                      >
                        {open ? '▾' : '▸'} {t('personaEmotionNoteToggle')}
                      </button>
                    </div>
                    {open ? (
                      <input
                        className={clsx(styles.input, styles.customNote)}
                        placeholder={t('personaEmotionNotePlaceholder')}
                        maxLength={EMOTION_NOTE_MAX}
                        value={draft.emotionNotes[key] ?? ''}
                        onChange={(event) =>
                          set({ emotionNotes: { ...draft.emotionNotes, [key]: event.target.value } })
                        }
                      />
                    ) : null}
                  </div>
                  {custom ? (
                    <IconButton
                      className={styles.rowDelete}
                      icon={<IconTrashOutline16 />}
                      tooltip={t('delete')}
                      onClick={() => removeEmotionKey(key)}
                    />
                  ) : null}
                </div>
              )
            })
          ) : (
            <div className={styles.emotionNoteEmpty}>{t('personaEmotionNotesEmpty')}</div>
          )}
        </details>
      </Field>
      <Field label={t('personaBackground')}>
        <div className={styles.imageRow}>
          <button
            type="button"
            className={clsx(styles.thumb, styles.thumbLarge, !draft.background && styles.thumbEmpty)}
            onClick={() => pickImage(IMAGE_CAPS.background, (src) => set({ background: src }))}
          >
            {draft.background ? <img src={draft.background} alt="" decoding="async" /> : '+'}
          </button>
          {draft.background ? (
            <IconButton
              icon={<IconCloseFill14 />}
              tooltip={t('personaClear')}
              onClick={() => set({ background: '' })}
            />
          ) : null}
        </div>
      </Field>
      <Field label={t('personaScenes')}>
        {draft.backgrounds.map((scene, index) => (
          <div key={index} className={styles.sceneRow}>
            <input
              className={clsx(styles.input, styles.sceneName)}
              placeholder={t('personaSceneNamePlaceholder')}
              value={scene.name}
              onChange={(event) =>
                set({
                  backgrounds: draft.backgrounds.map((item, i) =>
                    i === index ? { ...item, name: event.target.value } : item
                  ),
                })
              }
            />
            <button
              type="button"
              className={clsx(styles.thumb, styles.thumbSmall, !scene.src && styles.thumbEmpty)}
              onClick={() =>
                pickImage(IMAGE_CAPS.background, (src) =>
                  // 同上：基于最新 draft 合并
                  setDraft((cur) => ({
                    ...cur,
                    backgrounds: cur.backgrounds.map((item, i) =>
                      i === index ? { ...item, src } : item
                    ),
                  }))
                )
              }
            >
              {scene.src ? <img src={scene.src} alt="" decoding="async" /> : '+'}
            </button>
            <IconButton
              className={styles.rowDelete}
              icon={<IconTrashOutline16 />}
              tooltip={t('delete')}
              onClick={() =>
                set({ backgrounds: draft.backgrounds.filter((_, i) => i !== index) })
              }
            />
          </div>
        ))}
        <button
          type="button"
          className={styles.addRow}
          onClick={() => set({ backgrounds: [...draft.backgrounds, { name: '', src: '' }] })}
        >
          {t('personaAdd')}
        </button>
      </Field>
      <Field label={t('personaThemeColor')}>
        <div className={styles.inlineRow}>
          <input
            className={styles.colorInput}
            type="color"
            value={draft.themeColor}
            onChange={(event) => set({ themeColor: event.target.value })}
          />
          <input
            className={clsx(styles.input, styles.colorText)}
            value={draft.themeColor}
            onChange={(event) => set({ themeColor: event.target.value })}
          />
          <Select
            ariaLabel={t('personaVoice')}
            value={draft.voice}
            options={[
              { value: 'stella', label: t('settingsTtsVoiceStella') },
              { value: 'tide', label: t('settingsTtsVoiceTide') },
            ]}
            onChange={(voice) => set({ voice })}
          />
        </div>
      </Field>
      <Field label={t('personaAffection')}>
        <div className={styles.affectionRow}>
          <input
            className={styles.checkbox}
            type="checkbox"
            aria-label={t('personaAffection')}
            checked={draft.affectionEnabled}
            onChange={(event) => set({ affectionEnabled: event.target.checked })}
          />
          <input
            className={clsx(styles.input, styles.numberInput)}
            type="number"
            aria-label={t('personaAffection')}
            value={draft.affectionInitial}
            onChange={(event) => {
              const value = Number.parseInt(event.target.value, 10)
              set({ affectionInitial: Number.isNaN(value) ? 0 : value })
            }}
          />
        </div>
      </Field>
      <Field label={t('personaPresets')}>
        {draft.presets.map((preset, index) => (
          <div key={preset.id || index} className={styles.presetRow}>
            <input
              className={clsx(styles.input, styles.presetLabel)}
              placeholder={t('personaPresetLabelPlaceholder')}
              value={preset.label}
              onChange={(event) =>
                set({
                  presets: draft.presets.map((item, i) =>
                    i === index ? { ...item, label: event.target.value } : item
                  ),
                })
              }
            />
            <input
              className={clsx(styles.input, styles.presetText)}
              placeholder={t('personaPresetTextPlaceholder')}
              value={preset.text}
              onChange={(event) =>
                set({
                  presets: draft.presets.map((item, i) =>
                    i === index ? { ...item, text: event.target.value } : item
                  ),
                })
              }
            />
            <IconButton
              className={styles.rowDelete}
              icon={<IconTrashOutline16 />}
              tooltip={t('delete')}
              onClick={() => set({ presets: draft.presets.filter((_, i) => i !== index) })}
            />
          </div>
        ))}
        <button
          type="button"
          className={styles.addRow}
          onClick={() =>
            set({
              // id 用 createId：按 length 编号在删除后再新增必撞 id（React key 复用错位）
              presets: [...draft.presets, { id: createId(), label: '', text: '' }],
            })
          }
        >
          {t('personaAdd')}
        </button>
      </Field>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          const apply = pending.current
          pending.current = null
          if (file && apply) {
            apply(file)
          }
        }}
      />
    </Modal>
  )
}
