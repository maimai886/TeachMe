// 網頁來源：原網頁開在主程序的 WebContentsView 裡，段落由注入的 preload（src/preload/web.ts）抽出，
// 這裡只是把 LessonSource 的呼叫轉給它。
import type { Segment, WebState } from '@shared/types'
import { pageKey } from '@shared/url'
import type { LessonSource } from './types'

/** 網頁切段規則改了就加一 */
export const WEB_SEGMENTER_VERSION = 3

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export class WebSource implements LessonSource {
  readonly kind = 'web' as const

  private constructor(
    readonly docKey: string,
    readonly title: string,
    readonly segments: Segment[],
    readonly fingerprint: string,
    readonly url: string
  ) {}

  /** 快取的 key 是文章網址（pageKey）；內容改過時靠 fingerprint 作廢 */
  static async create(state: WebState): Promise<WebSource> {
    const url = pageKey(state.url)
    const segments = state.segments ?? []
    const [urlHash, fingerprint] = await Promise.all([
      sha256(url),
      sha256(segments.map((s) => `${s.id}\u0000${s.text}`).join('\u0001'))
    ])
    return new WebSource(`web-${urlHash}-s${WEB_SEGMENTER_VERSION}`, state.title || url, segments, fingerprint, url)
  }

  highlight(sourceId: string | null): void {
    void window.teachme.web.highlight(sourceId)
  }

  dispose(): void {
    void window.teachme.web.highlight(null)
  }
}
