// OpenAI 官方 SDK：OpenAI 本身，以及 OpenAI 相容的服務（Ollama、LM Studio、OpenRouter、Groq…，換 baseURL 就好）
import OpenAI from 'openai'
import { ImageUnsupportedError, looksLikeNoVision, type ChatRequest, type Provider } from './types'

type Format = 'json_schema' | 'json_object' | 'none'

/** 相容服務常常不支援 json_schema：被拒絕就依序退回 json_object、純文字（由上層解析 JSON） */
const FORMAT_FALLBACK: Format[] = ['json_schema', 'json_object', 'none']
const looksLikeFormatError = (msg: string) => /response_format|json_schema|json_object|structured|schema/i.test(msg)

export function openaiProvider(opts: { id: 'openai' | 'compat'; apiKey: string; baseURL?: string }): Provider {
  const client = new OpenAI({
    apiKey: opts.apiKey || 'not-needed', // 本機服務不需要金鑰，但 SDK 要求要有值
    baseURL: opts.baseURL,
    dangerouslyAllowBrowser: true // 擴充直接從瀏覽器呼叫
  })
  // 記住這個服務支援到哪一種格式，下一批不用再試
  let formatLevel = 0

  const toMessages = (req: ChatRequest): OpenAI.Chat.ChatCompletionMessageParam[] => [
    { role: 'system', content: req.system },
    ...req.messages.map((m): OpenAI.Chat.ChatCompletionMessageParam => {
      const textOnly = m.parts.every((p) => p.type === 'text')
      // 純文字用字串送：有些相容服務不收陣列形式
      if (textOnly || m.role === 'assistant') {
        const text = m.parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n\n')
        return m.role === 'user' ? { role: 'user', content: text } : { role: 'assistant', content: text }
      }
      return {
        role: 'user',
        content: m.parts.map((p) =>
          p.type === 'text'
            ? { type: 'text' as const, text: p.text }
            : { type: 'image_url' as const, image_url: { url: `data:${p.mediaType};base64,${p.data}` } }
        )
      }
    })
  ]

  return {
    id: opts.id,
    async chat(req: ChatRequest): Promise<string> {
      for (;;) {
        const format: Format = req.schema ? FORMAT_FALLBACK[formatLevel] : 'none'
        const response_format =
          format === 'json_schema'
            ? { type: 'json_schema' as const, json_schema: { name: 'output', schema: req.schema!, strict: true } }
            : format === 'json_object'
              ? { type: 'json_object' as const }
              : undefined
        try {
          const stream = await client.chat.completions.create(
            {
              model: req.model,
              messages: toMessages(req),
              stream: true,
              ...(response_format ? { response_format } : {}),
              // OpenAI 新模型只收 max_completion_tokens；相容服務大多只認 max_tokens
              ...(opts.id === 'openai' ? { max_completion_tokens: req.maxTokens } : { max_tokens: req.maxTokens })
            },
            { signal: req.signal }
          )
          let text = ''
          for await (const chunk of stream) text += chunk.choices[0]?.delta?.content ?? ''
          return text
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          const status = (e as { status?: number }).status
          if (status && status >= 400 && status < 500 && req.schema && formatLevel < FORMAT_FALLBACK.length - 1 && looksLikeFormatError(msg)) {
            formatLevel++
            continue
          }
          if (status && status >= 400 && looksLikeNoVision(msg)) throw new ImageUnsupportedError(msg)
          throw e
        }
      }
    },
    async listModels(): Promise<string[]> {
      const out: string[] = []
      for await (const m of client.models.list()) out.push(m.id)
      return out.sort()
    }
  }
}
