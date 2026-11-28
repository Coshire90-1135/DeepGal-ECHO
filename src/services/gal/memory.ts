/**
 * 长期记忆系统（Phase A 纯函数层）——老插件 engine.js 记忆机制的全量移植
 * （D:\DSHf\Galgame\engine.js 行 729~1441，preview.5 语义逐条对照）：
 *
 * 模型在回复里写第三种暗号
 *   [memory:save|名字|内容] / [memory:del|名字]
 * 结算进记忆库（DeepGal-E.C.H.O. 侧落 localStorage `chatbox:memory`，见 memoryStore.ts）。
 * 每回合注入前用打分 + 两阶段装填从记忆库里挑出预算内的一小批，
 * 拼成【长期记忆】块随 system prompt 发给模型。
 *
 * 打分公式移植自老插件 WebTool-DeepSeek 量纲（保持不变）：
 *   类型底分 300/200/80 + 置顶 1000 + 频次 min(80, log1p(n)*18)
 *   + 新鲜度 max(0, 60 - 距上次访问天数*2)，归档整体 -10000（等于不选）。
 *
 * 本文件保持零依赖（不引 zustand / settings），便于 Node 侧单测与后续复用；
 * 存储与注入编排见同目录 memoryStore.ts。
 */

/* ------------------------------------------------------------------ 常量 */

/** 存储上限与注入预算（老插件契约锁定值） */
export const MEMORY_MAX = 500; // 记忆条目总数上限
export const MEMORY_NAME_MAX = 30; // 记忆名字字数上限（超长截断）
export const MEMORY_CONTENT_MAX = 200; // 记忆内容字数上限（超长截断）
export const MEMORY_BUDGET_DEFAULT = 3000; // 注入预算（字），超了按分数装填
export const MEMORY_EVENT_STALE_DAYS = 30; // 「事件」超过这么多天没被访问就归档

/**
 * 记忆类型（锁定三种）：设定=角色/世界观设定，偏好=用户偏好/雷点/称呼，
 * 事件=剧情里程碑。空串 char = 通用记忆（结算时填角色名）。
 */
export const MEMORY_TYPES = ['设定', '偏好', '事件'] as const
export type MemoryType = (typeof MEMORY_TYPES)[number]

/** 类型底分（WebTool 量纲）：设定 > 偏好 > 事件；未知类型不参与注入（=0） */
export const MEMORY_TYPE_BASE: Record<string, number> = { '设定': 300, '偏好': 200, '事件': 80 }

/**
 * 两阶段装填的分层预算比例（WebTool 结构）：设定 40% / 偏好 30% / 事件 30%，
 * 层内没装满的预算溢出给下一层，最后还有剩再从全局候选里补
 */
export const MEMORY_LAYER_RATIOS: Record<string, number> = { '设定': 0.4, '偏好': 0.3, '事件': 0.3 }
export const MEMORY_LAYER_ORDER: MemoryType[] = ['设定', '偏好', '事件']

/**
 * 结算时新记忆的兜底类型：协议暗号里没有类型字段，模型 save 的东西无法
 * 分类就先按「事件」记——底分最低（80），且 30 天没人访问会被归档回收，
 * 不会像默认「设定」那样永久占着最高底分挤占注入预算。
 */
export const MEMORY_TYPE_FALLBACK: MemoryType = '事件'

/**
 * 单条记忆的格式开销估算（WebTool 的 formatMemoryLine 换算）：
 * 「- [类型] 名字：内容」一行里的标签/冒号/换行开销按 8 字算
 */
export const MEMORY_LINE_OVERHEAD = 8

/**
 * 闭合的记忆暗号标签：大小写不敏感，半角/全角冒号与方括号（全角 ［］ 也认，
 * 容错对齐 affection 的全角冒号口径）；标签体内不允许出现 ] ］ 与换行。
 * 竖线（半角/全角）在 parseMemoryTagBody 里切字段。
 */
export const MEMORY_TAG_RE =
  /[[［][ \t]*memory[ \t]*[:：][ \t]*([^\]］\n]*?)[ \t]*[\]］]/gi

/**
 * 动作词别名表：模型可能写 add/记/记住/保存、delete/删除/忘记/忘 等，
 * 统一折算到 save/del；查不到的词整条暗号判非法（只剥不计）。
 */
export const MEMORY_ACTION_ALIASES: Record<string, string[]> = {
  save: ['save', 'add', '记', '记住', '保存'],
  del: ['del', 'delete', '删除', '忘记', '忘']
}

/**
 * 用户侧的强制记录标记 [memo]（全角 ［memo］ 也认）：
 * 协议里承诺「用户消息含这个记号时，本条回复必须写一条 memory:save」。
 * 非全局正则，test 无 lastIndex 残留；大小写不敏感。
 */
const MEMO_MARKER_RE = /[[［][ \t]*memo[ \t]*[\]］]/i

/** 文本里是否出现用户强制记录标记 [memo]（协议强约束的触发条件） */
export const hasMemoMarker = (text: unknown): boolean =>
  MEMO_MARKER_RE.test(String(text == null ? '' : text))

