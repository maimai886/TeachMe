// Google Gemini（@google/genai）：串流、responseJsonSchema 結構化輸出、圖片用 inlineData
import { GoogleGenAI } from '@google/genai'
import { ImageUnsupportedError, looksLikeNoVision, type ChatRequest, type Provider } from './types'

export function geminiProvider(apiKey: string, baseUrl?: string): Provider {
  const ai = new GoogleGenAI({ apiKey, ...(baseUrl ? { httpOptions: { baseUrl } } : {}) })
  return {
    id: 'gemini',
    async chat(req: ChatRequest): Promise<string> {
      try {
        const stream = await ai.models.generateContentStream({
          model: req.model,
          contents: req.messages.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: m.parts.map((p) =>
              p.type === 'text' ? { text: p.text } : { inlineData: { mimeType: p.mediaType, data: p.data } }
            )
          })),
          config: {
            systemInstruction: req.system,
            maxOutputTokens: req.maxTokens,
            abortSignal: req.signal,
            ...(req.schema ? { responseMimeType: 'application/json', responseJsonSchema: req.schema } : {})
          }
        })
        let text = ''
        for await (const chunk of stream) text += chunk.text ?? ''
        return text
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if ((e as { status?: number }).status === 400 && looksLikeNoVision(msg)) throw new ImageUnsupportedError(msg)
        throw e
      }
    },
    async listModels(): Promise<string[]> {
      const out: string[] = []
      const pager = await ai.models.list()
      for await (const m of pager) {
        const actions = (m as { supportedActions?: string[] }).supportedActions
        if (m.name && (!actions || actions.includes('generateContent'))) out.push(m.name.replace(/^models\//, ''))
      }
      return out.sort()
    }
  }
}
