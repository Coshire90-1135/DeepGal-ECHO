/**
 * Galgame 协议层：表情差分与好感度的标签解析、system prompt 组装。
 * 协议文本与老插件（D:\DSHf\Galgame）逐字一致，模型侧无感切换；
 * 解析函数从插件 engine.js 移植——插件版要处理流式半截标签，
 * DeepGal-E.C.H.O. 驱动层每次都从全文重推导，这里保留同等行为即可。
 * 记忆（[memory:]/[memo]）为老插件 preview.5 全量移植：纯函数层在
 * memory.ts / memoryStore.ts，这里负责把注入块拼进 system prompt 末尾、
 * 并在 sanitizeGalText 里剥标签 + 收集暗号动作。
 */
import { EMOTION_KEYS, EMOTION_LEGACY_KEYS, type Persona } from '../persona/types.js'
import { extractMemoryActions, stripMemoMarkers, type MemoryAction } from './memory.js'
import { fillPrompt, resolvePrompt } from '../promptOverrides.js'

/* ------------------------------------------------------------------ 表情协议 */

/**
 * 表情协议公共规则（v0.2.x 精简强化版）。
 * 用户实测各大模型都「死活不写」标签——问题不是不知道格式，而是没把「这次也必须写」
 * 当硬约束。所以这里只留三件事：标签是程序指令、漏写作废、无论多短都必须写；
 * 排布细节交给 COMPLIANCE 压轴清单，避免多处重复把整个 prompt 撑长。
 */
export const EMOTION_PROMPT_RULES =
  '【表情协议】每条回复开头第一行必须是表情标签：[emotion:键]。\n' +
  '这是给程序解析的控制指令，不是演出内容——漏写本轮演出作废，无法切换立绘。\n' +
  '即使只有一句话、情绪没变、剧情平淡，也必须写；情绪中途变化就再写一行切换。\n' +
  '一行一个，不解释、不写进对白。'

/** 表情协议结尾说明（键表之后）；v0.1.13 起可在监控台单独修改 */
export const EMOTION_PROMPT_TAIL =
  '只用上面的键（含自定义差分），键名照抄，不自造。'

/** 内置键表行（键表是生成数据，不开放编辑；监控台预览里能看到完整结果） */
const emotionKeysLine = (): string =>
  '可用键：' + (EMOTION_KEYS as string[]).join('|') + '。'

/** 无自定义差分时的内置表情协议（未应用覆盖，供监控台展示默认值语义）。
 *  各段之间补换行：31 个键接在规则后同一行会把规则末尾挤没，分行后模型更容易看出
 *  「哪段是硬性要求、哪段是键表、哪段是用法」 */
export const EMOTION_PROMPT =
  EMOTION_PROMPT_RULES + '\n' + emotionKeysLine() + '\n' + EMOTION_PROMPT_TAIL

/**
 * 表情标签（v0.2.x 解析容错）：半角方括号 / 全角方头括号、中英文冒号都认，
 * 关键词支持 emotion / 表情。只认「关键词 + 冒号」开头——正文里的动作行（她微笑）、
 * 普通【微笑】不会被误当标签剥掉。
 */
const EMOTION_TAG_RE = /[\[【][ \t]*(?:emotion|表情)[ \t]*[:：][ \t]*([^\]】\n]+?)[ \t]*[\]】]/gi

/**
 * 旧英文键与中文键统一折算成规范键；其余原样返回——自定义差分键也认
 * （舞台只对配了图的键真的换图，没图的键自然回落到普通立绘）。
 */
const normalizeEmotionKey = (raw: string): string | null => {
  const key = raw.trim().toLowerCase()
  if (Object.hasOwn(EMOTION_LEGACY_KEYS, key)) {
    return EMOTION_LEGACY_KEYS[key]
  }
  const original = raw.trim()
  return original || null
}

/**
 * 从文本剥离 [emotion:键] 标签并返回出现过的规范键（按出现顺序去重）。
 * 标签独占一行时整行清掉；行内标签只剔标签本身。
 */
export const extractEmotion = (text: string): { text: string; emotions: string[] } => {
  const src = String(text ?? '')
  if (!src) {
    return { text: '', emotions: [] }
  }
  const emotions: string[] = []
  const lines: string[] = []
  for (const line of src.split('\n')) {
    // 全角【emotion:…】行没有半角 [，也要进标签处理分支（v0.2.x 容错），
    // 否则整行原样留下、白名单外的字符会漏进正文
    if (!line.includes('[') && !line.includes('【')) {
      lines.push(line)
      continue
    }
    const stripped = line.replace(EMOTION_TAG_RE, (_match, raw: string) => {
      const key = normalizeEmotionKey(raw)
      if (key && !emotions.includes(key)) {
        emotions.push(key)
      }
      return ''
    })
    if (stripped !== line && !stripped.trim()) {
      continue // 独占一行整行清掉
    }
    lines.push(stripped.replace(/[ \t]+$/, ''))
  }
  return { text: lines.join('\n').replace(/^\n+/, ''), emotions }
}

/* ------------------------------------------------------------------ 好感度协议 */

export const AFFECTION_MIN = -100
export const AFFECTION_DELTA_MAX = 15
export const AFFECTION_DELTA_MIN = -15

/**
 * 好感度标签正则（v0.2.0 增量制；v0.2.x 容错）：捕获组 1 = 冒号分隔符（空串=无冒号），
 * 捕获组 2 = 标签体。冒号是新旧格式的判据（见 parseAffectionValue）——
 *   旧绝对值格式：[affection:+N|C] / [affection:C]（有冒号，C=模型自报当前值）
 *   新增量格式：[affection+N] / [好感度+N] / [affection-N]（无冒号，只报增量）
 * v0.2.x：全角方头括号【affection+2】也认（模型偶尔会改用【】）。
 */
const AFFECTION_TAG_RE =
  /[\[【][ \t]*(?:affection|好感度)[ \t]*([:：]?)[ \t]*([^\]】\n]*?)[ \t]*[\]】]/gi