/**
 * 台前剥离 [memo] 标记（v0.2.4 用户要求「所有模式都不要看到 memo 标签」）。
 *
 * 只作用于展示/导出/朗读前的文本，**不动请求侧**：识别强制轮仍读消息原文
 * （store.ts 的 hasMemoMarker），否则剥掉标记会连「必写记忆」的约束一起丢掉。
 * 覆盖面：开标 [memo]、闭标 [/memo]、全角 ［memo］（老插件协议里是成对写法），
 * 大小写不敏感；流式半截（[mem）不剥，等闭合再处理，避免文字抖动。
 * 清理规则：整行只有标记 → 整行删掉不留空行；行首标记 → 收掉行首空白；
 * 模型复述「强制行」（本条消息含强制标记…）整行不发——那句只可能是提示词回显。
 */
const MEMO_STRIP_RE = /[[［][ \t]*\/?[ \t]*memo[ \t]*[\]］]/gi
/** 非全局探针：有没有可剥的标记（含闭标），避免全局正则的 lastIndex 残留 */
const MEMO_STRIP_TEST_RE = /[[［][ \t]*\/?[ \t]*memo[ \t]*[\]］]/i
const MEMO_LINE_START_RE = /^[ \t]*[[［][ \t]*\/?[ \t]*memo[ \t]*[\]］]/i
/** 提示词回显行：MEMORY_MEMO_FORCED_LINE 的固定措辞，不该出现在台前 */
const MEMO_ECHO_LINE_RE = /本条消息含强制标记/

export const stripMemoMarkers = (text: unknown): string => {
  const src = String(text == null ? '' : text)
  if (!src || !MEMO_STRIP_TEST_RE.test(src)) {
    return src
  }
  const lines: string[] = []
  for (const line of src.split('\n')) {
    if (MEMO_ECHO_LINE_RE.test(line)) {
      continue
    }
    const stripped = line.replace(MEMO_STRIP_RE, '')
    if (stripped === line) {
      lines.push(line)
      continue
    }
    const tidied = MEMO_LINE_START_RE.test(line)
      ? stripped.replace(/^[ \t]+/, '')
      : stripped
    const out = tidied.replace(/[ \t]+$/, '')
    if (!out.trim()) {
      continue // 整行只有标记：整行清掉，不留空洞
    }
    lines.push(out)
  }
  return lines.join('\n')
}

/**
 * 注入选择器的分词停用词：长度 ≥2 的高频虚词/代词（中英都收一点），
 * 命中它们不该给记忆加分。单字词在分词阶段就被长度过滤掉了。
 */
const MEMORY_STOP_WORDS: Record<string, boolean> = (() => {
  const list = [
    '这个', '那个', '这些', '那些', '我们', '你们', '他们', '她们', '它们',
    '自己', '什么', '怎么', '怎样', '可以', '就是', '但是', '可是', '因为',
    '所以', '如果', '虽然', '然后', '不过', '只是', '还是', '已经', '而且',
    '或者', '以及', '非常', '真的', '好像', '可能', '觉得', '知道', '时候',
    '现在', '的话', '一下', '一个', '没有', '不是', '不会', '不能', '这样',
    '那样', '这里', '那里', '大家', '东西', '地方', '一起', '一点',
    'the', 'and', 'you', 'your', 'with', 'that', 'this', 'for', 'are',
    'was', 'were', 'have', 'has', 'had', 'will', 'can', 'not', 'but',
    'about', 'from', 'what', 'when', 'how', 'she', 'her', 'his', 'him',
    'they', 'them', 'there', 'their', 'would', 'could', 'should'
  ]
  const set: Record<string, boolean> = {}
  for (const word of list) {
    set[word] = true
  }
  return set
})()

/**
 * 分词器：zh-Hans 词粒度。Segmenter 在 Node 16+/Chrome 87+ 都有；
 * 没有的环境退化为按标点空白切（英文尚可，中文长词会拆散，只影响加分精度）
 */
const MEMORY_SEGMENTER =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter('zh-Hans', { granularity: 'word' })
    : null

/* ------------------------------------------------------------------ 数据结构 */

/** 记忆条目（与老插件 dshgal.memory.v1 的 items[i] 同形） */
export type MemoryItem = {
  id: number
  /** 域（角色名）；空串 = 通用记忆（跨故事） */
  char: string
  name: string
  content: string
  type: MemoryType
  /** 手动人物标签（只在管理界面编辑时写入）；@词在读取侧动态提取 */
  tags: string[]
  /** 来源标记：'model'=暗号存的（模型自己记的）；'manual'=管理界面新增 */
  src: 'model' | 'manual'
  pinned: boolean
  archived: boolean
  createdAt: number
  updatedAt: number
  accessCount: number
  lastAccessedAt: number
  /** 用户编辑过标记（1.0.0-preview.5）：管理界面改过的条目补 true */
  userEdited?: boolean
}

/** 记忆库 schema 版本（当前只支持 1）。升 v2 时在这里加迁移分支，不要直接改 normalize 的默认值。 */
export const MEMORY_SCHEMA_VERSION = 1

/** 存储包装对象（与老插件 {version:1, nextId, items} 同形） */
export type MemoryState = {
  version: 1
  nextId: number
  items: MemoryItem[]
}

/** 一次版本迁移的结果（fromVersion=null 表示旧数据没有版本字段） */
export type MemoryMigration = {
  state: MemoryState
  fromVersion: number | null
  migrated: boolean
  warning?: string
}

