/**
 * 生图工具（generate_image）的提示词与触发标记（v1.2.2）。
 *
 * 与 protocol.ts 的标签方言（[picture_prompt]/[picture_drawing]）并列：
 * - 工具方言：聊天模型输出 tool_calls，客户端执行生图，再把文字结果回传模型；
 * - 标签方言：保留给不支持 tools 的供应商/中转站，也是运行时兜底。
 *
 * 两种方言共用同一段「画风约定」，但绝不把标签格式教学塞进工具模式——
 * 两套格式同时教，模型会精神分裂，且会绕过工具直接吐标签。
 */
import type { ClientToolDefinition } from '../api/types.js'
import type { Persona } from '../persona/types.js'

/**
 * 用户主动触发画图：按钮插入，也可手写；发送前剥掉，只在本回合生效。
 *
 * 参考图是「每轮开关」而不是无条件上传：默认 [draw_pic] 不带参考图，
 * 只有用户在 PIC 模式里打开参考图（或手写 [draw_pic_ref] / [draw_pic:ref]）
 * 才把本条附件/角色立绘送给生图模型。部分生图模型不支持图片输入，
 * 默认关掉才能避免每次点画图都先吃一个 400。
 */
export const DRAW_PIC_MARKER = '[draw_pic]'
export const DRAW_PIC_REF_MARKER = '[draw_pic_ref]'
const DRAW_PIC_RE = /\[[ \t]*draw_pic(?:[ \t]*:[ \t]*(?:ref|reference)|_ref)?[ \t]*\]/gi
const DRAW_PIC_REF_RE = /(?:ref|reference)/i

/** 把现有画图标记统一切成带/不带参考图的版本（输入区开关实时改文本用） */
export const setDrawPicMarkerReference = (text: string, withReference: boolean): string =>
  String(text ?? '').replace(DRAW_PIC_RE, withReference ? DRAW_PIC_REF_MARKER : DRAW_PIC_MARKER)

/** 从用户输入里检出 [draw_pic] 并剥掉；返回净文本、是否请求作画、是否要参考图 */
export const extractDrawPicMarker = (
  text: string
): { text: string; requested: boolean; withReference: boolean } => {
  const source = String(text ?? '')
  const markers = source.match(DRAW_PIC_RE) ?? []
  DRAW_PIC_RE.lastIndex = 0
  const requested = markers.length > 0
  if (!requested) {
    return { text: source, requested: false, withReference: false }
  }
  return {
    text: source.replace(DRAW_PIC_RE, '').replace(/[ \t]+$/gm, '').trim(),
    requested: true,
    withReference: markers.some((marker) => DRAW_PIC_REF_RE.test(marker)),
  }
}

/**
 * 工具模式的系统提示（v1.2.3 重写）。
 *
 * 用户反馈「发送给模型的 prompt 根本不包含怎么工具调用」——旧版只写了一句
 * 「调用 generate_image」，既没教模型什么时候调用，也没告诉它 prompt 参数
 * 要自己写什么。这里把「何时调用 / 自己写画面 prompt / 不写标签 / 成功后
 * 不要复述」一次讲清；工具定义本身再给参数 schema。
 */
export const GAL_IMAGE_TOOL_PROMPT =
  '【生图工具】你可以调用 generate_image 工具为当前场景生成插画。\n' +
  '何时调用：用户明确要求画图时必须调用；允许自主生图时，遇到值得纪念的场景也可以主动调用。一次回复通常只画一张，不要重复调用。\n' +
  'prompt 必须由你自己写：根据当前剧情、角色设定和最近对话，写出完整的画面描述——场景环境、人物动作与神态、镜头构图、光线氛围、画面风格。' +
  '不要只复述用户原话，不要写台词，不要输出任何画面标记块，也不要用文字假装图片已经生成。\n' +
  '人物一致性：仅在用户打开参考图开关时，传 emotion_key 才会让客户端附加对应差分立绘；开关关闭时 emotion_key 不生效，请在 prompt 里写清角色外貌。' +
  '如果画面主体是用户上传的图，不要传 emotion_key。\n' +
  '调用成功后不要在正文里描述图片、不要再次调用工具；用角色口吻自然收尾。工具失败时简短说明没画成，不要连续重试。'