/**
 * 好感度括号行（v0.2.x 容错）：模型偶尔把标签写成独占一行的（好感度+2）／（好感度：+2）。
 * 只认「整行只有一对全/半角括号 + affection/好感度 开头」——正文动作行里顺带提到的
 * 「（她好感度+2）」不会被吃掉。命中后先改写成标准方括号标签，后续解析与剥标签共用一套逻辑。
 */
const AFFECTION_PAREN_LINE_RE =
  /^[ \t]*[（(][ \t]*(?:affection|好感度)[ \t]*([:：]?)[ \t]*([^）)\n]*?)[ \t]*[）)][ \t]*$/gm

/** 把独占一行的括号好感度改写成标准标签（行结构不变，逐行剥标签照常收敛）；无括号原样返回 */
const canonicalizeAffectionParenLines = (text: string): string => {
  if (!text.includes('（') && !text.includes('(')) {
    return text
  }
  return text.replace(
    AFFECTION_PAREN_LINE_RE,
    (_match, sep: string, raw: string) => `[affection${sep}${raw}]`
  )
}

const normalizeAffectionRaw = (raw: string): string =>
  String(raw ?? '')
    .replace(/＋/g, '+')
    .replace(/－/g, '-')
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，,。．；;：:]+$/, '')
    .trim()

/**
 * 值解析（v0.2.0 增量制 + v0.2.x 冒号启发式）：
 * - 有竖线 N|C：旧绝对值格式 → { delta:N, current:C }（容忍「当前值」占位词残留）
 * - 有冒号的无符号裸数字（如 [affection:5]）：旧协议要求报当前值 C，但模型实际更常把
 *   增量写成冒号格式，旧实现一律按 C 读出 current=5 → 好感度从初始值直接跳到 5（bug 4）。
 *   启发式：|N| ≤ AFFECTION_DELTA_MAX(15) 视为增量（初始值 +5），|N| > 15 视为旧绝对值
 *   C（[affection:50] 校准到 50）。阈值取增量上限，正好是「可能被当增量」的最大字面量。
 * - 其余（带 +/-，无论有无冒号；无冒号裸数字兜底同此）：报增量 → { delta:±N, current:null }
 * 失败返回 null（只剥不计值）。
 */
const parseAffectionValue = (
  raw: string,
  hasColon: boolean
): { delta: number; current: number | null } | null => {
  const s = normalizeAffectionRaw(raw)
  if (!s) {
    return null
  }
  const m = /^([+-]?\d{1,9})(?:[|｜](?:(?:当前值|当前|现值|c|cur(?:rent)?)[:：=]?)?([+-]?\d{1,9}))?$/i.exec(s)
  if (!m) {
    return null
  }
  let d = Number(m[1])
  if (!Number.isFinite(d)) {
    return null
  }
  let current: number | null = null
  if (m[2] !== undefined) {
    // 旧格式 N|C：竖线后是模型自报的当前值 C
    const c = Number(m[2])
    if (Number.isFinite(c)) {
      current = Math.round(c)
    }
    d = Math.min(AFFECTION_DELTA_MAX, Math.max(AFFECTION_DELTA_MIN, d))
  } else if (hasColon && /^[0-9]/.test(s) && Math.abs(d) > AFFECTION_DELTA_MAX) {
    // 有冒号的无符号大数字：按旧协议「报当前值 C」读（[affection:50] → 当前值 50）
    current = Math.round(d)
    d = 0
  } else {
    // 其余一律按增量：带符号的（[affection:+2] / [affection:-3]）与冒号裸数字 |N|≤15
    // 都按 delta 累计，当前值由系统自己维护——消除模型报错当前值导致的曲线跳变
    d = Math.min(AFFECTION_DELTA_MAX, Math.max(AFFECTION_DELTA_MIN, d))
  }
  return { delta: d, current }
}

/**
 * 只读解析：从文本里取最后一个好感度标签换算出的绝对值（不剥不改动）。
 * 好感度曲线的历史回退用——v0.1.11 盖戳修复前的旧消息没落 galAffection 字段，
 * 但标签原文还在库里，现解析即可让旧会话的曲线立刻有真值（取不到返回 null）。
 * v0.2.0 增量制：base 传入曲线走到该消息前的累计值（computeCurve 的 carry），
 * 新增量格式按 base+delta 推出绝对值；旧格式仍直接取 C。base 不传时新增量
 * 标签推不出绝对值，只对旧格式 C 生效（保持旧调用点行为不变）。
 */
export const affectionFromText = (text: string, base?: number): number | null => {
  // 括号行先归一成标准标签，后面只处理一种格式（舞台曲线回退也要认这些变体）
  const src = canonicalizeAffectionParenLines(String(text ?? ''))
  if (!src) {
    return null
  }
  let current: number | null = null
  src.replace(AFFECTION_TAG_RE, (_match: string, sep: string, raw: string) => {
    const value = parseAffectionValue(raw, !!sep)
    if (value && value.current !== null) {
      current = value.current
    } else if (value && typeof base === 'number' && Number.isFinite(base)) {
      current = Math.max(AFFECTION_MIN, Math.round(base) + value.delta)
    }
    return _match
  })
  return current
}

/**
 * 剥掉好感度标签并结算：多个闭合标签取最后一个合法值；
 * 半截标签（流式中）从该 [ 起剥掉，不影响前面已闭合标签的结算。
 * 半截判定同时覆盖新旧格式：[ 后是 affection/好感度 的前缀即算疑似开头
 * （[affection+2 流式到一半也命中），无需为增量格式加规则。
 */
