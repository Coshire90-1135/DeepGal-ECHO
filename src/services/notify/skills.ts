/**
 * v1.1.0：通知技能定义表——四个技能的任务提示词构建器与通知文案。
 *
 * - 通知标题/固定短语直接写成中文常量（i18n 由界面层代理接入，服务层不管）；
 * - buildTaskPrompt 产出的任务词末尾一律拼 NOTIFY_OUTPUT_RULES 硬性格式约束：
 *   通知页不是聊天演出页，模型只准说「对人说的话」，任何动作/旁白/协议标签都不该出现。
 * - v1.1.2：自定义技能（config.custom）在此复用同一份输出约束与占位符内插。
 */
import { isBuiltinSkillId, type CustomSkill, type SkillContext, type SkillId } from './types.js'
import { useNotifyConfig } from './config.js'

/**
 * 硬性格式约束（追加在每个技能任务词末尾，也是 system prompt【通知模式】块的正文）。
 * {userName} 占位符由 withUserName 在使用处内插。
 */
export const NOTIFY_OUTPUT_RULES =
  '【输出硬约束】只输出你对{userName}直接说的话，一句一行；' +
  '禁止任何动作、神态、旁白与括号描写（包括（她顿了顿）（笑）这类）；' +
  '禁止表情标签、好感度标签、记忆暗号等一切协议输出；不要解释、不要复述本条要求。'

/** 把常量里的 {userName} 占位符换成实际称呼 */
const withUserName = (text: string, userName: string): string =>
  text.replaceAll('{userName}', userName)

/** 输出硬约束正文（system prompt【通知模式】块复用同一份常量口径） */
export const notifyOutputRulesFor = (userName: string): string =>
  withUserName(NOTIFY_OUTPUT_RULES, userName)

/**
 * 技能定义：id、默认配置（config.ts 出厂值引用这里的常量口径）、
 * 通知标题、以及任务提示词构建器。
 */
export type SkillDef = {
  id: SkillId
  /** 系统通知栏标题（推通知与占位通知共用） */
  title: string
  /** 默认触发时刻（config.ts 的出厂默认） */
  defaultTime: string
  /** 默认是否先检索再生成 */
  defaultUseSearch: boolean
  /** 任务提示词：末尾自动拼 NOTIFY_OUTPUT_RULES，调用方不必再拼 */
  buildTaskPrompt: (ctx: SkillContext) => string
}

/** 早安快讯：检索为空就聊点今天值得说的新鲜事 */
const MORNING_TASK =
  '现在是{today}。基于【检索结果】用{persona}的口吻给{userName}播报今早新闻/大事要点，' +
  '3-5 条、一句一条，口吻自然像聊天不像播报机器；检索为空就聊点今天值得说的新鲜事。'

/** 晚安复盘：摘录为空就纯道晚安 */
const GOODNIGHT_TASK =
  '现在是{today}。结合【今日聊天摘录】用{persona}口吻做睡前复盘+道晚安（2-4 句）；摘录为空就纯道晚安。'

/** 角色生日：不搜索，主动发一条生日当天的心情/撒娇/期待祝福 */
const ROLE_BIRTHDAY_TASK =
  '今天是{persona}自己的生日。主动给{userName}发一条生日当天的心情/撒娇/期待祝福（不搜索）。'

/** 用户生日：不搜索，送一条真挚又不腻的生日祝福 */
const USER_BIRTHDAY_TASK =
  '今天是{userName}的生日。用{persona}的口吻送上一条真挚又不腻的生日祝福（不搜索）。'

/** 任务词内插 + 末尾拼硬性输出约束（四个技能共用同一份约束） */
const buildTask = (template: string, ctx: SkillContext): string =>
  [
    template
      .replaceAll('{today}', ctx.today)
      .replaceAll('{persona}', ctx.personaName)
      .replaceAll('{userName}', ctx.userName),
    withUserName(NOTIFY_OUTPUT_RULES, ctx.userName),
  ].join('\n')

export const NOTIFY_SKILLS: Record<SkillId, SkillDef> = {
  morningBriefing: {
    id: 'morningBriefing',
    title: '早安快讯',
    defaultTime: '07:30',
    defaultUseSearch: true,
    buildTaskPrompt: (ctx) => buildTask(MORNING_TASK, ctx),
  },
  goodnight: {
    id: 'goodnight',
    title: '晚安',
    defaultTime: '23:00',
    defaultUseSearch: false,
    buildTaskPrompt: (ctx) => buildTask(GOODNIGHT_TASK, ctx),
  },
  roleBirthday: {
    id: 'roleBirthday',
    title: '她的生日',
    defaultTime: '08:00',
    defaultUseSearch: false,
    buildTaskPrompt: (ctx) => buildTask(ROLE_BIRTHDAY_TASK, ctx),
  },
  userBirthday: {
    id: 'userBirthday',
    title: '你的生日',
    defaultTime: '08:00',
    defaultUseSearch: false,
    buildTaskPrompt: (ctx) => buildTask(USER_BIRTHDAY_TASK, ctx),
  },
}

/* ------------------------------------------------------------------ 自定义技能（v1.1.2） */

/** 自定义技能通知栏标题兜底：用户没填事件名时用它 */
export const CUSTOM_SKILL_TITLE_FALLBACK = '自定义通知'

/**
 * 自定义技能任务词：用户写的「发送内容」内插占位符（{today}/{persona}/{userName}）
 * 后，与内置技能同一份 NOTIFY_OUTPUT_RULES 硬性约束拼尾——自定义事件同样不许出
 * 动作描写与协议标签。useApi=false 时不走这里（内容原文直接推送，不拼约束）。
 */
export const customTaskPromptFor = (skill: CustomSkill, ctx: SkillContext): string =>
  [
    skill.task
      .replaceAll('{today}', ctx.today)
      .replaceAll('{persona}', ctx.personaName)
      .replaceAll('{userName}', ctx.userName),
    withUserName(NOTIFY_OUTPUT_RULES, ctx.userName),
  ].join('\n')

/** 自定义技能的展示标题（没填事件名回兜底；通知栏/通知页/监控台三处共用） */
export const customSkillTitleOf = (skill: CustomSkill): string =>
  skill.title.trim() || CUSTOM_SKILL_TITLE_FALLBACK

/**
 * 任意 skillId → 通知栏标题：内置查定义表，自定义查当前配置（未水合时 store 初值
 * 即 localStorage 水合结果，无需 ensureLoaded）；都不认识回 id 本身（防御）。
 */
export const skillTitleOf = (skillId: string): string => {
  if (isBuiltinSkillId(skillId)) {
    return NOTIFY_SKILLS[skillId].title
  }
  const custom = useNotifyConfig
    .getState()
    .config.custom.find((item) => item.id === skillId)
  return custom ? customSkillTitleOf(custom) : skillId
}

/**
 * 通知占位通知的固定短语：原生闹钟到点先弹这条（静默通道），前台 tick 随后把
 * 生成好的正式通知以同一 id 顶掉。点开任意一条都进对应通知页。
 */
export const PLACEHOLDER_BODY = '到点啦，点开看看'

/**
 * v1.1.0：本地生日提示块（system prompt 用，本地常量不走 promptOverrides——
 * 通知链路不读用户改过的演出模板，避免「把生日报成剧情腔」）。
 * {persona}/{userName} 在 buildNotifySystemPrompt 里内插。
 */
export const NOTIFY_ROLE_BIRTHDAY_NOTE =
  '【生日提示】今天是{persona}的生日。本页的每一条回复都是{persona}在生日当天' +
  '对{userName}说的话：自然带上生日当天的开心与期待，不要剧情旁白。'
