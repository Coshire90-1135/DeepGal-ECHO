import { streamMessage } from '../client.js'
import type { CreateMessageRequest, MessageStreamEvent } from '../types.js'
import { recordMonitor } from '../../monitor.js'
import { streamDemo } from './demo.js'
import { streamOpenai, verifyOpenaiKey } from './openai.js'
import { anthropicMessagesUrl, streamAnthropic, verifyAnthropicKey } from './anthropic.js'
import type { ProviderConfig, TextRequest } from './types.js'

/** 按供应商类型分发；对下游统一产出 Anthropic 兼容形状的事件 */
export const streamText = (
  provider: ProviderConfig,
  deepseekApiKey: string,
  body: TextRequest,
  signal: AbortSignal,
  demoOptions: { currentAffection?: number; personaActive?: boolean; affectionEnabled?: boolean } = {}
): AsyncGenerator<MessageStreamEvent> => {
  switch (provider.kind) {
    case 'deepseek': {
      // web_search 只在原生路线声明；预搜路线的命中已注入上下文，read_url 始终保留（读用户贴的链接）
      const nativeSearch = body.search && body.searchExecution !== 'external' && body.searchExecution !== 'openrouter'
      const nativeTools: CreateMessageRequest['tools'] = nativeSearch
        ? [
            { type: 'deepseek_read_url', name: 'deepseek_read_url' },
            { type: 'deepseek_web_search', name: 'deepseek_web_search' },
          ]
        : [{ type: 'deepseek_read_url', name: 'deepseek_read_url' }]
      /* v1.2.2：客户端工具（生图）与官方联网工具可同时声明。DeepSeek 思考模式
         不支持 required/指定工具的 tool_choice（会 400），这里再兜一道：思考时只发
         auto/省略；store 侧也会先降级，避免把整轮打死。 */
      const clientTools = (body.tools ?? []).map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.input_schema,
      }))
      const choice = body.toolChoice
      const toolChoice =
        body.thinking || !choice || choice === 'auto'
          ? undefined
          : choice === 'none'
            ? ({ type: 'none' as const })
            : choice === 'required'
              ? ({ type: 'any' as const })
              : { type: 'tool' as const, name: choice.name }
      const request: CreateMessageRequest = {
        model: (body.model || provider.model) as CreateMessageRequest['model'],
        system: body.system,
        messages: body.messages as CreateMessageRequest['messages'],
        thinking: { type: body.thinking ? 'enabled' : 'disabled' },
        safety_check: { level: 'high' },
        tools: [...nativeTools, ...clientTools],
        ...(toolChoice ? { tool_choice: toolChoice } : {}),
        ...(body.wantTitle ? { title: { enabled: true } } : {}),
      }
      return streamMessage(deepseekApiKey, request, signal)
    }
    case 'openai':
      return streamOpenai(provider, body, signal)
    case 'anthropic':
      /* v0.2.3：自定义 Anthropic 兼容端点（各厂商 Coding Plan）。与 deepseek 官方通道
         的区别全在 anthropic.ts 里：地址/鉴权头由供应商配置决定，不声明 tools、
         不发 latest_reminder 角色、补 max_tokens。 */
      return streamAnthropic(provider, body, signal)
    case 'demo':
    default:
      return streamDemo(body, signal, demoOptions)
  }
}

/** 校验供应商可用性；demo 恒通过 */
export const verifyProvider = async (
  provider: ProviderConfig,
  deepseekApiKey: string,
  signal?: AbortSignal
): Promise<void> => {
  const startedAt = Date.now()
  try {
    switch (provider.kind) {
      case 'deepseek': {
        if (!deepseekApiKey) {
          throw new Error('missing-key')
        }
        const { verifyApiKey } = await import('../client.js')
        await verifyApiKey(deepseekApiKey, signal)
        break
      }
      case 'openai':
        if (!provider.apiKey) {
          throw new Error('missing-key')
        }
        await verifyOpenaiKey(provider, signal)
        break
      case 'anthropic':
        if (!provider.apiKey) {
          throw new Error('missing-key')
        }
        if (!provider.baseUrl.trim()) {
          throw new Error('missing-base-url')
        }
        await verifyAnthropicKey(provider, signal)
        break
      case 'demo':
      default:
        return // 演示模式无线上请求，不进监控
    }
    /* 监控台（v0.1.8）：连通性测试埋点 */
    recordMonitor({
      kind: 'verify',
      provider: provider.name || provider.id,
      model: provider.model || undefined,
      endpoint:
        provider.kind === 'deepseek'
          ? 'api.deepseek.com/models'
          : provider.kind === 'anthropic'
            ? anthropicMessagesUrl(provider.baseUrl).replace(/^https?:\/\//, '')
            : `${provider.baseUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')}/models`,
      ok: true,
      ms: Date.now() - startedAt,
    })
  } catch (error) {
    recordMonitor({
      kind: 'verify',
      provider: provider.name || provider.id,
      model: provider.model || undefined,
      endpoint:
        provider.kind === 'deepseek'
          ? 'api.deepseek.com/models'
          : provider.kind === 'openai'
            ? `${provider.baseUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')}/models`
            : provider.kind === 'anthropic'
              ? anthropicMessagesUrl(provider.baseUrl).replace(/^https?:\/\//, '')
              : undefined,
      ok: false,
      ms: Date.now() - startedAt,
      detail: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}