export const extractAffection = (
  text: string
): { text: string; delta: number; found: boolean; current: number | null } => {
  // 括号行先归一成标准标签：半截标签判定与逐行剥离都只处理方括号一种形态
  const src = canonicalizeAffectionParenLines(String(text ?? ''))
  if (!src) {
    return { text: '', delta: 0, found: false, current: null }
  }
  // 半截标签：最后一个疑似标签开头的 [ 后面没有 ]
  let unclosedAt = -1
  for (let i = src.indexOf('['); i >= 0; i = src.indexOf('[', i + 1)) {
    const rest = src.slice(i + 1).toLowerCase().replace(/^[ \t]*/, '')
    const keys = ['affection', '好感度']
    if (!rest || keys.some((key) => key.startsWith(rest) || rest.startsWith(key))) {
      unclosedAt = i
    }
  }
  const working =
    unclosedAt >= 0 && src.indexOf(']', unclosedAt) < 0 ? src.slice(0, unclosedAt) : src

  const lines: string[] = []
  let delta = 0
  let current: number | null = null
  let seen = false
  let found = false
  for (const line of working.split('\n')) {
    // 全角【affection:…】行没有半角 [，也要进标签处理分支（v0.2.x 容错）
    if (!line.includes('[') && !line.includes('【')) {
      lines.push(line)
      continue
    }
    const stripped = line.replace(AFFECTION_TAG_RE, (_match, sep: string, raw: string) => {
      seen = true
      const value = parseAffectionValue(raw, !!sep)
      if (value) {
        found = true
        delta = value.delta
        current = value.current
      }
      return ''
    })
    if (stripped !== line && !stripped.trim()) {
      continue
    }
    lines.push(stripped.replace(/[ \t]+$/, ''))
  }
  if (!seen) {
    return { text: working.replace(/^\s+/, ''), delta: 0, found: false, current: null }
  }
  return { text: lines.join('\n').replace(/^\s+/, ''), delta, found, current }
}

export const applyAffectionDelta = (current: number, delta: number): number => {
  const base = Number.isFinite(current) ? current : 0
  const d = Math.min(AFFECTION_DELTA_MAX, Math.max(AFFECTION_DELTA_MIN, Number(delta) || 0))
  const value = base + d
  return Math.max(AFFECTION_MIN, value)
}

export const affectionBand = (value: number): 'hate' | 'cold' | 'neutral' | 'warm' | 'love' | 'max' => {
  const v = Number.isFinite(value) ? value : 0
  if (v >= 100) {
    return 'max'
  }
  if (v >= 70) {
    return 'love'
  }
  if (v >= 30) {
    return 'warm'
  }
  if (v >= -30) {
    return 'neutral'
  }
  if (v >= -70) {
    return 'cold'
  }
  return 'hate'
}

const AFFECTION_BAND_TONE: Record<string, string> = {
  hate: '极度反感与防备，话里带刺、拒人千里',
  cold: '冷淡疏离，话少而硬，明显保持距离',
  neutral: '普通相识的平和语气，礼貌而有分寸',
  warm: '亲近友好，语气柔软，愿意主动分享',
  love: '深情眷恋，语气亲昵，毫不掩饰在意',
  max: '爱意已越过寻常的界限满溢出来，珍视到毫无保留，言行间尽是独占的温柔与坚定',
}

/**
 * 好感度协议模板（v0.2.0 增量制；v0.2.x 精简强化，可在监控台修改）。
 * 可用占位符：{{current}} {{initial}} {{band}} {{tone}} {{floor}} {{deltaMin}} {{deltaMax}}。
 * 模型只报增量 [affection+X]（可正可负，中文「好感度+X」等价认），不再自报当前值——
 * 当前值由系统累计，彻底消除「模型报错 C 导致曲线跳变」的来源。
 * 用户实测模型经常整条不写好感度标签，所以「这是程序指令不是台词」「多短都必须写」
 * 这两句是刻意保留的强硬表述，别再精简掉。
 */
export const AFFECTION_PROMPT_TEMPLATE =
  '【好感度协议】当前好感度：{{current}}（初始 {{initial}}，下限 {{floor}}）。\n' +
  '硬性输出：回复最后一行必须且只能是一个好感度标签 [affection+X]（如 [affection+2]），[好感度+X] 等价。' +
  '这是给程序结算的数值指令，不是台词：即使只有一句话、情绪没变、剧情平淡，也必须写；' +
  '漏写本轮好感度无法记录、演出作废。\n' +
  'X 取 {{deltaMin}}~{{deltaMax}} 整数（可正可负，无变化写 0）；只报增量，不写当前值、冒号或竖线。\n' +
  '分寸：日常 ±1~4，明显推进或受挫 ±5~10；触碰底线才更低，改变关系才更高。\n' +
  '|X|≥5 时先用 [memory:save|名字|内容] 记下这一刻。\n' +
  '当前区间「{{band}}」：{{tone}}。安全边界：低好感只疏离冷淡、不伤害；高好感更亲近，不改设定与安全规则。'

/** 好感度协议提示词：模板填当前值/初始值/区间语气 */
export const affectionPrompt = (initial: number, current: number): string => {
  const i = Number.isFinite(Number(initial)) ? Math.round(Number(initial)) : 0
  const c = Number.isFinite(Number(current)) ? Math.round(Number(current)) : 0
  const band = affectionBand(c)
  const tone = AFFECTION_BAND_TONE[band] ?? ''
  return fillPrompt(resolvePrompt('affection', AFFECTION_PROMPT_TEMPLATE), {
    current: c,
    initial: i,
    band,
    tone,
    floor: AFFECTION_MIN,
    deltaMin: AFFECTION_DELTA_MIN,
    deltaMax: AFFECTION_DELTA_MAX,
  })
}

/**
 * 组装表情协议：固定键表照列（词表完整），角色配了自定义差分时逐键点名，
 * 「情况说明」原样写进协议，引导模型在对应剧情里用这张差分。
 */
export const emotionPromptFor = (persona: Persona): string => {
  const rules = resolvePrompt('emotionRules', EMOTION_PROMPT_RULES)
  const tail = resolvePrompt('emotionTail', EMOTION_PROMPT_TAIL)
  const custom = Object.keys(persona.emotions).filter(
    (key) => !(EMOTION_KEYS as string[]).includes(key)
  )
  if (!custom.length) {
    return rules + '\n' + emotionKeysLine() + '\n' + tail
  }
  const lines = custom.map((key) => {
    const note = (persona.emotionNotes?.[key] ?? '').trim()
    return note ? `- ${key}：${note}` : `- ${key}`
  })
  return (
    rules +
    '\n' +
    emotionKeysLine() +
    '\n' +
    '本角色另配了以下自定义差分，剧情出现对应情况时优先使用：\n' +
    lines.join('\n') + '\n' +
    tail
  )
}

