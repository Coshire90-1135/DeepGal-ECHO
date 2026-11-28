import clsx from 'clsx'
import { useRef, useState } from 'react'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import {
  IconDownloadOutline16,
  IconEditOutline16,
  IconTrashOutline16,
  IconUploadOutline14,
} from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { useTranslate } from '../../i18n/index.js'
import {
  exportPersonaFile,
  importPersonaFile,
  loadExamplePersona,
  removePersona,
  setActivePersona,
  usePersonaStore,
} from '../../services/persona/service.js'
import { downloadFile } from '../../services/download.js'
import type { Persona } from '../../services/persona/types.js'
import { PersonaEditor } from './PersonaEditor.js'
import styles from './PersonaSection.module.css'

/** 导出为 chatbox-persona JSON 并触发下载，文件名带日期 */
const downloadPersona = (persona: Persona) => {
  const data = exportPersonaFile(persona)
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const now = new Date()
  const ymd =
    String(now.getFullYear()) +
    String(now.getMonth() + 1).padStart(2, '0') +
    String(now.getDate()).padStart(2, '0')
  downloadFile(`chatbox-persona-${persona.name}-${ymd}.json`, blob)
}

/** 选 .json 文件导入；格式不对提示「不是有效的人设文件」 */
const usePersonaImport = () => {
  const [busy, setBusy] = useState(false)
  const importing = useRef(false)

  const importFile = async (file: File) => {
    if (importing.current) {
      return
    }
    importing.current = true
    setBusy(true)
    try {
      const data = JSON.parse(await file.text()) as unknown
      const persona = await importPersonaFile(data)
      showToast({ key: 'personaImported', params: { name: persona.name } })
    } catch (error) {
      const invalid =
        error instanceof Error && (error.message === 'invalid-persona' || error instanceof SyntaxError)
      showToast({ key: invalid ? 'personaImportInvalid' : 'personaImportFailed', type: 'error' })
    } finally {
      importing.current = false
      setBusy(false)
    }
  }

  return { busy, importFile }
}

/** 人设分区：列表（启用/编辑/删除/导出）+ 新建、导入、示例人设 */
export const PersonaSection = () => {
  const t = useTranslate()
  const personas = usePersonaStore((state) => state.personas)
  const activeId = usePersonaStore((state) => state.activeId)
  const [editing, setEditing] = useState<Persona | null>(null)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<Persona | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [exampleBusy, setExampleBusy] = useState(false)
  const deletingRef = useRef(false)
  const exampleRef = useRef(false)
  const importInputRef = useRef<HTMLInputElement>(null)
  const personaImport = usePersonaImport()

  const confirmDelete = async () => {
    const target = deleting
    if (!target || deletingRef.current) {
      return
    }
    deletingRef.current = true
    setDeleteBusy(true)
    try {
      await removePersona(target.id)
      showToast({ key: 'personaDeleted' })
      setDeleting(null)
    } catch {
      showToast({ key: 'personaDeleteFailed', type: 'error' })
    } finally {
      deletingRef.current = false
      setDeleteBusy(false)
    }
  }

  /** 一键加载通用女友示例人设：幂等（已有同名示例时只启用不重复建） */
  const loadExample = async () => {
    if (exampleRef.current) {
      return
    }
    exampleRef.current = true
    setExampleBusy(true)
    try {
      const persona = await loadExamplePersona()
      showToast({ key: 'personaExampleLoaded', params: { name: persona.name } })
    } catch {
      showToast({ key: 'personaSaveFailed', type: 'error' })
    } finally {
      exampleRef.current = false
      setExampleBusy(false)
    }
  }

  return (
    <>
      <div className={styles.toolbar}>
        <Button size="m" onClick={() => setCreating(true)}>
          {t('personaNew')}
        </Button>
        <Button
          size="m"
          variant="outlined"
          disabled={personaImport.busy}
          onClick={() => importInputRef.current?.click()}
        >
          <IconUploadOutline14 />
          {t('personaImport')}
        </Button>
        {/* 示例人设：一键创建并启用「通用女友（示例）」，幂等可重复点击 */}
        <Button size="m" variant="outlined" disabled={exampleBusy} onClick={() => void loadExample()}>
          {t('personaExampleLoad')}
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
              void personaImport.importFile(file)
            }
          }}
        />
      </div>
      <div className={styles.hint}>{t('personaExampleHint')}</div>
      <div className={styles.list}>
        {personas.length === 0 ? <div className={styles.empty}>{t('personaEmpty')}</div> : null}
        {personas.map((persona) => {
          const active = persona.id === activeId
          return (
            <div key={persona.id} className={styles.item}>
              <span className={clsx(styles.dot, active && styles.dotActive)} />
              <span className={styles.name}>
                <span className={styles.itemName}>{persona.name}</span>
              </span>
              <div className={styles.itemActions}>
                <Button
                  size="s"
                  variant={active ? 'outlined' : 'primary'}
                  onClick={() => setActivePersona(active ? '' : persona.id)}
                >
                  {active ? t('personaDisable') : t('personaEnable')}
                </Button>
                <IconButton
                  icon={<IconEditOutline16 />}
                  tooltip={t('personaEditorEditTitle')}
                  onClick={() => setEditing(persona)}
                />
                <IconButton
                  icon={<IconDownloadOutline16 />}
                  tooltip={t('personaExport')}
                  onClick={() => downloadPersona(persona)}
                />
                <IconButton
                  icon={<IconTrashOutline16 />}
                  tooltip={t('delete')}
                  onClick={() => setDeleting(persona)}
                />
              </div>
            </div>
          )
        })}
      </div>
      {creating || editing ? (
        <PersonaEditor
          persona={creating ? null : editing}
          onClose={() => {
            setCreating(false)
            setEditing(null)
          }}
        />
      ) : null}
      {deleting ? (
        <Modal
          title={t('personaDeleteConfirmTitle', { name: deleting.name })}
          onClose={() => {
            if (!deleteBusy) {
              setDeleting(null)
            }
          }}
          footer={
            <div className={styles.deleteActions} aria-busy={deleteBusy}>
              <Button variant="outlined" autoFocus disabled={deleteBusy} onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button variant="danger" disabled={deleteBusy} onClick={() => void confirmDelete()}>
                {t(deleteBusy ? 'historyDeleting' : 'delete')}
              </Button>
            </div>
          }
        >
          {t('personaDeleteConfirmDescription')}
        </Modal>
      ) : null}
    </>
  )
}
