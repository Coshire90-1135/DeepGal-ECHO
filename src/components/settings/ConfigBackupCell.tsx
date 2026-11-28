import { useRef, useState } from 'react'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './Settings.module.css'
import cell from './ConfigBackupCell.module.css'
import {
  applyConfigBundle,
  buildConfigBundle,
  downloadConfigBundle,
  parseConfigBundle,
  ConfigVersionError,
} from '../../services/configBundle.js'

/**
 * 设置 → 数据管理：「全部配置备份」卡（echo-config v1 一键导入/导出）。
 * 导出把 settings（含 API Key）/人设库/提示词覆盖/长期记忆打包成一个 JSON 下载；
 * 导入选好文件后先弹确认，确认后按 settings → prompts → personas → memory 顺序
 * 写回并整页 reload（localStorage 里的设置项要靠重水合进各 store）。
 * 文件含 API Key，说明文案里已提醒；本组件不带 props，由 SettingsDialog 直接渲染。
 */
export const ConfigBackupCell = () => {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  /** 已通过格式校验、等待用户确认的 bundle；null = 没有等待中的导入 */
  const [pending, setPending] = useState<Parameters<typeof applyConfigBundle>[0] | null>(null)
  /** 确认后的写回过程：置真期间禁用两个按钮与确认按钮，防重复提交 */
  const [importing, setImporting] = useState(false)

  const handleExport = () => {
    try {
      downloadConfigBundle(buildConfigBundle())
      showToast({ key: 'configBackupExported' })
    } catch {
      // 导出是把内存数据搬进 Blob，失败只可能是极端环境问题；不静默
      showToast({ key: 'configBackupInvalid', type: 'error' })
    }
  }

  /** 读文件 → JSON 解析 → 格式/版本校验；通过才弹确认框 */
  const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // 清空 value：同一个文件改完再导一次也要能触发 change
    event.target.value = ''
    if (!file || pending || importing) {
      return
    }
    let text = ''
    try {
      text = await file.text()
    } catch {
      showToast({ key: 'configBackupInvalid', type: 'error' })
      return
    }
    let bundle: ReturnType<typeof parseConfigBundle>
    try {
      bundle = parseConfigBundle(text)
    } catch (error) {
      // 目前只有版本不符会走到这里
      showToast({
        key: error instanceof ConfigVersionError ? 'configBackupVersionUnsupported' : 'configBackupInvalid',
        type: 'error',
      })
      return
    }
    if (!bundle) {
      showToast({ key: 'configBackupInvalid', type: 'error' })
      return
    }
    setPending(bundle)
  }

  /** 确认后写回；settings 落盘不写 store，toast 后整页 reload 由各 store 重新水合 */
  const confirmImport = async () => {
    if (!pending || importing) {
      return
    }
    setImporting(true)
    try {
      await applyConfigBundle(pending)
      showToast({ key: 'configBackupImported' })
      // 留 600ms 让 toast 出现，再整页重载重水合
      setTimeout(() => location.reload(), 600)
    } catch {
      setImporting(false)
      setPending(null)
      showToast({ key: 'configBackupInvalid', type: 'error' })
    }
  }

  return (
    <div className={styles.cell}>
      <div className={styles.text}>
        <div className={styles.label}>{t('configBackupTitle')}</div>
        <div className={cell.section}>
          <div className={styles.description}>{t('configBackupDescription')}</div>
          <div className={cell.actions}>
            <Button variant="outlined" size="m" onClick={handleExport}>
              {t('configBackupExport')}
            </Button>
            <Button
              variant="outlined"
              size="m"
              disabled={importing}
              onClick={() => inputRef.current?.click()}
            >
              {t('configBackupImport')}
            </Button>
            <input
              ref={inputRef}
              type="file"
              accept="application/json,.json"
              onChange={(event) => void handleFile(event)}
              hidden
            />
          </div>
        </div>
      </div>
      {pending ? (
        <Modal
          title={t('configBackupImportConfirmTitle')}
          onClose={() => {
            if (!importing) {
              setPending(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" size="m" autoFocus disabled={importing} onClick={() => setPending(null)}>
                {t('cancel')}
              </Button>
              <Button variant="dangerOutlined" size="m" disabled={importing} onClick={() => void confirmImport()}>
                {t('configBackupImportConfirm')}
              </Button>
            </>
          }
        >
          <div className={cell.confirmText}>{t('configBackupImportConfirmDescription')}</div>
        </Modal>
      ) : null}
    </div>
  )
}