/* ------------------------------------------------------------------ system prompt 组装 */

/** DeepSeek 默认身份（未启用人设时，与原 demo 一致） */
export const DEFAULT_SYSTEM_PROMPT = '该助手为DeepSeek，由深度求索公司创造。'

/**
 * 格式硬性约定（v0.1.8 新增，v0.1.13 加固，v0.2.x 精简+示例化）：追加在协议块末尾。
 * 老版把「排布 / 必写 / 自检」分散成 6 条长清单，模型实际只记住前两条；现在压成
 * 5 条 + 一个**逐字示例**（示例优先：模型照抄结构比读规则稳），并把「自检」挪到
 * system prompt 最后一块 FORMAT_REMINDER 与每轮 user 末尾，避免同一句话出现三遍。
 */
export const COMPLIANCE_PROMPT =
  '【输出格式硬性约定】以下每条都是演出渲染的硬要求，违反即破坏演出：\n' +
  '1. 每条回复首行至少一个 [emotion:键]（每轮按当下情绪重新判断，别照抄上一轮）；最后一行必须且只能是 [affection+X]。\n' +
  '2. 逐字示例（照这个结构写）：\n[emotion:微笑]\n（她抬眼看你，指尖把杯沿转了半圈）\n你来得正好。\n[affection+2]\n' +
  '3. 标签是程序指令：不解释、不复述、不进引号；记忆暗号也独占一行、在好感度标签之前。\n' +
  '4. 动作神态用（）独占一行；对白不加引号与说话人前缀；每次只推进两三句就停。\n' +
  '5. 不输出旁白说明、表情解释、OOC 备注或「AI生成」类声明。'

/** 开场白块模板（{{greeting}} 会被替换成人设开场白） */
export const GREETING_BLOCK_TEMPLATE =
  '【开场白】剧情开始时你已说过下面这句话，不要重复输出，继续往下演：\n{{greeting}}'

/** 称呼块模板（{{name}} 会被替换成设置里的「你的称呼」） */
export const USER_NAME_BLOCK_TEMPLATE =
  '【称呼】用户希望被称呼为「{{name}}」，对话与剧情中都用这个称呼。'

/**
 * v1.1.0：生日块模板（角色生日当天注入）。占位符：{{name}} 角色名、{{userName}} 用户称呼。
 * 可在监控台覆盖（promptOverrides 键 birthdayRole）；默认文本放这里，resolvePrompt 模式。
 */
export const BIRTHDAY_ROLE_TEMPLATE =
  '【生日】今天是{{name}}的生日。请在今天的对话里自然带上这一点：心情更好、' +
  '可以自然期待{{userName}}的祝福，也可以主动提起今天是自己生日；不要生硬复述本条。'

/** v1.1.0：生日块组装（角色生日当天由调用方注入 buildSystemPrompt 的 extras.birthday） */
export const birthdayPromptFor = (name: string, userName?: string): string =>
  fillPrompt(resolvePrompt('birthdayRole', BIRTHDAY_ROLE_TEMPLATE), {
    name,
    userName: userName?.trim() ?? '',
  })

/**
 * v1.1.2：形象块模板（「你的形象」）。本轮上下文里真的带着首话立绘时注入——
 * 模型此前把对话里出现的图片一律当用户发来的内容：用户发自拍/修图时角色认不出自己，
 * 甚至把用户的图错当成自己的照片来演。可在监控台覆盖（promptOverrides 键 spriteNote）。
 */
export const SPRITE_SELF_NOTE_TEMPLATE =
  '【你的形象】本对话第一张图片是你本人的照片（你的外貌参考）。请始终把它当作你自己的样子来扮演：' +
  '外貌、自拍、他人镜头里的你都参考它；用户后续发来的图片都是用户发来的内容，与你的照片无关，' +
  '不要混淆，也不要在没人问的情况下复述或描述这张照片。'

/** v1.1.2：形象块组装（本轮上下文有立绘时由调用方注入 buildSystemPrompt 的 extras.spriteNote） */
export const spriteSelfNote = (): string => resolvePrompt('spriteNote', SPRITE_SELF_NOTE_TEMPLATE)

/**
 * 格式自检块：system prompt 的最后一块（末位近因），每次请求都在，同样贴在本轮
 * user 消息末尾（store.ts 的 appendGalFormatReminder）——离生成点最近的那句提醒。
 * 只问两个问题、不重复排布细节：模型漏标签缺的不是格式知识，而是「这次也必须写」。
 */
export const FORMAT_REMINDER =
  '【演出格式自检】发送前检查：有表情标签吗？最后一行是好感度标签吗？缺任何一项就补上再发；本提醒不要复述。'

/** 未启用好感度时的格式自检（只要表情标签） */
export const FORMAT_REMINDER_NO_AFFECTION =
  '【演出格式自检】发送前检查：有表情标签吗？缺了就补上再发；本提醒不要复述。'

/** 读生效的格式自检文本（监控台可改） */
export const buildFormatReminder = (affectionEnabled: boolean): string =>
  affectionEnabled
    ? resolvePrompt('formatReminder', FORMAT_REMINDER)
    : resolvePrompt('formatReminderNoAffection', FORMAT_REMINDER_NO_AFFECTION)

/**
 * 记忆自检块（v0.2.3，用户实测「非 DeepSeek 模型死活不写记忆暗号」的专项修复）：
 * 此前记忆协议只活在 system prompt 中段——模型（尤其弱模型）把 system 当背景板，
 * 真正拍板的是离生成点最近的提醒。表情/好感度早有 FORMAT_REMINDER 双通道
 * （system 末尾 + 每轮 user 末尾），记忆却只有一轮开头的一句长期记忆协议。现在平权：
 * - system prompt 最后一块追加本块（memoryProtocol 存在时才加）；
 * - 每轮最后一条 user 消息末尾同样追加（store.ts 的 appendMemoryReminder），
 *   这是模型真正会看的位置；
 * - 用户消息含 [memo] 时再追加一句「必须写」的强制行（MEMORY_MEMO_FORCED_LINE），
 *   把「[memo] ⇒ 必写」的承诺从系统提示搬到了本轮提问旁边。
 * 本文本可在监控台 → 提示词 →「记忆自检」单独改（promptOverrides 键 memoryReminder）。
 */
