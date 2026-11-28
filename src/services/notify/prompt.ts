/**
 * v1.1.0：通知页专用的 system prompt 组装。
 *
 * 与主聊天 buildSystemPrompt（gal/protocol.ts）刻意不同——通知页没有演出协议：
 * - 绝不包含：表情协议、好感度协议、COMPLIANCE、记忆协议（[memory:] 暗号引导）、格式自检；
 * - 只保留：人设正文 + 称呼块 + 生日提示（本地常量）+ 当前时间块 + 记忆清单 + 【通知模式】块；
 * - 记忆清单（长期记忆选中内容）按主聊天同款口径注入（pipeline 用纯函数挑选，见 pipeline.ts），
 *   非空才注入，绝不写回记忆库。
 * 复用项都只 import 不编辑：称呼块模板（gal/protocol.ts）、时间块（chat/latestReminder.ts）。
 */
import { DEFAULT_PERSONA_FALLBACK, USER_NAME_BLOCK_TEMPLATE } from '../gal/protocol.js'
import { fillPrompt, resolvePrompt } from '../promptOverrides.js'
import { useSettings } from '../settings.js'
import { createCurrentTimeBlock } from '../chat/latestReminder.js'
import type { Persona } from '../persona/types.js'
import type { SkillContext } from './types.js'
import { NOTIFY_ROLE_BIRTHDAY_NOTE, notifyOutputRulesFor } from './skills.js'

export type NotifyPromptOptions = {
  /** 本条 system prompt 服务的技能 id（v1.1.2 起含自定义 custom-*；角色生日命中时注入本地生日提示块） */
  skillId?: string
  /** 长期记忆清单块（【长期记忆】…，主聊天同款挑选函数产出；空串/undefined 不注入） */
  memoryBlock?: string
}

/**
 * 通知 system prompt。块顺序：人设正文 → 称呼块 → 生日提示 → 当前时间 →
 * 记忆清单 →【通知模式】（压轴，末位近因——格式约束离生成点最近才守得住）。
 */
export const buildNotifySystemPrompt = (
  persona: Persona,
  ctx: SkillContext,
  options: NotifyPromptOptions = {}
): string => {
  const blocks: string[] = []
  // 人设正文：空串回主聊天同款兜底（保持「无正文人设也能聊」的行为）
  blocks.push(persona.prompt.trim() || resolvePrompt('personaFallback', DEFAULT_PERSONA_FALLBACK))
  // 称呼块：与主聊天共用同一模板（userNameBlock，可在监控台覆盖）
  const callName = ctx.userName.trim()
  if (callName) {
    blocks.push(fillPrompt(resolvePrompt('userNameBlock', USER_NAME_BLOCK_TEMPLATE), { name: callName }))
  }
  // 生日提示：仅角色生日任务注入；本地常量不走 promptOverrides（通知链路不读演出模板）
  if (options.skillId === 'roleBirthday') {
    blocks.push(
      NOTIFY_ROLE_BIRTHDAY_NOTE.replaceAll('{persona}', ctx.personaName).replaceAll(
        '{userName}',
        ctx.userName
      )
    )
  }
  // 当前时间块：与主聊天共用 createCurrentTimeBlock（locale/location 从设置取）
  const settings = useSettings.getState()
  blocks.push(createCurrentTimeBlock(settings, new Date()))
  // 长期记忆清单：主聊天同款挑选口径的产出，非空才注入；只读，绝不写回记忆库
  if (options.memoryBlock && options.memoryBlock.trim()) {
    blocks.push(options.memoryBlock.trim())
  }
  // 【通知模式】块：硬性输出约束全文，声明本页所有回复都遵守
  blocks.push(
    '【通知模式】本页是角色主动发来的定时消息对话页，你接下来的所有回复都遵守下面的格式约束：\n' +
      notifyOutputRulesFor(ctx.userName)
  )
  return blocks.join('\n\n')
}
