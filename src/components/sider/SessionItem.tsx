import clsx from 'clsx'
import { memo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconCheckboxChecked14,
  IconCheckboxOutline14,
  IconDownloadOutline16,
  IconEditOutline16,
  IconEllipsisOutline16,
  IconPinOutline16,
  IconTrashOutline16,
} from '../base/icons.js'
import { useGalSkin } from '../../app/theme.js'
import { renameSession, selectSession, toggleSessionPin } from '../../services/chat/store.js'
import { exportSessionById, type SessionExportFormat } from '../../services/exportSession.js'
import { downloadFile } from '../../services/download.js'
import { usePersonaStore } from '../../services/persona/service.js'
import { useSettings } from '../../services/settings.js'
import { stripMemoMarkers } from '../../services/gal/memory.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { IconButton } from '../base/IconButton.js'
import { Menu } from '../base/Menu.js'
import { showToast } from '../base/toastState.js'
import { closeMobileSider } from './mobileSiderState.js'
import styles from './SessionItem.module.css'

export const SessionItem = memo(function SessionItem({
  session,
  now,
  active,
  onDelete,
  selectMode = false,
  selected = false,
  onToggleSelect,
  flash = false,
}: {
  session: SessionSummary
  /** 侧栏统一的「现在」：跨日时由 Sider 传入，保证日期角标与分组同步刷新 */
  now: number
  active: boolean
  onDelete: () => void
  /** 多选模式：点条目改为切换选中，不切换会话；⋯ 菜单收起 */
  selectMode?: boolean
  selected?: boolean
  onToggleSelect?: () => void
  /** 月历定位命中：~1.5s 渐隐的背景闪烁（由 Sider 控制开关） */
  flash?: boolean
}) {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const galgameView = useSettings((state) => state.galgameView)
  // 学园清新菜单皮肤只在浅色主题启用（深色下沿用标准令牌，避免白卡片割裂深色界面）
  const galSkin = useGalSkin()
  // 会话绑定人设的角色牌：只显示钉在本会话上的角色（点色同角色牌色）；
  // 没钉的旧会话不显示——它们回退全局启用位，显示名字反而误导
  const pinnedPersona = usePersonaStore((state) =>
    session.personaId ? state.personas.find((p) => p.id === session.personaId) : undefined
  )
  const [editing, setEditing] = useState(false)
  // 标题是台前文本：服务端起标题或客户端兜底都可能带上用户原文里的 [memo] 标记
  const displayTitle = stripMemoMarkers(session.title) || t('untitledChat')
  // 日历角标：今天不显示（分组标题已经写了「今天」），其余显示 11/14；
  // 跨年补年份，避免看历史会话时分不清是哪一年
  const updated = new Date(session.updatedAt)
  const sameDay =
    !Number.isNaN(updated.getTime()) &&
    updated.toDateString() === new Date(now).toDateString()
  const dateLabel =
    sameDay || Number.isNaN(updated.getTime())
      ? ''
      : new Intl.DateTimeFormat(locale, {
          ...(updated.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }),
          month: 'numeric',
          day: 'numeric',
        }).format(updated)
  const fullDate = Number.isNaN(updated.getTime())
    ? ''
    : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(updated)

  /** 一键导出当前会话（JSON/Markdown/纯文本）：已加载的走内存缓存，没打开过的从
   *  IndexedDB 只读加载（exportSessionById 内部处理），不切换当前会话、不改库。
   *  会话数据不可用（刚被删除/读库失败）时只提示失败，不影响菜单其他操作。 */
  const exportSessionAs = async (format: SessionExportFormat) => {
    try {
      const payload = await exportSessionById(session.id, format, pinnedPersona?.name)
      if (!payload) {
        showToast({ key: 'sessionExportFailed', type: 'error' })
        return
      }
      downloadFile(payload.name, payload.blob)
      showToast({ key: 'sessionExportDone' })
    } catch {
      showToast({ key: 'sessionExportFailed', type: 'error' })
    }
  }

  if (editing) {
    const finish = (title: string) => {
      setEditing(false)
      if (title.trim() && title.trim() !== displayTitle) {
        renameSession(session.id, title.trim())
      }
    }
    return (
      <input
        className={styles.renameInput}
        defaultValue={displayTitle}
        autoFocus
        onFocus={(event) => event.target.select()}
        onBlur={(event) => finish(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            finish(event.currentTarget.value)
          } else if (event.key === 'Escape') {
            setEditing(false)
          }
        }}
      />
    )
  }

  return (
    <div
      className={clsx(
        styles.item,
        active && styles.active,
        selected && styles.selected,
        flash && styles.flash
      )}
      onClick={() => {
        if (selectMode) {
          onToggleSelect?.()
          return
        }
        selectSession(session.id)
        closeMobileSider()
      }}
    >
      {/* 多选模式的勾选框：常驻渲染（占位 + opacity），不用 display:none 以免布局跳动 */}
      {selectMode ? (
        <span className={clsx(styles.checkbox, selected && styles.checked)} aria-hidden="true">
          {selected ? <IconCheckboxChecked14 /> : <IconCheckboxOutline14 />}
        </span>
      ) : null}
      <div className={styles.title}>{displayTitle}</div>
      {/* 角色牌（会话绑定人设）：仅 Gal 模式显示，色点用角色色 */}
      {galgameView && pinnedPersona ? (
        <span
          className={styles.persona}
          style={{ color: pinnedPersona.color }}
          title={pinnedPersona.name}
        >
          {pinnedPersona.name}
        </span>
      ) : null}
      {/* 置顶图钉（SVG，非 emoji）：紧跟标题，和日期角标同侧 */}
      {session.pinnedAt !== undefined ? (
        <span className={styles.pin} title={t('sessionPinnedGroupLabel')}>
          <IconPinOutline16 />
        </span>
      ) : null}
      {dateLabel ? (
        <span className={styles.date} title={fullDate}>
          {dateLabel}
        </span>
      ) : null}
      {selectMode ? null : (
        <div className={styles.action} onClick={(event) => event.stopPropagation()}>
          <Menu
            variant={galSkin ? 'gal' : undefined}
            options={[
              {
                key: 'rename',
                label: t('sessionItemMenuRenameOption'),
                icon: <IconEditOutline16 />,
                onSelect: () => setEditing(true),
              },
              {
                key: 'pin',
                label:
                  session.pinnedAt === undefined
                    ? t('sessionItemMenuPinOption')
                    : t('sessionItemMenuUnpinOption'),
                icon: <IconPinOutline16 />,
                onSelect: () => toggleSessionPin(session.id),
              },
              {
                key: 'export-json',
                label: t('sessionExportJson'),
                icon: <IconDownloadOutline16 />,
                onSelect: () => void exportSessionAs('json'),
              },
              {
                key: 'export-markdown',
                label: t('sessionExportMarkdown'),
                icon: <IconDownloadOutline16 />,
                onSelect: () => void exportSessionAs('md'),
              },
              {
                key: 'export-text',
                label: t('sessionExportText'),
                icon: <IconDownloadOutline16 />,
                onSelect: () => void exportSessionAs('txt'),
              },
              {
                key: 'delete',
                label: t('delete'),
                icon: <IconTrashOutline16 />,
                danger: true,
                onSelect: onDelete,
              },
            ]}
          >
            {({ toggle }) => (
              <IconButton icon={<IconEllipsisOutline16 />} aria-label={t('more')} onClick={toggle} />
            )}
          </Menu>
        </div>
      )}
    </div>
  )
})