export const MEMORY_REMINDER =
  '【记忆自检】发送前自问：这一轮有没有值得跨对话记住的事（关系进展、用户的偏好/忌讳、用户说「记住」）？' +
  '有就另起一行写 [memory:save|名字|内容]，放在好感度标签之前；用户消息带 [memo] 时必须写一条，不许省；' +
  '没有可记的就不用写。本提醒不要复述。'

/**
 * [memo] 强制行：拼在记忆自检块之后（system 与每轮 user 都追加）。
 * 用「本条消息含」而不是「用户消息含」——贴在提问末尾时模型更容易对上号。
 */
export const MEMORY_MEMO_FORCED_LINE =
  '（本条消息含强制标记 [memo]：本轮必须输出一条 [memory:save|名字|内容]。）'

/** 组装记忆自检块：marker=true 时追加强制行（监控台可改基础文本） */
export const buildMemoryReminder = (hasMemoMarker: boolean): string => {
  const base = resolvePrompt('memoryReminder', MEMORY_REMINDER)
  return hasMemoMarker ? base + '\n' + MEMORY_MEMO_FORCED_LINE : base
}

/**
 * 组装 system prompt：
 * - 人设正文
 * - 开场白（已说过，并入上下文，避免模型复读）
 * - 表情协议（配了差分图或默认开启：协议随人设走）
 * - 好感度协议（按当前值动态生成）
 * - 格式硬性约定（压轴，帮指令遵循一般的模型守住格式）
 * - 长期记忆（老插件 preview.5 移植 + v0.1.11 自锁修复）：memoryProtocol
 *   （协议引导，教模型 [memory:save]/[memo] 暗号）由调用方**每回合**传入——
 *   它一旦跟着节奏走，非注入回合模型就不知道暗号是什么、库永远空（这正是
 *   老插件自锁修复要防的死锁）；memoryBlock（【长期记忆】选中清单）按
 *   首条/增量阈值节奏传入。两者都在 COMPLIANCE 之后、协议在前清单在后。
 *   挂在人设/角色域上——人设关闭时都不注入，与老插件 rpPrefix 语义一致。
 * - 称呼块（v0.1.x Splash「称呼」设置）：userName 非空时插一块【称呼】，位置在
 *   开场白之后、表情协议之前——先立人设与开场，再告诉模型怎么称呼用户，
 *   随后才是演出协议；空/纯空白不注入。同样挂人设域（无 persona 即无演出语境）。
 * - 生日块（v1.1.0）：角色生日（MM-DD）当天由调用方传入 extras.birthday
 *   （birthdayPromptFor 产出，isBirthdayToday 判定），插在称呼块之后、表情协议之前；
 *   空串/undefined 不注入。同样挂人设域。
 * - 形象块（v1.1.2）：本轮上下文真的带着首话立绘（内联图片或 Files 附件）时由调用方
 *   传入 extras.spriteNote（spriteSelfNote 产出），插在生日块之后、表情协议之前——
 *   告诉模型那张图是自己的照片、别把用户后续发来的图混进来；空/undefined 不注入。
 * - 当前时间块（v0.1.12）：所有供应商共用，放在最末尾。聊天协议里的
 *   latest_reminder 只有 DeepSeek 官方端点认，OpenAI 兼容路线会被剥掉；
 *   不显式注入的话模型只能按训练截止日理解「最新」，联网搜索会一直搜到旧闻。
 * - 联网检索块：本轮开了搜索才注入，明确「先检索再回答 / 对照今天判新旧」。
 */
export type SystemPromptExtras = {
  /** 用户希望被称呼的名字 */
  userName?: string
  /** v1.1.0：生日块（birthdayPromptFor 产出）：角色生日当天由调用方传入，插在称呼块之后、表情协议之前 */
  birthday?: string
  /** v1.1.2：形象块（spriteSelfNote 产出）：本轮上下文有立绘时由调用方传入，插在生日块之后、表情协议之前 */
  spriteNote?: string
  /** 真实本地时间块（createCurrentTimeBlock 产出） */
  currentTime?: string
  /** 本轮开启联网检索时的硬性检索指令（buildSearchPrompt 产出） */
  search?: string
  /** 生图协议块（测试版）：生图渠道启用时由调用方传入，挂人设协议区 */
  imageProtocol?: string
}

