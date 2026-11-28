/**
 * 演示供应商：不联网、不要 Key，本地按打字机节奏吐一段带表情/好感度标签的
 * Galgame 风格回复。用途：真机测试全流程、体验人设/立绘/好感度，以及自测。
 * 事件形状与 Anthropic 兼容流一致，store 下游零感知。
 */
import type { MessageStreamEvent } from '../types.js'
import type { TextRequest } from './types.js'

type Scene = { emotion: string; lines: string[]; delta: number }

const SCENES: Scene[] = [
  {
    emotion: '微笑',
    lines: [
      '（她放下手里的书，朝你这边偏了偏头）',
      '你来得正好——我刚泡了红茶，趁热喝一杯？',
      '（把茶杯轻轻推到你面前，热气袅袅升起）',
    ],
    delta: 2,
  },
  {
    emotion: '惊讶',
    lines: [
      '（窗帘被风掀起一角，她的肩膀微微一颤）',
      '咦……你刚才说什么？再说一遍好吗？',
      '（凑近了一些，眼睛亮晶晶地看着你）',
    ],
    delta: 3,
  },
  {
    emotion: '害羞',
    lines: [
      '（她慌忙别过脸去，耳朵尖悄悄红了）',
      '突、突然说这种话……会让人不知道怎么回答的。',
      '（手指绞着裙角，半天又偷偷瞄回来一眼）',
    ],
    delta: 5,
  },
  {
    emotion: '难过',
    lines: [
      '（雨点敲在窗上，她望着窗外出了神）',
      '……有时候会想，如果那天没有说那句话，现在会不会不一样。',
      '（轻轻摇了摇头，把这句收了回去）抱歉，没什么。',
    ],
    delta: -2,
  },
  {
    emotion: '得意',
    lines: [
      '（她双手叉腰，下巴微微扬起）',
      '哼哼，这个问题可难不倒我——毕竟我可是专门研究过的！',
      '（说完美滋滋地看着你，等着夸奖）',
    ],
    delta: 1,
  },
  {
    emotion: '思考',
    lines: [
      '（她托着腮，视线在天花板上转了一圈）',
      '唔……让我想想。这个问题，好像没有标准答案呢。',
      '（忽然凑近，压低声音）要和我一起想吗？',
    ],
    delta: 2,
  },
]

const GREETING_LINES = [
  '（门被轻轻推开，她从书页间抬起头）',
  '呀，欢迎回来——今天的你，看起来也不错嘛。',
  '（拍了拍身边的座位）随便坐，想聊点什么？',
]

const pickScene = (seedText: string, turn: number): Scene => {
  const text = seedText.toLowerCase()
  if (/喜欢|爱你|心动|漂亮|可爱/.test(text)) {
    return SCENES[2]
  }
  if (/难过|伤心|哭|抱歉|对不起/.test(text)) {
    return SCENES[3]
  }
  if (/为什么|怎么|如何|解释/.test(text)) {
    return SCENES[5]
  }
  if (/厉害|牛|哇|真的吗/.test(text)) {
    return SCENES[4]
  }
  return SCENES[turn % SCENES.length]
}

const composeReply = (
  question: string,
  turn: number,
  affection: number,
  tags: { emotion: boolean; affectionLine: boolean }
): string => {
  const isGreetingTurn = turn <= 0
  const scene = isGreetingTurn
    ? { emotion: '微笑', lines: GREETING_LINES, delta: 1 }
    : pickScene(question, turn)
  const parts: string[] = []
  if (tags.emotion) {
    parts.push(`[emotion:${scene.emotion}]`)
  }
  for (const line of scene.lines) {
    parts.push(line)
    parts.push('')
  }
  if (tags.affectionLine) {
    const current = Math.max(-100, affection + scene.delta)
    parts.push(`（演示回复 · 当前好感度约 ${current}）`)
    // v0.2.0 增量制：只报增量 [affection+X]，X 可正可负（负数自带减号）
    const sign = scene.delta >= 0 ? '+' : ''
    parts.push(`[affection${sign}${scene.delta}]`)
  }
  return parts.join('\n').trim()
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
      },
      { once: true }
    )
  })

const lastUserText = (messages: unknown[]): string => {
  let text = ''
  for (const message of messages) {
    if (
      message &&
      typeof message === 'object' &&
      (message as Record<string, unknown>).role === 'user'
    ) {
      const content = (message as Record<string, unknown>).content
      if (typeof content === 'string') {
        text = content
      } else if (Array.isArray(content)) {
        text = content
          .filter(
            (block) =>
              block && typeof block === 'object' && (block as Record<string, unknown>).type === 'text'
          )
          .map((block) => String((block as Record<string, unknown>).text ?? ''))
          .join('')
      }
    }
  }
  return text
}

export type DemoOptions = {
  currentAffection?: number
  /** 启用人设时才走表情/好感度标签协议；纯聊天（无人设）就输出干净文本 */
  personaActive?: boolean
  affectionEnabled?: boolean
}

/** 本地假流：约每 28ms 吐 1-3 个字符，收到 message_stop 结束 */
export async function* streamDemo(
  body: TextRequest,
  signal: AbortSignal,
  options: DemoOptions = {}
): AsyncGenerator<MessageStreamEvent> {
  const question = lastUserText(body.messages)
  const reply = composeReply(
    question,
    countTurns(body.messages),
    options.currentAffection ?? 0,
    { emotion: options.personaActive === true, affectionLine: options.affectionEnabled === true }
  )
  yield {
    type: 'message_start',
    message: { id: 'demo', model: 'demo' },
  } as unknown as MessageStreamEvent
  yield {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  } as MessageStreamEvent
  for (let i = 0; i < reply.length; ) {
    if (signal.aborted) {
      throw signal.reason ?? new DOMException('Aborted', 'AbortError')
    }
    const size = 1 + Math.floor(Math.random() * 3)
    const chunk = reply.slice(i, i + size)
    i += size
    yield {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: chunk },
    } as MessageStreamEvent
    await sleep(28, signal)
  }
  yield { type: 'content_block_stop', index: 0 } as MessageStreamEvent
  yield { type: 'message_delta', delta: { stop_reason: 'end_turn' } } as MessageStreamEvent
  yield { type: 'message_stop' } as MessageStreamEvent
}

const countTurns = (messages: unknown[]): number => {
  let count = 0
  for (const message of messages) {
    if (message && typeof message === 'object' && (message as Record<string, unknown>).role === 'user') {
      count += 1
    }
  }
  return count
}