/** 工具模式的一句话近因提醒（贴在系统提示末尾，防弱模型忘掉） */
export const GAL_IMAGE_TOOL_NOTE =
  '【生图提醒】用户明确要求画图时，必须先调用 generate_image 工具；只口头答应算格式失败。'

/** 用户强制画图（[draw_pic]）时的工具模式硬指令 */
export const GAL_IMAGE_FORCED_TOOL_NOTE =
  '【用户本轮明确要求画图】先调用 generate_image 生成当前场景，再写角色收尾；不要只用文字答应，也不要输出标签。'

/** 标签模式被用户强制要求作画时的追加指令（现有标签协议之外） */
export const GAL_IMAGE_FORCED_TAG_NOTE =
  '【用户明确要求作画】本轮必须在回复末尾输出完整的 [picture_prompt]…[/picture_prompt][picture_drawing]…[/picture_drawing] 标记块，两块缺一不可；不要只口头答应。'

/**
 * generate_image 工具定义。按当前人设动态生成：
 * - 有 emotion 差分才列 emotion_key，把「什么情况用哪张」写进 enum 描述；
 * - appearance 写进 description，模型不用猜角色长什么样；
 * - 没有任何差分时只保留 prompt 参数。
 */
export const buildImageToolDefinition = (persona: Persona): ClientToolDefinition => {
  const emotionKeys = Object.keys(persona.emotions)
  const notes = emotionKeys
    .map((key) => {
      const note = (persona.emotionNotes?.[key] ?? '').trim()
      return note ? `${key}=${note}` : key
    })
    .join('；')
  const appearance = (persona.appearance ?? '').trim()
  const description =
    `为当前剧情场景生成一张插画。prompt 由你根据当前场景自己撰写：场景环境、人物动作神态、镜头构图、光线氛围、画面风格；` +
    '不要只复述用户原话，不要写台词。' +
    (appearance ? `角色外貌参考（写进 prompt 可保持人物一致）：${appearance}。` : '') +
    (emotionKeys.length > 0
      ? `若想用角色差分立绘保持人物一致，可传 emotion_key：${notes}。` +
        '如果画面主体是用户上传的图，不要传 emotion_key。emotion_key 仅在用户打开参考图开关时生效。'
      : '') +
    '用户是否附带参考图由客户端的参考图开关决定；开关关闭时不会传图，按纯文本生图写 prompt。' +
    '不要重复生成同一场景；一次回复通常只画一张。'
  const properties: Record<string, unknown> = {
    prompt: {
      type: 'string',
      description: '插画画面描述：场景环境 + 人物动作神态 + 光线氛围 + 构图。不要写台词，不要解释。',
    },
  }
  if (emotionKeys.length > 0) {
    properties.emotion_key = {
      type: 'string',
      enum: emotionKeys,
      description: `角色差分键（可选）：${notes}。不传时系统按主立绘/纯文生图处理。`,
    }
  }
  return {
    name: 'generate_image',
    description,
    input_schema: {
      type: 'object',
      properties,
      required: ['prompt'],
    },
  }
}

/** 工具结果文案：告诉模型图已展示，别把图再描述一遍，也别重复调用 */
export const imageToolSuccessText = (count: number): string =>
  `${count > 1 ? `已生成 ${count} 张插画` : '插画已生成'}并展示给用户。` +
  '不要重复调用工具，也不要在正文里描述图片；用角色口吻说一两句收尾。' +
  '收尾回复仍按演出格式：首行 [emotion:键]，末行 [affection+X]（若协议要求）。'

export const imageToolErrorText = (reason: string): string =>
  `生图失败：${reason}。不要再次调用工具；用角色口吻向用户说明这次没画成，可以稍后再试。`

export const imageToolLimitText = (): string =>
  '本轮生图次数已达上限，图片已展示。不要再调用工具，直接用角色口吻回复用户。'
