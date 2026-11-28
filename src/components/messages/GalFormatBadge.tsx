import clsx from 'clsx'
import { memo, useMemo } from 'react'
import { sanitizeGalText } from '../../services/gal/protocol.js'
import { sessionPersona } from '../../services/chat/store.js'
import { useSettings } from '../../services/settings.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import styles from './AssistantMessage.module.css'

/**
 * 本轮格式标签徽章（v0.2.2，Gal 模式专用）：
 * 正文里的 [emotion:…]/[affection+X] 按演出协议永远不进正文（view.ts 的显示清洗），
 * 用户因此分不清「模型没写标签」还是「写了被显示层藏起来」。徽章直接解析入库原文
 * （reply.blocks，与表情/好感度结算同一份数据），把本轮解析到的表情键与好感度增量
 * 摊在消息底部；缺哪项就明确写「未写」。
 * 只在 Gal 模式显示：纯净模式不注入协议，缺标签是设计预期，标出来反而误导。
 */
const EMOTION_SHOW_MAX = 3

export const GalFormatBadge = memo(function GalFormatBadge({
  sessionId,
  message,
}: {
  sessionId: string
  message: AssistantMessage
}) {
  const galgameView = useSettings((state) => state.galgameView)
  const persona = galgameView ? sessionPersona(sessionId) : undefined
  const parsed = useMemo(() => {
    if (!galgameView) {
      return null
    }
    const text = message.blocks
      .filter((block) => block.type === 'text')
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('')
    return text.trim() ? sanitizeGalText(text) : null
  }, [galgameView, message.blocks])
  // 没启用人设时协议根本没注入，模型不写标签是预期行为，不该出徽章
  if (!galgameView || !persona || !parsed) {
    return null
  }
  // 只给已结束的回合下结论：流式期间标签可能还没吐出来，提前标「未写」是假警报
  if (message.status !== 'done' && message.status !== 'stopped') {
    return null
  }
  const emotions = parsed.emotions
  const emotionText = emotions.length
    ? `表情 ${emotions.slice(0, EMOTION_SHOW_MAX).join('、')}${
        emotions.length > EMOTION_SHOW_MAX ? ` 等 ${emotions.length} 次` : ''
      }`
    : '表情未写'
  const affectionEnabled = !!persona.affectionEnabled
  const affection = parsed.affection
  const affectionText = !affectionEnabled
    ? ''
    : affection.found
      ? affection.current !== null
        ? `好感 校准 ${affection.current}`
        : `好感 ${affection.delta >= 0 ? '+' : ''}${affection.delta}`
      : '好感未写'
  const emotionMissing = emotions.length === 0
  const affectionMissing = affectionEnabled && !affection.found
  const settled =
    typeof message.galAffection === 'number' ? `结算后好感 ${Math.round(message.galAffection)}` : ''
  const title = [
    '正文按演出协议隐藏标签；本徽章解析的是入库原文（与表情/好感度结算同一份）',
    settled,
    affectionEnabled ? '好感度协议：开' : '好感度协议：关',
  ]
    .filter(Boolean)
    .join('\n')
  return (
    <div className={styles.tagBadge} title={title}>
      <span className={clsx(emotionMissing && styles.tagBadgeMissing)}>{emotionText}</span>
      {affectionText ? (
        <>
          <span className={styles.tagBadgeSep}>·</span>
          <span className={clsx(affectionMissing && styles.tagBadgeMissing)}>{affectionText}</span>
        </>
      ) : null}
    </div>
  )
})
