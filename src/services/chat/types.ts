import type { TranslationMessage } from '../../i18n/index.js'
import type { ApiErrorKind } from '../api/client.js'
import type {
  ChatModel,
  MessageUsage,
  ServerToolBlock,
  StopDetails,
  StopReason,
  TextCitation,
} from '../api/types.js'

/**
 * 消息附件。id 是本地标识（IndexedDB files 表的主键，原件按它存储，所有引用同一 id 的消息共用一份），
 * 导入的附件沿用导出产物里的文件 ID；本地没有原件的附件只展示文件名，不进入请求。
 * serverId 是 Files API 返回的 file_id，导入的数据或尚未上传成功的文件为 null，发送前补传。
 */
export type FileAttachment = {
  id: string
  serverId: string | null
  name: string
  size: number
  /** 附件类别；导入时沿用归档的 is_image，不由 MIME 识别结果决定。 */
  isImage: boolean
  /** 具体 MIME；导入时没有原件或无法识别的为空字符串，不影响图片身份。 */
  mimeType: string
}

/** 本地消息的分支关系；字段缺省时按线性消息列表处理。 */
type MessageBranch = {
  parentId?: string | null
  /** 当前选中的下一条消息；切换版本时保留每条分支原有的选择。 */
  selectedChildId?: string
}

export type UserMessage = MessageBranch & {
  id: string
  role: 'user'
  content: string
  files: FileAttachment[]
  createdAt: number
  /**
   * v1.2.2：本条消息发送时检出了用户主动画图标记 [draw_pic]。
   * 标记本身从 content 剥掉（不显示、不进历史），这个布尔值只在本回合/
   * 重新生成时决定是否强制生图；历史回放不会因为旧消息再触发。
   */
  drawRequested?: boolean
  /**
   * v1.2.3：本条消息所在的 PIC 回合是否明确使用参考图。
   * 默认不带参考图（部分生图模型不支持图片输入）；只有用户在输入区打开
   * 「参考图」或手写 [draw_pic_ref] 才为 true。重新生成/编辑沿用该值。
   */
  imageRefRequested?: boolean
}

/** 思考块：thinking_delta 累积，签名随 signature_delta 到达；历史轮次的思考服务端会丢弃，不回传 */
export type ThinkingPart = {
  type: 'thinking'
  thinking: string
  signature?: string
  /** content_block_start 的时间；没有事件时间的历史块缺省 */
  startedAt?: number
  /** content_block_stop（或回复结束）的时间 */
  endedAt?: number
  /** 仅有耗时、没有事件时间时保存秒数。 */
  elapsedSeconds?: number
}

/** 安全改写后的思考块：原样回传，客户端不解释 data */
export type RedactedThinkingPart = {
  type: 'redacted_thinking'
  data: string
}

/** 文本块：text_delta 累积，citations_delta 追加引用 */
export type TextPart = {
  type: 'text'
  text: string
  citations?: TextCitation[]
  /** 服务端提示文案，仅用于展示，不作为模型回答参与上下文或续写。 */
  isTemplate?: boolean
}

/**
 * Gal 生图块（测试版）：回合收尾时模型输出了成对的生图标记块，触发生图后追加的
 * 占位/结果块；图片原件按块 id 存 IndexedDB genImages 表，块本身只存元数据。
 * generating=异步生成中，done=成功（图在库里），error=失败（error 带原因）。
 * 旧数据没有这类块；blocks 的 switch/filter 消费方都按未知类型容忍（不崩）。
 */
export type GalImagePart = {
  type: 'galImage'
  id: string
  status: 'generating' | 'done' | 'error'
  /** 发给生图 API 的拼接提示词（场景 + 绘画提示词 + 立绘描述）；触发时落一份供展示/排查 */
  prompt?: string
  /** 服务端改写的提示词（revised_prompt），有就展示 */
  revisedPrompt?: string
  /** v1.2.3：本次生图的附加说明（如「参考图未生效」），展示在图片下方 */
  note?: string
  /** 失败原因（ApiError 的 message 或网络错误原文） */
  error?: string
  /** 成品图片字节数 */
  fileSize?: number
}