export const buildSystemPrompt = (
  persona: Persona | undefined,
  affectionValue: number,
  memoryBlock?: string,
  memoryProtocol?: string,
  extras: SystemPromptExtras = {}
): string => {
  const blocks: string[] = []
  if (!persona) {
    blocks.push(resolvePrompt('defaultIdentity', DEFAULT_SYSTEM_PROMPT))
  } else {
    blocks.push(
      persona.prompt.trim() || resolvePrompt('personaFallback', DEFAULT_PERSONA_FALLBACK)
    )
    if (persona.greeting.trim()) {
      blocks.push(
        fillPrompt(resolvePrompt('greetingBlock', GREETING_BLOCK_TEMPLATE), {
          greeting: persona.greeting.trim(),
        })
      )
    }
    const callName = extras.userName?.trim()
    if (callName) {
      blocks.push(fillPrompt(resolvePrompt('userNameBlock', USER_NAME_BLOCK_TEMPLATE), { name: callName }))
    }
    // v1.1.0：生日块（角色生日当天）：插在称呼块之后、表情协议之前——先立称呼再报喜，
    // 随后才是演出协议；空串/undefined 不注入
    if (extras.birthday && extras.birthday.trim()) {
      blocks.push(extras.birthday.trim())
    }
    // v1.1.2：形象块（你的形象）：本轮上下文真的带着立绘时才注入（调用方判定）——
    // 防止模型把用户发来的图片当成自己的照片；空串/undefined 不注入
    if (extras.spriteNote && extras.spriteNote.trim()) {
      blocks.push(extras.spriteNote.trim())
    }
    blocks.push(emotionPromptFor(persona))
    if (persona.affectionEnabled) {
      blocks.push(affectionPrompt(persona.affectionInitial, affectionValue))
    }
    blocks.push(resolvePrompt('compliance', COMPLIANCE_PROMPT))
    // 记忆协议块：调用方每回合传（开关开启即传），undefined 不追加
    if (memoryProtocol && memoryProtocol.trim()) {
      blocks.push(memoryProtocol)
    }
    // 记忆清单块：注入节奏（首条/增量阈值）由调用方控制，空串/undefined 不追加
    if (memoryBlock && memoryBlock.trim()) {
      blocks.push(memoryBlock)
    }
    // 生图协议块（测试版）：生图渠道启用时调用方传入，挂在演出协议区末尾——
    // 先教演出格式再教生图扩展，标签输出位置（回复末尾）紧挨好感度/记忆暗号
    if (extras.imageProtocol && extras.imageProtocol.trim()) {
      blocks.push(extras.imageProtocol)
    }
  }
  // 时间与检索指令压在最末尾（末位近因）：模型对「今天」的判断和本轮检索行为
  // 优先于前面的人设与格式约定，但不会改写它们
  if (extras.currentTime && extras.currentTime.trim()) {
    blocks.push(extras.currentTime.trim())
  }
  if (extras.search && extras.search.trim()) {
    blocks.push(extras.search.trim())
  }
  // v0.1.13：格式自检永远是最后一块——时间/检索块插进来之后，模型最容易忘标签
  // 的地方就是整段 system prompt 的结尾；这里用最短的一句话把两个必出标签顶回来
  if (persona) {
    blocks.push(buildFormatReminder(!!persona.affectionEnabled))
    // v0.2.3：记忆自检紧随其后（仍在最末）。表情/好感度都有「system 末尾 + 每轮
    // user 末尾」双通道，记忆此前只有中段的长期记忆协议——弱模型整轮想不起要记，
    // 这是「非 DeepSeek 模型不写 [memory:save]」的主要近因缺口。协议块本身已在
    // 协议区（调用方传入），这里只补一句最短的行为提醒，不重复格式细节。
    if (memoryProtocol && memoryProtocol.trim()) {
      blocks.push(buildMemoryReminder(false))
    }
  }
  return blocks.join('\n\n')
}

export const DEFAULT_PERSONA_FALLBACK =
  '（接下来进入角色扮演：你扮演剧中角色与我对话，按视觉小说的节奏说话——' +
  '每次只说两三句就停下分段，动作和神态用（）单独一行；' +
  '不要输出“本回答由AI生成”之类的说明。）'

/** 一次性完成全文清洗：剥表情/好感度/记忆暗号标签，产出台前净文本 + 收集结果。
 *  记忆暗号（[memory:save|名字|内容] / [memory:del|名字]）与老插件 stripMemorySafe
 *  同口径剥离，收集到的动作由调用方在回合结束时结算入库。
 *  [memo] 用户强制标记同样不进台前（v0.2.4 用户要求「所有模式都不要看到 memo」）：
 *  剥完暗号再过 stripMemoMarkers，请求侧识别仍读消息原文，语义不受影响。
 *  生图标签（测试版）：完整标签对一并剥掉——历史正文重发前不把标记块灌回上下文
 *  （模型看过自己的标签样例容易整段复读）；流式半截不动，缺块的完整对由
 *  settleGalImage 的触发分支决定去留，这里的剥离只是历史重发的兜底口径。 */
export const sanitizeGalText = (
  text: string
): {
  text: string
  emotions: string[]
  affection: { delta: number; current: number | null; found: boolean }
  memory: { actions: MemoryAction[] }
} => {
  // 生图标签先剥再提取：affection/memory 暗号误写进 picture 标签体时不该生效
  // （此前先结算后剥离，数值与正文来源脱节）；记忆注入计数也随之不含生图提示词字数
  const cleanedSource = stripCompleteGalImageTags(text)
  const emotion = extractEmotion(cleanedSource)
  const affection = extractAffection(emotion.text)
  const memory = extractMemoryActions(affection.text)
  return {
    text: stripMemoMarkers(memory.cleaned),
    emotions: emotion.emotions,
    affection: { delta: affection.delta, current: affection.current, found: affection.found },
    memory: { actions: memory.actions },
  }
}


/* ------------------------------------------------------------------ 生图协议（测试版） */

/**
 * 生图协议（测试版）：模型在回复文本里输出两个相邻标记块，一前一后——
 * [picture_prompt]场景描述[/picture_prompt][picture_drawing]绘画提示词[/picture_drawing]。
 * 两块都齐才在回合收尾时触发生图；少一块整段不触发、标签原样保留在文本里
 * （让用户看出来模型写错了）。触发时两块内容拼接（picture_prompt 在前、
 * picture_drawing 在后，用「, 」连接——场景语义在前、画面细节在后，
 * 逗号是各家生图模型提示词的常规分隔符）后再追加人设「立绘描述」一起发给生图 API。
 */
export const GAL_IMAGE_PROMPT_OPEN = '[picture_prompt]'
export const GAL_IMAGE_PROMPT_CLOSE = '[/picture_prompt]'
export const GAL_IMAGE_DRAWING_OPEN = '[picture_drawing]'
export const GAL_IMAGE_DRAWING_CLOSE = '[/picture_drawing]'

/** 完整标签对（开标签…闭标签）；标签体允许换行，大小写不敏感 */
const GAL_IMAGE_PROMPT_PAIR_RE =
  /\[[ \t]*picture_prompt[ \t]*\]([\s\S]*?)\[[ \t]*\/picture_prompt[ \t]*\]/gi
