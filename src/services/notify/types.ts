/**
 * v1.1.0：定时通知（APK 端）——类型定义。
 * v1.2.0（通知 2.0）：新增预生成/投递回执/每轮检索结果字段；自定义通知统一为模型生成。
 *
 * 设计约束（与主聊天完全隔离）：
 * - 通知对话存独立记录（IndexedDB 独立小库 chatbox-notify，见 records.ts），可回看；
 * - 好感度与长期记忆「只读不写」：记忆清单注入走纯函数挑选，绝不写回任何存储；
 * - 桌面/Electron 全链路 no-op（runtime 有原生门控），配置读写照常。
 */

/** 通知技能 id：早安快讯 / 晚安复盘 / 角色生日 / 用户生日 */
export type SkillId = 'morningBriefing' | 'goodnight' | 'roleBirthday' | 'userBirthday'

/** 全部技能 id（遍历用，顺序即设置页展示顺序） */
export const NOTIFY_SKILL_IDS: readonly SkillId[] = [
  'morningBriefing',
  'goodnight',
  'roleBirthday',
  'userBirthday',
]

/** 是否内置技能 id（自定义技能 id 一律 custom- 前缀，两相并集即为合法 skillId） */
export const isBuiltinSkillId = (id: string): id is SkillId =>
  (NOTIFY_SKILL_IDS as readonly string[]).includes(id)

/* ------------------------------------------------------------------ 自定义技能（v1.1.2 / v1.2.0） */

/** 自定义技能 id 前缀（调度器按它识别「我们的通知」是否该重排） */
export const CUSTOM_SKILL_PREFIX = 'custom-'

/** 自定义技能数量上限：通知是低频提醒，够用且防误操作把配置撑爆 */
export const CUSTOM_SKILL_MAX = 10

/**
 * 自定义通知技能（v1.2.0）：事件名/时刻/要她做的事全部用户可编辑，
 * 语义与「早安快讯/晚安」完全一致——到点把事件与上下文交给模型，由角色发消息。
 * - useSearch=true：生成前先联网检索，检索摘要注入上下文；
 * - useChatDigest=true：注入今日聊天摘录（与晚安同口径）；
 * - 记忆清单走全局开关（settings.memoryEnabled），与主聊天一致，只读注入。
 * - useApi 仅为旧配置兼容保留：v1.2.0 起一律按模型生成，读取后忽略。
 */
export type CustomSkill = {
  id: string
  /** 启用开关（关=不排程不补跑，与内置技能同语义） */
  enabled: boolean
  /** 事件名：通知栏标题 / 通知页标题 / 设置卡片名共用 */
  title: string
  /** 本地 HH:MM（24 小时制） */
  time: string
  /** 到点后是否先联网检索 */
  useSearch: boolean
  /** v1.2.0：是否把今日聊天摘录发给模型当上下文 */
  useChatDigest: boolean
  /** @deprecated v1.2.0 起恒为模型生成；保留字段只为读旧配置不报错 */
  useApi?: boolean
  /** 要她做的事：任务词（支持 {userName}/{persona}/{today} 占位） */
  task: string
}

/**
 * 逐句拆分前的一条消息。
 * role 'char'=角色生成的句子（完整一段）、'user'=用户在通知页里的回复。
 * v1.2.0：char turn 可携带本轮联网检索结果，供 UI 展示「已检索 N 个网页」。
 */
export type NotifyTurn = {
  role: 'char' | 'user'
  text: string
  at: number
  /** 本轮追问先跑了联网检索（只记在 char turn 上） */
  search?: NotifySearchMeta
}

/** 单条检索命中（通知链路只用到展示所需的最小字段，避免把 websearch 类型带进存储层） */
export type NotifySearchHit = {
  title: string
  url: string
  snippet: string
}

/** 一轮检索的元信息：查询词与命中列表 */
export type NotifySearchMeta = {
  query: string
  hits: NotifySearchHit[]
}

/**
 * 一次通知任务的完整存档（独立 IndexedDB 记录，可回看整段对话）。
 * id = `${skillId}:${dateKey}`，一天一条：记录的存在本身就是「当日已跑」的标记。
 * v1.1.2：skillId 放宽为 string——内置四技能之外还可能有自定义技能（custom-*）。
 * v1.2.0：dateKey 是「事件发生日」；预生成记录可先于事件日存在。
 */
export type NotifyRecord = {
  /** skillId:dateKey（事件日，本地日期） */
  id: string
  /** 内置 SkillId 或自定义技能 id（custom-*） */
  skillId: string
  /** 本地日期 YYYY-MM-DD（事件发生日，预生成时是未来日期） */
  dateKey: string
  /** 记录创建时间（任务开始跑的时刻；预生成时早于事件日） */
  createdAt: number
  /** generating=模型生成中；ready=已生成待看；error=生成失败（静默，不推通知） */
  status: 'generating' | 'ready' | 'error'
  /** status='error' 时的失败原因（供排查，不直接展示给用户） */
  error?: string
  /** 首条生成的逐句拆分（≤12 句，推通知的 body 取首句） */
  sentences: string[]
  /** 追加式完整对话（char 先，含用户在通知页里的追问与角色的后续回复） */
  turns: NotifyTurn[]
  /** 用户是否已关闭这条对话（不再计入未读） */
  closed: boolean
  /** 最近一次打开时间（未读判定：早于最后一条 char turn 即未读） */
  lastOpenedAt?: number
  /* ---------------- v1.2.0：预生成与投递 ---------------- */
  /** 目标触发时刻（epoch ms）；预生成时一定有值 */
  scheduledFor?: number
  /** 是否在前台提前生成（早于事件时刻完成） */
  preGenerated?: boolean
  /** 已投递时刻（原生回执 / 前台立即投递 / 回前台补发后回填） */
  deliveredAt?: number
  /** 投递途径：native=原生闹钟，immediate=前台到点立即推，catchup=打开 App 补推，sim=模拟器 */
  deliveredVia?: 'native' | 'immediate' | 'catchup' | 'sim'
}

/**
 * 单次任务运行的上下文：技能提示词构建器（skills.ts）的入参。
 * personaName/userName 直接内插进任务词；today 为事件日 YYYY-MM-DD；
 * searchDigest=预搜命中的检索摘要块（websearch.buildSearchContext 产出）；
 * chatDigest=活动会话今日聊天摘录（goodnight / 自定义技能可选）。
 */
export type SkillContext = {
  personaName: string
  userName: string
  today: string
  searchDigest?: string
  chatDigest?: string
}

/**
 * v1.2.0：任务上下文开关——决定这次生成要注入哪些额外材料。
 * 内置技能按定义固定（早安=检索、晚安=聊天摘录），自定义技能由用户勾选。
 */
export type SkillContextFlags = {
  useSearch: boolean
  useChatDigest: boolean
}

/** runSkill 的附加参数（预生成 / 补跑 / 测试） */
export type RunSkillOptions = {
  /** 目标时刻：决定 dateKey、ctx.today 与投递时刻（预生成时在未来） */
  forDate?: Date
  /** 忽略「当日已跑」与启用开关（设置页试跑 / 实验室用） */
  force?: boolean
  /** 本次运行的来源，仅用于日志与投递途径标记 */
  via?: 'foreground' | 'pregen' | 'catchup' | 'test'
}