/** 服务端工具调用与结果块按协议原样保存；历史请求只回传 read_link 调用与结果 */
export type ReplyBlock =
  | ThinkingPart
  | RedactedThinkingPart
  | TextPart
  | ServerToolBlock
  | GalImagePart

/**
 * pending：已发出请求，还没收到事件；streaming：正在接收；
 * done：收到 message_stop；stopped：用户停止或页面关闭；error：请求或流出错
 */
export type ReplyStatus = 'pending' | 'streaming' | 'done' | 'stopped' | 'error'

export type AssistantMessage = MessageBranch & {
  id: string
  role: 'assistant'
  createdAt: number
  /** 未记录模型时为 null，续写使用当前默认模型。 */
  model: ChatModel | null
  /** 请求时是否开启深度思考 */
  thinking?: boolean
  /** 请求时是否声明 deepseek_web_search；关闭时仍声明 deepseek_read_url */
  search?: boolean
  /** 本轮请求的系统信息快照；各回答版本独立保存，续写沿用。历史消息中缺省的快照保持为空。 */
  latestReminder?: string
  /** 是否允许作为续写前缀；仍需满足回复状态与内容限制。 */
  prefix: boolean
  status: ReplyStatus
  /** 可识别的内容块按接收顺序排列；续写产生的块追加在已有块之后 */
  blocks: ReplyBlock[]
  stopReason?: StopReason
  stopDetails?: StopDetails
  /** 最近一次请求的用量，续写后更新 */
  usage?: MessageUsage
  /** Gal 演出：本回合结算后的好感度值（v0.1.11 好感度曲线数据地基）。
   * 每个分支版本各记各的，曲线跟随当前可见路径取值；undefined=该回合未结算 */
  galAffection?: number
  /** v1.2.1：续写（continue）消息的好感度以 galAffection 绝对值为准。
   * 续写正文里同时含上一段与新段的标签，按标签整体重算会少算旧段增量；
   * 结算时置 true，曲线/路径计算直接读戳。普通回复不置位（标签优先，可自愈旧数据）。 */
  galAffectionLocked?: boolean
  error?: {
    /** upload：发送前补传附件失败，请求没有发出 */
    kind: ApiErrorKind | 'upload'
    message: string
    status?: number
    localMessage?: TranslationMessage
    /** 仅 upload：重新上传是否可能成功（网络、限流、服务端繁忙）；过大、格式不支持为 false */
    retryable?: boolean
  }
}

export type Message = UserMessage | AssistantMessage

export type Session = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  /** 包含所有分支的消息，按创建顺序存储。 */
  messages: Message[]
  /** undefined 表示线性消息列表；null 表示空会话。 */
  rootMessageId?: string | null
  /** 置顶时间戳；undefined = 未置顶。旧数据无此字段即未置顶，无需库迁移 */
  pinnedAt?: number
  /** 会话绑定的人设 id（v1.0.1）：新建会话时把当前启用人设钉在会话上，
   * 之后全局切换人设不影响本线。旧数据无此字段 = 未绑定，回退全局启用人设 */
  personaId?: string
  /** Galgame 层状态：好感度随回合结算更新（人设开启时） */
  gal?: { affection?: number }
}

/** 会话列表元数据；消息只在打开会话时加载。 */
export type SessionSummary = Pick<
  Session,
  'id' | 'title' | 'createdAt' | 'updatedAt' | 'pinnedAt' | 'personaId'
>

/** 显式提取字段，避免将完整会话的消息带进列表。 */
export const toSessionSummary = (session: SessionSummary): SessionSummary => ({
  id: session.id,
  title: session.title,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  ...(session.pinnedAt === undefined ? {} : { pinnedAt: session.pinnedAt }),
  ...(session.personaId === undefined ? {} : { personaId: session.personaId }),
})