const GAL_IMAGE_DRAWING_PAIR_RE =
  /\[[ \t]*picture_drawing[ \t]*\]([\s\S]*?)\[[ \t]*\/picture_drawing[ \t]*\]/gi

/** 流式半截标签：[ 后跟 picture（或其任意前缀）都算疑似开头，不挑闭合 */
const GAL_IMAGE_PARTIAL_OPEN_RE = /\[[ \t]*(\/?)[ \t]*(pi(?:c(?:t(?:u(?:r(?:e)?)?)?)?)?[_\w]*)/gi

/**
 * 只剥完整标签对（不动半截）：供触发前的请求 prompt 提取、结算后的入库剔除、
 * 以及两块齐全时的显示过滤共用。独占行的标签整行清掉，行内标签只剔标签块本身。
 * 注意 pair 正则的标签体允许换行（[\s\S]*?），先全文替换再逐行清理——直接逐行
 * 处理永远匹配不上跨行的标签块（审计实证：多行块剥不掉，标签原文泄漏进台词）。
 */
export const stripCompleteGalImageTags = (text: string): string => {
  const src = String(text ?? '')
  if (!src) {
    return ''
  }
  // 跨行标签对先全文替换，替换体用等量换行占位保持行结构，下方逐行清理照常收敛
  const keepLineBreaks = (matched: string) => '\n'.repeat((matched.match(/\n/g) ?? []).length)
  const flattened = src
    .replace(GAL_IMAGE_PROMPT_PAIR_RE, keepLineBreaks)
    .replace(GAL_IMAGE_DRAWING_PAIR_RE, keepLineBreaks)
  const lines: string[] = []
  for (const line of flattened.split('\n')) {
    const stripped = line
      .replace(GAL_IMAGE_PROMPT_PAIR_RE, '')
      .replace(GAL_IMAGE_DRAWING_PAIR_RE, '')
    if (stripped !== line && !stripped.trim()) {
      continue // 独占一行整行清掉
    }
    lines.push(stripped.replace(/[ \t]+$/, ''))
  }
  return lines.join('\n').replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n')
}

/**
 * 找流式半截标签的尾巴起点：最后一个没有闭合的 picture 标签开头（含流式半截词，
 * 如 `[picture_d`），从它到文本结尾都还没定型，显示时一并隐藏。
 * 没有未闭合的标签返回 -1。
 */
export const findGalImageTailAt = (text: string): number => {
  const src = String(text ?? '')
  let tail = -1
  const lower = src.toLowerCase()
  GAL_IMAGE_PARTIAL_OPEN_RE.lastIndex = 0
  for (const match of src.matchAll(GAL_IMAGE_PARTIAL_OPEN_RE)) {
    const at = match.index ?? -1
    const closer = match[1] === '/'
    const keyword = (match[2] ?? '').toLowerCase()
    if (closer) {
      continue // 闭标签（含半截）不自己开尾巴：它的开标签若没闭合早已是尾巴
    }
    if (keyword === 'picture_prompt') {
      // 闭判用带空格容错的正则（[/picture_prompt] 前可能带空格），不用字符串 includes
      if (!/\[[ \t]*\/picture_prompt/i.test(lower.slice(at))) {
        tail = at
      }
    } else if (keyword === 'picture_drawing') {
      if (!/\[[ \t]*\/picture_drawing/i.test(lower.slice(at))) {
        tail = at
      }
    } else if ('picture_prompt'.startsWith(keyword) || 'picture_drawing'.startsWith(keyword)) {
      // 半截词（[pic、[picture_ …）：还没定型，一律当尾巴。判据限定为「生图标签的
      // 前缀」——此前 [pi 起头的任意方括号词（如 [pick it up]）都会误伤正文整段隐藏
      tail = at
    }
  }
  return tail
}

/** 文本里两类完整标签对是否都出现（触发生图的判据：两块缺一不可）。
 *  全局正则的 test 有 lastIndex 状态，调用前后都归零，避免跨调用漏判 */
export const hasBothGalImagePairs = (text: string): boolean => {
  GAL_IMAGE_PROMPT_PAIR_RE.lastIndex = 0
  const prompt = GAL_IMAGE_PROMPT_PAIR_RE.test(text)
  GAL_IMAGE_PROMPT_PAIR_RE.lastIndex = 0
  GAL_IMAGE_DRAWING_PAIR_RE.lastIndex = 0
  const drawing = GAL_IMAGE_DRAWING_PAIR_RE.test(text)
  GAL_IMAGE_DRAWING_PAIR_RE.lastIndex = 0
  return prompt && drawing
}

/**
 * 全角协议标签的显示兜底（v0.2.x 解析容错配套）。
 * 解析层已认 【emotion:微笑】/【好感度+2】 这些全角变体，但舞台 vendor 的
 * extractEmotion/extractAffection 只认半角方括号——不在这里剥掉的话，模型一改用全角
 * 括号，标签原文就会露在立绘台词里。只剥「关键词 + 冒号/符号」开头的全角协议标签，
 * 正文里的普通【】不动。
 */
const FULLWIDTH_PROTOCOL_TAG_RE =
  /【[ \t]*(?:emotion|表情|affection|好感度)[ \t]*[:：+＋]?[^】\n]*】/gi

const stripFullWidthProtocolTags = (text: string): string => {
  if (!text.includes('【')) {
    return text
  }
  const lines: string[] = []
  for (const line of text.split('\n')) {
    const stripped = line.replace(FULLWIDTH_PROTOCOL_TAG_RE, '')
    if (stripped !== line && !stripped.trim()) {
      continue // 整行只有标签：整行清掉，不留空洞
    }
    lines.push(stripped.replace(/[ \t]+$/, ''))
  }
  return lines.join('\n')
}

/**
 * 显示过滤（流式不闪标签）：剥完整标签对；流式期间再隐藏未闭合的尾巴。
 * 结算后（streaming=false）只有两块齐全才剥——缺一块不过滤、原样显示，
 * 让用户看出模型没按协议写；两块齐全却没触发只可能出现在生图渠道关闭的
 * 场景（协议没注入），剥掉也比把原始标签糊在正文里好。
 * v0.2.x：全角协议标签先剥（舞台/显示层的 vendor 不认这些变体）。
 */
export const hideGalImageTagsForDisplay = (text: string, streaming: boolean): string => {
  const src = stripFullWidthProtocolTags(String(text ?? ''))
  if (!src || !src.includes('[')) {
    return src
  }
  if (streaming) {
    const tail = findGalImageTailAt(src)
    const working = tail >= 0 ? src.slice(0, tail) : src
    return stripCompleteGalImageTags(working)
  }
  return hasBothGalImagePairs(src) ? stripCompleteGalImageTags(src) : src
}

/**
 * 触发生图：从回复全文提取两个标记块的内容。两块都齐才返回——
 * prompt/drawing 为剥好标签体的原文（trim 过），cleaned 为剥掉全部完整标签对
 * 后的净文本（入库替换原文用）。缺任一块返回 null（整段不触发）。
 */
export const extractGalImageRequest = (
  text: string
): { prompt: string; drawing: string; cleaned: string } | null => {
  const first = extractGalImageRequests(text)[0]
  if (!first) {
    return null
  }
  return { ...first, cleaned: stripCompleteGalImageTags(String(text ?? '')) }
}

/**
 * 触发生图（多对版）：按出现顺序 zip 全部完整标签对——同一回复纪念多个场景时
 * 每对各生一张（此前只取第一对，strip 会把后续对剥掉，内容静默蒸发）。
 * 两块不齐的尾巴不参与；两块都齐但内容全空的对也跳过。
 */
export const extractGalImageRequests = (text: string): { prompt: string; drawing: string }[] => {
  const src = String(text ?? '')
  // 全局正则 matchAll 会克隆正则不污染 lastIndex；别的调用方用 exec/test，用前仍各自归零
  const prompts = Array.from(src.matchAll(GAL_IMAGE_PROMPT_PAIR_RE))
  const drawings = Array.from(src.matchAll(GAL_IMAGE_DRAWING_PAIR_RE))
  const count = Math.min(prompts.length, drawings.length)
  const requests: { prompt: string; drawing: string }[] = []
  for (let i = 0; i < count; i += 1) {
    const prompt = (prompts[i]?.[1] ?? '').trim()
    const drawing = (drawings[i]?.[1] ?? '').trim()
    if (prompt || drawing) {
      requests.push({ prompt, drawing })
    }
  }
  return requests
}

/**
 * 生图协议提示词（测试版，监控台可改）：教模型在回复末尾输出两个相邻标记块。
 * 两块缺一不可；绘画提示词写具体画面描述；平时不输出。人物外貌（立绘描述）
 * 由客户端自动拼进 prompt，协议里不教措辞，只提示一句让模型别自己写外貌。
 */
export const GAL_IMAGE_PROTOCOL_PROMPT =
  '【生图协议（测试版）】遇到值得纪念的场景（剧情里程碑、重要事件）时，在回复末尾输出两个相邻的标记块：\n' +
  '[picture_prompt]这里用一两句话说明是什么场景[/picture_prompt][picture_drawing]这里写绘画提示词[/picture_drawing]\n' +
  '两个标记块必须相邻且缺一不可，只写其中任何一个都算格式失败。\n' +
  '绘画提示词用具体的画面描述：场景环境 + 人物动作神态 + 光线氛围，' +
  '人物外貌不用写（系统会自动附加角色外貌描述，你只需写场景与动作）。\n' +
  '标记块不是台词，不解释、不复述；平时普通对话不要输出，值得纪念的时刻才用。'

/** 生图协议块读取入口（与 memoryProtocolPrompt 同款调用面，覆盖为空回内置默认） */
export const galImageProtocolPrompt = (): string =>
  resolvePrompt('galImageProtocol', GAL_IMAGE_PROTOCOL_PROMPT)

/* ------------------------------------------------------------------ 语音清洗（v0.1.8） */

/**
 * 朗读/TTS 前的标签清洗：剥掉全部协议括号标签，动作旁白（……）保留一起念。
 * 标签全集（现在 + 未来）按「通用括号标签」一条规则枚举覆盖，不再逐个加白名单：
 * - 表情差分：[emotion:键]（含自定义差分键、全半角冒号）
 * - 好感度：[affection:+N|C] / [affection+N] / [好感度:…] / [好感度+N]（新旧格式）
 * - 记忆协议（未来移植）：[memo]…[/memo] / [memory:…]
 * - 演出扩展预留：[scene:…]/[bgm:…]/[time:…]/[choice:…]/[style:…] 等任意
 *   [词] / [词:值] / [词+值] / [/词] 形式（词 = 拉丁或中文开头的标识符）
 * 不剥：markdown 链接 [文字](url)（后面紧跟 "("）、纯数字下标 [1]、正文里的
 * 普通全角【】方头括号。
 * v0.2.x：解析层认的全角协议变体（【emotion:微笑】/【好感度+2】）在朗读前单独剥——
 * 只剥关键词开头的全角标签，正文里的【】不会误伤。
 */
const SPEECH_TAG_RE =
  /\[\/?[ \t]*[a-zA-Z\u4e00-\u9fff][\w\u4e00-\u9fff·-]*(?:[ \t]*[:：+＋][^\]\n]*)?\](?!\()/g

const SPEECH_FULLWIDTH_TAG_RE =
  /【[ \t]*(?:emotion|表情|affection|好感度)[ \t]*[:：+＋]?[^】\n]*】/gi

export const stripTagsForSpeech = (text: string): string => {
  if (!text) {
    return ''
  }
  return text
    .replace(SPEECH_FULLWIDTH_TAG_RE, '')
    .replace(SPEECH_TAG_RE, '')
    // 剥标签留下的行内连续空格压成一格；整行只剩空白的行删掉（标签独占行
    // 不留空洞）；三连以上空行收敛成一段。注意不能写作 ^\s+\n——\s 含换行，
    // 会把段与段之间的空行一起吞掉
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+\n/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