/** 记忆暗号解析出的动作 */
export type MemoryAction = {
  action: 'save' | 'del'
  name: string
  content: string
  /** 结算时由调用方补充的域（角色名） */
  char?: string
  /** 结算时由调用方补充的类型（管理界面路径用） */
  type?: string
}

/* ------------------------------------------------------------------ 解析/剥离 */

/**
 * 用户文本 → 关键词数组：词粒度分词，取长度 ≥2 且不在停用词表里的词，
 * 统一小写（英文命中用）。
 */
export function memoryKeywords(userText: unknown): string[] {
  const src = String(userText == null ? '' : userText)
  if (!src) {
    return []
  }
  const words: string[] = []
  if (MEMORY_SEGMENTER) {
    // Segmenter 的返回是可迭代对象（没有 .length），转数组再按下标遍历
    const segs = Array.from(MEMORY_SEGMENTER.segment(src))
    for (const s of segs) {
      if (!s.isWordLike) {
        continue
      }
      const w = s.segment.toLowerCase()
      if (w.length >= 2 && !MEMORY_STOP_WORDS[w]) {
        words.push(w)
      }
    }
  } else {
    const parts = src
      .toLowerCase()
      .split(/[\s，。！？；：、,.!?;:\-_/（）()【】[\]「」『』"“”·]+/)
    for (const w of parts) {
      if (w.length >= 2 && !MEMORY_STOP_WORDS[w]) {
        words.push(w)
      }
    }
  }
  return words
}

/**
 * src[i] 处的 [ 是不是「疑似 memory 标签开头」：与 emotion/affection 同款——
 * [ 后允许空格，其后要么到结尾（流式刚吐出一个 [），要么是 memory 的前缀
 * （流式写一半：[m / [mem / [memor…），要么以 memory 开头。别的 [ 不算。
 */
function looksLikeMemoryBracket(src: string, i: number): boolean {
  let j = i + 1
  while (j < src.length && (src[j] === ' ' || src[j] === '\t')) {
    j++
  }
  const rest = src.slice(j).toLowerCase()
  return 'memory'.indexOf(rest) === 0 || rest.indexOf('memory') === 0
}

/**
 * 标签体解析：「save|名字|内容」/「del|名字」。
 *   - 动作词走别名表，折算到 save/del；
 *   - 全角 ｜ 折半角后只在头两个分隔符处切：content 里允许再出现 |（拼回去）；
 *   - 名字为空、save 缺内容、动作词不认识 → 返回 null（整条判非法）。
 */
function parseMemoryTagBody(raw: unknown): MemoryAction | null {
  const body = String(raw == null ? '' : raw).replace(/｜/g, '|')
  const parts = body.split('|')
  const word = String(parts[0] || '').trim().toLowerCase()
  let action = ''
  for (const key in MEMORY_ACTION_ALIASES) {
    if (MEMORY_ACTION_ALIASES[key].includes(word)) {
      action = key
      break
    }
  }
  if (!action) {
    return null
  }
  const name = String(parts.length > 1 ? parts[1] : '').trim()
  if (!name) {
    return null
  }
  if (action === 'save') {
    // 头两个分隔符切动作词和名字，剩下的（可能含 |）全是内容
    const content = parts.slice(2).join('|').trim()
    if (!content) {
      return null
    }
    return { action: 'save', name: name, content: content }
  }
  return { action: 'del', name: name, content: '' }
}

/**
 * 从文本里解析记忆暗号并剥掉标签，返回 { actions, cleaned }。
 * 规则与 extractAffection 同构：
 *   - 多个闭合暗号全部按出现顺序收集（save/del 是命令，不是取最后一个值的标量）；
 *   - 非法暗号（名字空 / save 缺内容 / 动作词不认识）只剥标签、不产生动作；
 *   - 流式半截暗号（[memory:save| / ［memory：）从该 [ 到结尾剥掉，不影响
 *     前面已闭合暗号的收集（与 affection 0.6.0 口径一致）；
 *   - 暗号独占一行时整行清掉；行内只剔标签本身；
 *   - 尾部不 trim（流式前缀对账依赖原样长度）。
 */
export function extractMemoryActions(
  text: unknown
): { actions: MemoryAction[]; cleaned: string } {
  const src = String(text == null ? '' : text)
  if (!src) {
    return { actions: [], cleaned: '' }
  }

  // 1) 找最后一个「疑似暗号开头」的 [ 或 ［：其后连 ] 都没有就是半截暗号
  let unclosedAt = -1
  for (let i = src.indexOf('['); i >= 0; i = src.indexOf('[', i + 1)) {
    if (looksLikeMemoryBracket(src, i)) {
      unclosedAt = i
    }
  }
  for (let i = src.indexOf('［'); i >= 0; i = src.indexOf('［', i + 1)) {
    if (looksLikeMemoryBracket(src, i)) {
      unclosedAt = i
    }
  }
  const hasUnclosed =
    unclosedAt >= 0 && src.indexOf(']', unclosedAt) < 0 && src.indexOf('］', unclosedAt) < 0
  const working = hasUnclosed ? src.slice(0, unclosedAt) : src

  // 2) 逐行剥闭合暗号：独占一行整行丢，行内只剔标签
  const lines = working.split('\n')
  const kept: string[] = []
  const actions: MemoryAction[] = []
  let seen = false // 出现过闭合标签（决定 cleaned 走清洗结果）
  for (const line of lines) {
    if (!line.includes('[') && !line.includes('［')) {
      kept.push(line)
      continue
    }
    const stripped = line.replace(MEMORY_TAG_RE, (_m, body: string) => {
      seen = true
      const act = parseMemoryTagBody(body)
      if (act) {
        actions.push(act) // 非法暗号只剥不计
      }
      return ''
    })
    if (stripped !== line) {
      if (stripped.trim()) {
        kept.push(stripped.replace(/[ \t]+$/, ''))
      }
    } else {
      kept.push(line)
    }
  }

  if (!seen) {
    return { actions: [], cleaned: working.replace(/^\s+/, '') }
  }
  return { actions: actions, cleaned: kept.join('\n').replace(/^\s+/, '') }
}

/** 只剥暗号不留动作：存档/回合历史用，与 stripEmotionTags 同位 */
export function stripMemoryTags(text: unknown): string {
  return extractMemoryActions(text).cleaned
}

/**
 * 历史样例里保留记忆暗号时的内容截断长度（v0.2.3）：
 * 上下文里给模型看「我上一轮真写过 [memory:save|…]」比任何规则都管用，但一条记忆
 * 内容最长 200 字，原样回灌三轮回膨胀上千字。截到 32 字 + 省略号：结构完整、
 * 内容够识别，模型不会照抄被截断的内容（它只学格式）。
 */
export const MEMORY_HISTORY_CONTENT_MAX = 32

/**
 * 压缩记忆暗号为「可回灌上下文」的短样例（v0.2.3）：
 * - save：[memory:save|名字|截断内容…]（名字不截，内容超过 max 截断加省略号）；
 * - del 原样保留（本来就短）；
 * - 非法暗号原样保留（与 extract 口径一致：非法只剥不计，这里不替模型改错）。
 * 注意：这是「给模型看的历史样例」口径，入库与显示仍走完整的 extract/strip。
 */
export function compactMemoryTags(text: unknown, contentMax = MEMORY_HISTORY_CONTENT_MAX): string {
  const src = String(text == null ? '' : text)
  if (!src) {
    return ''
  }
  const limit = Number.isFinite(Number(contentMax)) && Number(contentMax) > 8
    ? Math.floor(Number(contentMax))
    : MEMORY_HISTORY_CONTENT_MAX
  return src.replace(MEMORY_TAG_RE, (match, body: string) => {
    const act = parseMemoryTagBody(body)
    if (!act) {
      return match
    }
    if (act.action === 'del') {
      return '[memory:del|' + act.name + ']'
    }
    const content = act.content.length > limit ? act.content.slice(0, limit) + '…' : act.content
    return '[memory:save|' + act.name + '|' + content + ']'
  })
}

/* ------------------------------------------------------------------ 打分与归一 */

/**
 * 记忆条目的打分（WebTool-DeepSeek 量纲原样移植）：
 *   类型底分（设定300/偏好200/事件80）+ 置顶 +1000
 *   + 频次 min(80, log1p(accessCount)*18)
 *   + 新鲜度 max(0, 60 - 距 lastAccessedAt 天数*2)（缺 lastAccessedAt 退 createdAt）
 *   - 归档 10000（负分等于不选，同时让归档条目在淘汰时优先出局）
 */
export function memoryScore(item: unknown, now?: number): number {
  const it = (item && typeof item === 'object' ? item : {}) as Partial<MemoryItem>
  const nowN = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  const base = MEMORY_TYPE_BASE[it.type as string] || 0
  let score = base + (it.pinned ? 1000 : 0)
  const ac = Number(it.accessCount)
  const uses = Number.isFinite(ac) && ac > 0 ? ac : 0
  score += Math.min(80, Math.log1p(uses) * 18)
  const last =
    Number(it.lastAccessedAt) > 0
      ? Number(it.lastAccessedAt)
      : Number(it.createdAt) > 0
        ? Number(it.createdAt)
        : 0
  if (last > 0) {
    const days = Math.max(0, (nowN - last) / 86400000)
    score += Math.max(0, 60 - days * 2)
  }
  if (it.archived) {
    score -= 10000
  }
  return score
}

/** 记忆类型归一：不在三键白名单里的值返回空串（调用方决定兜底） */
export function normalizeMemoryType(type: unknown): MemoryType | '' {
  const t = String(type == null ? '' : type).trim()
  return (MEMORY_TYPES as readonly string[]).includes(t) ? (t as MemoryType) : ''
}

/* --- 人物标签（1.0.0-preview.1）------------------------------------------
   约定：记忆的名字/内容里用 @人物名 标注涉及的角色（模型按协议写，用户
   也可在管理界面编辑时手动补 tags 数组）。标签只是管理侧的归类视图（按标签
   筛选、按人物聚合），不参与注入权重——注入仍走 类型底分+置顶+访问频次+
   新鲜度+关键词。自动提取的 @词与手动 tags 求并集，手动在前。 */
export const MEMORY_TAG_MAX_LEN = 20
export const MEMORY_TAG_MAX = 8

/** 标签清洗：去首尾空白与前置 @/＠/#/＃，非空截到 20 字；非法输入回空串 */
export function sanitizeMemoryTag(raw: unknown): string {
  let s = String(raw == null ? '' : raw).trim()
  if (!s) {
    return ''
  }
  s = s.replace(/^[@＠#＃]+/, '').trim()
  if (!s) {
    return ''
  }
  return s.slice(0, MEMORY_TAG_MAX_LEN)
}

/** 从条目的 name+content 里抽 @人物名（中日韩文字/字母/数字/·・_，1~20字），
    去重保序，最多 8 个；非法输入回空数组 */
function extractMemoryTags(item: unknown): string[] {
  const it = (item && typeof item === 'object' ? item : {}) as Partial<MemoryItem>
  const text = String(it.name || '') + '\n' + String(it.content || '')
  const re = /[@＠]([A-Za-z0-9\u4e00-\u9fff\u3040-\u30ff\u31f0-\u31ff\uac00-\ud7af·・_]{1,20})/g
  const out: string[] = []
  const seen: Record<string, boolean> = {}
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const tag = sanitizeMemoryTag(m[1])
    if (tag && !seen[tag]) {
      seen[tag] = true
      out.push(tag)
    }
    if (out.length >= MEMORY_TAG_MAX) {
      break
    }
  }
  return out
}

/** 条目的人物标签全集：手动 tags（清洗、保序、去重）∪ 自动 @词，去重保序 */
export function memoryTagsOf(item: unknown): string[] {
  const it = (item && typeof item === 'object' ? item : {}) as Partial<MemoryItem>
  const out: string[] = []
  const seen: Record<string, boolean> = {}
  const manual = Array.isArray(it.tags) ? it.tags : []
  for (const raw of manual) {
    const t1 = sanitizeMemoryTag(raw)
    if (t1 && !seen[t1]) {
      seen[t1] = true
      out.push(t1)
    }
  }
  const auto = extractMemoryTags(it)
  for (const t of auto) {
    if (!seen[t]) {
      seen[t] = true
      out.push(t)
    }
  }
  return out
}

/** state 包装对象的轻量归一：非法输入回空库，绝不抛错 */
export function memoryNormalizeState(state: unknown): MemoryState {
  const src = state && typeof state === 'object' ? state : {}
  const rawItems = Array.isArray((src as MemoryState).items) ? (src as MemoryState).items : []
  const items: MemoryItem[] = []
  for (let i = 0; i < rawItems.length && items.length < MEMORY_MAX; i++) {
    const it = rawItems[i]
    if (!it || typeof it !== 'object' || Array.isArray(it)) {
      continue
    }
    items.push(it as MemoryItem)
  }
  const rawNextId = Number((src as MemoryState).nextId)
  // nextId 必须大于现有最大 id，否则导入/旧数据会造成 id 冲突（applyMemoryActions 覆盖错条目）
  const maxId = items.reduce((max, item) => {
    const id = Number((item as MemoryItem).id)
    return Number.isFinite(id) && id > max ? Math.floor(id) : max
  }, 0)
  const nextId = Math.max(
    Number.isFinite(rawNextId) && rawNextId > 0 ? Math.floor(rawNextId) : 1,
    maxId + 1
  )
  return {
    version: MEMORY_SCHEMA_VERSION,
    nextId,
    items: items
  }
}

/**
 * 记忆库版本迁移入口（v1.2.1）：读存储前必须过这里，不能直接 memoryNormalizeState。
 * - 无 version：旧数据，按 v1 迁移；
 * - v1：当前格式；
 * - 更高版本：保留能识别的字段并给出 warning（上层展示存储错误），不做静默降级写回。
 * 以后加 v2：在这里加 `case 2`（v1→v2 迁移函数），并 bump MEMORY_SCHEMA_VERSION。
 */
export const memoryMigrateState = (raw: unknown): MemoryMigration => {
  const version = raw && typeof raw === 'object' ? Number((raw as { version?: unknown }).version) : null
  if (version === null || !Number.isFinite(version)) {
    return { state: memoryNormalizeState(raw), fromVersion: null, migrated: true }
  }
  switch (version) {
    case MEMORY_SCHEMA_VERSION:
      return { state: memoryNormalizeState(raw), fromVersion: version, migrated: false }
    case 0:
      return { state: memoryNormalizeState(raw), fromVersion: 0, migrated: true }
    default:
      return {
        state: memoryNormalizeState(raw),
        fromVersion: version,
        migrated: false,
        warning: `记忆库版本 ${version} 高于当前支持的 ${MEMORY_SCHEMA_VERSION}，已按兼容模式载入`,
      }
  }
}

/** 按 trim 后的精确名字找条目（同名=更新的匹配口径） */
function findMemoryByName(items: MemoryItem[], name: string): MemoryItem | null {
  for (const item of items) {
    if (String(item.name || '').trim() === name) {
      return item
    }
  }
  return null
}

/**
 * 超上限时淘汰一条腾位置：先淘汰「已归档」里最旧的非置顶（按 updatedAt，
 * 缺则 createdAt），再淘汰「未归档」里分数最低的非置顶。全部置顶返回 false
 * （调用方拒绝本次保存）。
 */
function evictOneMemory(items: MemoryItem[], now: number): boolean {
  let idx = -1
  let best = Infinity
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (it.pinned || !it.archived) {
      continue
    }
    const at =
      Number(it.updatedAt) > 0 ? Number(it.updatedAt) : Number(it.createdAt) > 0 ? Number(it.createdAt) : 0
    if (at < best) {
      best = at
      idx = i
    }
  }
  if (idx >= 0) {
    items.splice(idx, 1)
    return true
  }
  best = Infinity
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (it.pinned) {
      continue
    }
    const s = memoryScore(it, now)
    if (s < best) {
      best = s
      idx = i
    }
  }
  if (idx >= 0) {
    items.splice(idx, 1)
    return true
  }
  return false
}

/**
 * 结算记忆暗号：返回新 state，不改入参。
 *   save：名字 trim 后查重，同名=更新（覆盖 content、updatedAt=now、
 *         accessCount 保留、archived 复位 false；带 char/type 新值也更新；
 *         src/userEdited 不动——模型更新用户手动建的条目不改来源标记）；
 *         不存在则新增（id 取 nextId++，全套时间戳/accessCount 按规格初始化，
 *         src 固定 'model'）。
 *   del：删除所有同名（trim 后精确匹配），没找到静默忽略。
 *   超上限 MEMORY_MAX：先淘汰已归档最旧的非置顶，再淘汰未归档分数最低的
 *         非置顶；全置顶则拒绝本次保存（静默跳过）。
 *   名字/内容超长截断到上限；动作对象可带 char/type（结算时补充）。
 */
export function applyMemoryActions(
  state: unknown,
  actions: unknown,
  now?: number
): MemoryState {
  const nowN = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  const st = memoryNormalizeState(state)
  const items: MemoryItem[] = []
  for (const item of st.items) {
    items.push({ ...item }) // 逐条浅拷贝，绝不改入参
  }
  const acts = Array.isArray(actions) ? (actions as MemoryAction[]) : []
  for (const raw of acts) {
    const act = raw && typeof raw === 'object' ? raw : null
    if (!act) {
      continue
    }
    const name = String(act.name == null ? '' : act.name)
      .trim()
      .slice(0, MEMORY_NAME_MAX)
    if (!name) {
      continue
    }
    if (act.action === 'save') {
      const content = String(act.content == null ? '' : act.content)
        .trim()
        .slice(0, MEMORY_CONTENT_MAX)
      if (!content) {
        continue
      }
      // 「@通用」标记（1.0.0-preview.4）：名字/内容带它 = 跨故事通用记忆，
      // 归到空 char（通用域），优先级高于调用方传入的 char
      const isGlobalMark = extractMemoryTags({ name: name, content: content }).includes('通用')
      const existing = findMemoryByName(items, name)
      if (existing) {
        existing.content = content
        existing.updatedAt = nowN
        existing.archived = false
        if (isGlobalMark) {
          existing.char = ''
        }
        // 域属于出生地（1.0.0-preview.4）：同名更新不拿环境值 act.char 覆盖
        // 已有域（否则通用记忆会被别的角色顺手改成自己的域）；改域走
        // 管理界面编辑或内容里的 @通用 标记
        const type = normalizeMemoryType(act.type)
        if (type) {
          existing.type = type
        }
      } else {
        if (items.length >= MEMORY_MAX) {
          if (!evictOneMemory(items, nowN)) {
            continue // 全置顶：拒绝保存
          }
        }
        items.push({
          id: st.nextId++,
          char: isGlobalMark
            ? ''
            : act.char === undefined || act.char === null
              ? ''
              : String(act.char).trim().slice(0, MEMORY_NAME_MAX),
          name: name,
          content: content,
          type: normalizeMemoryType(act.type) || MEMORY_TYPE_FALLBACK,
          tags: [], // 手动人物标签只在管理界面编辑时写入；@词在读取侧动态提取
          src: 'model', // 来源标记（1.0.0-preview.5）：暗号存的=模型自己记的；管理界面新增=manual
          pinned: false,
          archived: false,
          createdAt: nowN,
          updatedAt: nowN,
          accessCount: 0,
          lastAccessedAt: nowN
        })
      }
    } else if (act.action === 'del') {
      for (let i = items.length - 1; i >= 0; i--) {
        if (String(items[i].name || '').trim() === name) {
          items.splice(i, 1)
        }
      }
    }
  }
  return { version: 1, nextId: st.nextId, items: items }
}

/* ------------------------------------------------------------------ 注入选择 */

export type SelectMemoriesOptions = {
  /** 关键词加分的本轮用户原文 */
  userText?: string
  /** 注入预算（字）；缺省回 MEMORY_BUDGET_DEFAULT */
  budget?: number
  now?: number
  /** 分域（1.0.0-preview.4）：传当前角色名时只装「本域 + 通用」；缺省/空串=不分域 */
  scope?: string
}

/**
 * 注入选择器：从记忆库里挑出预算内的一小批。
 * 每条总分 = memoryScore + 关键词分（userText 分词后，命中名字 +20、
 * 命中内容 +5，子串匹配）；每条开销 = name.length + content.length + 8。
 * 两阶段装填（WebTool 结构）：Phase1 按 设定40%/偏好30%/事件30% 切预算，
 * 层内按总分降序装填，层内剩余预算溢出给下一层；Phase2 还有剩则从全局
 * 剩余候选继续装填（同 WebTool：不按层、逐个尝试装到装不下为止）。
 * 归档条目不参与；返回 { selected, usedIds }，selected 按总分降序。
 */
export function selectMemories(
  items: unknown,
  opts?: SelectMemoriesOptions
): { selected: MemoryItem[]; usedIds: number[] } {
  const o = opts || {}
  const nowN = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now()
  const budgetRaw = Number(o.budget)
  const budget = Number.isFinite(budgetRaw) && budgetRaw >= 0 ? budgetRaw : MEMORY_BUDGET_DEFAULT
  const src = Array.isArray(items) ? (items as MemoryItem[]) : []
  const words = memoryKeywords(o.userText)
  const kw: Record<string, boolean> = {}
  for (const w of words) {
    kw[w] = true
  }

  const candidates: { item: MemoryItem; score: number; cost: number }[] = []
  // 分域（1.0.0-preview.4）：opts.scope 传当前角色名时只装「本域 + 通用」——
  // 通用 = char 为空，或条目标签（含手动 tags 与自动 @词）带「通用」；
  // scope 缺省/空串 = 不分域、全部可见（旧行为，旧调用与测试不受影响）
  const curScope = String(o.scope == null ? '' : o.scope).trim()
  for (const it of src) {
    if (!it || typeof it !== 'object' || it.archived) {
      continue // 归档不注入
    }
    if (curScope) {
      const isGlobal =
        String(it.char || '').trim() === '' || memoryTagsOf(it).includes('通用')
      if (!isGlobal && String(it.char || '').trim() !== curScope) {
        continue // 别的域：不装
      }
    }
    const name = String(it.name || '')
    const content = String(it.content || '')
    let keyword = 0
    const nameLower = name.toLowerCase()
    const contentLower = content.toLowerCase()
    for (const w in kw) {
      if (nameLower.indexOf(w) >= 0) {
        keyword += 20
      }
      if (contentLower.indexOf(w) >= 0) {
        keyword += 5
      }
    }
    candidates.push({
      item: it,
      score: memoryScore(it, nowN) + keyword,
      cost: name.length + content.length + MEMORY_LINE_OVERHEAD
    })
  }
  if (!candidates.length) {
    return { selected: [], usedIds: [] }
  }

  // 分层：类型不在三键里的归入「事件」层兜底（保证这类数据仍可能被选中）
  const byLayer: Record<string, typeof candidates> = { '设定': [], '偏好': [], '事件': [] }
  for (const cand of candidates) {
    const layer =
      MEMORY_LAYER_RATIOS[cand.item.type] !== undefined ? cand.item.type : MEMORY_TYPE_FALLBACK
    byLayer[layer].push(cand)
  }
  for (const layer in byLayer) {
    byLayer[layer].sort((a, b) => b.score - a.score)
  }
  const masterSorted = candidates.slice().sort((a, b) => b.score - a.score)

  const picked: typeof candidates = []
  const pickedIds: Record<number, boolean> = {}
  function tryAdd(cand: (typeof candidates)[number], remaining: number): number {
    const id = cand.item.id
    if (id !== undefined && id !== null && pickedIds[id]) {
      return remaining
    }
    // 同 WebTool：一条都没装下时第一条无条件入场（避免空注入），之后必须装得下
    if (picked.length > 0 && remaining - cand.cost < 0) {
      return remaining
    }
    picked.push(cand)
    if (id !== undefined && id !== null) {
      pickedIds[id] = true
    }
    return remaining - cand.cost
  }

  // Phase 1：分层装填，层内装不下的预算溢出给下一层
  let overflow = 0
  for (const layer of MEMORY_LAYER_ORDER) {
    let remaining = Math.floor(budget * MEMORY_LAYER_RATIOS[layer]) + overflow
    overflow = 0
    const group = byLayer[layer]
    for (let g = 0; g < group.length; g++) {
      const next = tryAdd(group[g], remaining)
      if (next === remaining) {
        break // 装不下了（同 WebTool：层内按分降序，停）
      }
      remaining = next
    }
    overflow = Math.max(0, remaining)
  }

  // Phase 2：还有剩则从全局剩余候选继续装（逐个尝试，同 WebTool 不 break）
  if (overflow > 0) {
    for (let m = 0; m < masterSorted.length; m++) {
      overflow = tryAdd(masterSorted[m], overflow)
    }
  }

  // 输出按总分降序（装填顺序是层优先，注入展示按分数来）
  const out = picked.slice().sort((a, b) => b.score - a.score)
  const selected: MemoryItem[] = []
  const usedIds: number[] = []
  for (const cand of out) {
    selected.push(cand.item)
    if (cand.item.id !== undefined && cand.item.id !== null) {
      usedIds.push(cand.item.id)
    }
  }
  return { selected: selected, usedIds: usedIds }
}

/* ------------------------------------------------------------------ 归档/触摸 */

/**
 * 归档过期「事件」：type='事件' 且非置顶未归档、距 lastAccessedAt
 * （缺则 createdAt）超过 MEMORY_EVENT_STALE_DAYS 天 → archived=true。
 * 返回 { state, changed }，不改入参。
 */
export function archiveStaleMemories(
  state: unknown,
  now?: number
): { state: MemoryState; changed: number } {
  const nowN = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  const st = memoryNormalizeState(state)
  let changed = 0
  const items: MemoryItem[] = []
  for (const raw of st.items) {
    const item = { ...raw }
    if (item.type === '事件' && !item.pinned && !item.archived) {
      const last =
        Number(item.lastAccessedAt) > 0
          ? Number(item.lastAccessedAt)
          : Number(item.createdAt) > 0
            ? Number(item.createdAt)
            : 0
      if (last > 0 && (nowN - last) / 86400000 > MEMORY_EVENT_STALE_DAYS) {
        item.archived = true
        changed++
      }
    }
    items.push(item)
  }
  return { state: { version: 1, nextId: st.nextId, items: items }, changed: changed }
}

/**
 * 访问回写：ids 里命中的条目 accessCount++、lastAccessedAt=now。
 * ids 支持数组或单个 id；返回新 state，不改入参。
 */
export function touchMemories(state: unknown, ids: unknown, now?: number): MemoryState {
  const nowN = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  const st = memoryNormalizeState(state)
  const raw = Array.isArray(ids) ? ids : [ids]
  const set: Record<string, boolean> = {}
  for (const id of raw) {
    const key = String(id == null ? '' : id)
    if (key) {
      set[key] = true
    }
  }
  const items: MemoryItem[] = []
  for (const oldItem of st.items) {
    const item = { ...oldItem }
    const key = String(item.id === undefined || item.id === null ? '' : item.id)
    if (key && set[key]) {
      const ac = Number(item.accessCount)
      item.accessCount = (Number.isFinite(ac) && ac > 0 ? ac : 0) + 1
      item.lastAccessedAt = nowN
    }
    items.push(item)
  }
  return { version: 1, nextId: st.nextId, items: items }
}

/* ------------------------------------------------------------------ 注入文本 */

/**
 * 把选中的记忆拼成注入块。空列表返回空串（调用方跳过注入，不留空壳标题）。
 * 输出形如：
 *   【长期记忆】以下是角色理应记得的跨对话记忆：
 *   - [设定] 角色名不吃辣：设定正文……
 *   - [偏好] 称呼：……
 * 名字/内容里的换行压成空格，保证一行一条（多行会破坏逐条格式）。
 */
export function memoryPrompt(selected: unknown): string {
  const list = Array.isArray(selected) ? selected : []
  const lines: string[] = []
  for (const raw of list) {
    const it = raw && typeof raw === 'object' ? (raw as Partial<MemoryItem>) : null
    if (!it) {
      continue
    }
    const name = String(it.name || '')
      .replace(/\s*\n+\s*/g, ' ')
      .trim()
    const content = String(it.content || '')
      .replace(/\s*\n+\s*/g, ' ')
      .trim()
    if (!name && !content) {
      continue
    }
    const type = normalizeMemoryType(it.type) || MEMORY_TYPE_FALLBACK
    lines.push('- [' + type + '] ' + (name || content) + (name && content ? '：' + content : ''))
  }
  if (!lines.length) {
    return ''
  }
  return '【长期记忆】以下是角色理应记得的跨对话记忆：\n' + lines.join('\n')
}

/**
 * 写给模型的记忆暗号协议块（自锁修复后的语义：协议块始终注入，记忆库为空时
 * 也要让模型学会 [memory:save] 暗号，否则库存永远空）。
 * v0.2.3「非 DeepSeek 模型死活不写记忆暗号」专项加固：
 *   - 定性先行：明说是「程序解析的控制指令」而不是可选演出内容，并给出位置
 *     （独占一行、好感度标签之前）——弱模型对「控制指令」的遵循度明显高于「建议」；
 *   - 每轮自检句：把「要不要记」从被动等待改成每轮主动自问（用户实测模型整轮
 *     想不起记忆功能，问题不是不知道格式，而是压根没把这一项当必做）；
 *   - 格式只在示例里给实值（不吃香菜），字段说明写在括号外——0.7.5 教训：「当前值」
 *     这类占位词被原样抄进过标签，所以明确禁止抄「名字」「内容」；
 *   - [memo] 强制记录、@人物名 / @通用 跨故事、四类值得记的时机、同名=更新 全保留。
 * 改动此文本必须同步 promptOverrides.ts 的 LEGACY_DEFAULT_PROMPTS（旧默认迁移表），
 * 否则用户旧版「原样保存过的旧默认」会把新文本顶掉。
 */
export const MEMORY_PROTOCOL_PROMPT =
  '【长期记忆协议】你有跨对话的长期记忆库。以下是给程序解析的控制指令，不是台词：暗号必须独占一行、' +
  '放在好感度标签之前，不解释、不复述、不混进台词或（）动作。\n' +
  '新增/更新：[memory:save|名字|内容]，如 [memory:save|不吃香菜|你说过不吃香菜]；' +
  '删除：[memory:del|名字]。\n' +
  '每轮发送前自检一次：这一轮有没有值得跨对话记住的事？有就写一条，别因为「这轮很平淡」跳过。\n' +
  '强制：用户消息里出现 [memo]（全角 ［memo］ 也算）时，本条回复必须输出一条 memory:save，' +
  '不用判断值不值得记。\n' +
  '值得记：关系里程碑（告白、决裂、重大转折）、用户补充的设定与偏好、用户说「记住」时；' +
  '一次性台词、临时心情、场景细节不存。\n' +
  '涉及具体人物在内容末尾 @人物名（可多个）；用户本人、换故事仍成立的加 @通用。\n' +
  '同名再存=更新，不再成立用删除；名字和内容写实际内容，不写「名字」「内容」占位词。'

/** 协议块读取入口（保持与 affectionPrompt 同款调用面） */
export function memoryProtocolPrompt(): string {
  return MEMORY_PROTOCOL_PROMPT
}
