// Claude（@anthropic-ai/sdk）：串流、結構化輸出、系統提示快取；新模型加上伺服器端備援
import Anthropic from '@anthropic-ai/sdk'
import { recordUsage } from './usage'
import { ImageUnsupportedError, looksLikeNoVision, type ChatRequest, type Provider } from './types'

/** 支援 fallbacks: "default" 的模型（被安全分類器誤擋時伺服器自動改用合適的模型重跑） */
const FALLBACK_MODELS = new Set(['claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5'])
/** 支援 effort 的新一代模型 */
const supportsEffort = (model: string) => /^claude-(fable|opus|sonnet|haiku)-(5|4-[678])/.test(model)

export function anthropicProvider(apiKey: string): Provider {
  // 擴充直接從瀏覽器呼叫：SDK 會加上 anthropic-dangerous-direct-browser-access 標頭
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true })
  return {
    id: 'anthropic',
    async chat(req: ChatRequest): Promise<string> {
      const messages: Anthropic.Beta.BetaMessageParam[] = req.messages.map((m) => ({
        role: m.role,
        content: m.parts.map((p) =>
          p.type === 'text'
            ? { type: 'text' as const, text: p.text }
            : {
                type: 'image' as const,
                source: { type: 'base64' as const, media_type: p.mediaType as 'image/jpeg', data: p.data }
              }
        )
      }))
      const outputConfig: Record<string, unknown> = {}
      if (req.effort && supportsEffort(req.model)) outputConfig.effort = req.effort
      if (req.schema) outputConfig.format = { type: 'json_schema', schema: req.schema }
      const fallback = FALLBACK_MODELS.has(req.model)
      try {
        const stream = client.beta.messages.stream(
          {
            model: req.model,
            max_tokens: req.maxTokens,
            system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
            messages,
            ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {}),
            ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {})
          },
          { signal: req.signal }
        )
        const msg = await stream.finalMessage()
        recordUsage(msg.model ?? req.model, {
          input: msg.usage.input_tokens,
          output: msg.usage.output_tokens,
          cacheRead: msg.usage.cache_read_input_tokens ?? 0,
          cacheWrite: msg.usage.cache_creation_input_tokens ?? 0
        }, req.system.slice(0, 12))
        if (msg.stop_reason === 'refusal') throw new Error('Claude 拒絕回應這個請求')
        if (msg.stop_reason === 'max_tokens') throw new Error('回應太長被截斷（max_tokens）')
        return msg.content
          .filter((b) => b.type === 'text')
          .map((b) => (b as { text: string }).text)
          .join('')
      } catch (e) {
        if (e instanceof Anthropic.BadRequestError && looksLikeNoVision(e.message)) throw new ImageUnsupportedError(e.message)
        throw e
      }
    },
    async listModels(): Promise<string[]> {
      const out: string[] = []
      for await (const m of client.models.list()) out.push(m.id)
      return out
    }
  }
}
