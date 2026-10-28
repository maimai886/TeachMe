// 準備要給 AI 看的圖：PDF 的頁面畫面由畫面那邊畫好傳來；網頁的圖在這裡用網頁的 cookie 分區下載。
// 一律縮到長邊 1568 px 以內、轉成 JPEG，控制成本。
import { nativeImage, session } from 'electron'
import type { Segment } from '@shared/types'
import { PARTITION } from './web'

const LONG_EDGE = 1568
const MIN_EDGE = 100
/** 一份文件最多送幾張圖（超過的圖只講文字） */
export const MAX_IMAGES_PER_DOC = 30

export interface PreparedImage {
  /** base64（不含 data: 前綴） */
  data: string
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'
  /** 0 表示不知道（沒辦法解碼、原檔直接送的 WebP／GIF） */
  width: number
  height: number
}

/** 解不開但 Claude 看得懂的格式：檔案不大就原檔直接送 */
const PASSTHROUGH = new Set(['image/webp', 'image/gif'])
const PASSTHROUGH_MAX_BYTES = 3.5 * 1024 * 1024

function fromBuffer(buf: Buffer): PreparedImage | null {
  let img = nativeImage.createFromBuffer(buf)
  if (img.isEmpty()) return null // SVG、WebP 等 nativeImage 讀不了的格式就略過
  const { width, height } = img.getSize()
  if (Math.min(width, height) < MIN_EDGE) return null // 圖示、小圖
  if (Math.max(width, height) > LONG_EDGE) {
    img = width >= height ? img.resize({ width: LONG_EDGE, quality: 'good' }) : img.resize({ height: LONG_EDGE, quality: 'good' })
  }
  const size = img.getSize()
  return { data: img.toJPEG(85).toString('base64'), mediaType: 'image/jpeg', width: size.width, height: size.height }
}

async function download(src: string): Promise<PreparedImage | null> {
  try {
    // 先要 PNG／JPEG（很多 CDN 會依 Accept 改給 WebP，而 nativeImage 讀不了 WebP）
    const res = await session.fromPartition(PARTITION).fetch(src, {
      headers: { Accept: 'image/png,image/jpeg;q=0.9,image/*;q=0.5' }
    })
    if (!res.ok) return null
    const buf = Buffer.from(await res.arrayBuffer())
    const img = fromBuffer(buf)
    if (img) return img
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim()
    if (PASSTHROUGH.has(type) && buf.length <= PASSTHROUGH_MAX_BYTES && buf.length > 2048) {
      return { data: buf.toString('base64'), mediaType: type as PreparedImage['mediaType'], width: 0, height: 0 }
    }
    return null
  } catch {
    return null
  }
}

/**
 * 把這批段落裡的圖準備好。回傳 key → 圖（PDF 的 key 是 imageKey，網頁是 src）。
 * cache 跨批次共用，同一張圖只下載一次；budget 是這份文件還能送幾張。
 */
export async function prepareImages(
  chunk: Segment[],
  pdfImages: Record<string, string> | undefined,
  cache: Map<string, PreparedImage | null>,
  budget: { left: number }
): Promise<Map<string, PreparedImage>> {
  const out = new Map<string, PreparedImage>()
  for (const s of chunk) {
    const key = s.figure?.imageKey ?? s.figure?.src
    if (!key || out.has(key)) continue
    if (!cache.has(key)) {
      if (budget.left <= 0) continue
      let img: PreparedImage | null = null
      if (s.figure?.imageKey && pdfImages?.[key]) {
        const decoded = nativeImage.createFromBuffer(Buffer.from(pdfImages[key], 'base64'))
        const { width, height } = decoded.getSize()
        img = decoded.isEmpty() ? null : { data: pdfImages[key], mediaType: 'image/jpeg', width, height }
      } else if (s.figure?.src) {
        img = await download(s.figure.src)
      }
      cache.set(key, img)
      if (img) budget.left--
    }
    const img = cache.get(key)
    if (img) out.set(key, img)
  }
  return out
}
