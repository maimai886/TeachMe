// 準備要給 AI 看的圖（在背景 service worker 裡）：網頁的圖用擴充的權限下載，PDF 的頁面畫面由檢視頁畫好傳來。
// 一律縮到長邊 1568 px 以內、轉成 JPEG，控制成本。
import type { Segment } from './shared/types'

const LONG_EDGE = 1568
const MIN_EDGE = 100
export const MAX_IMAGES_PER_DOC = 30

export interface PreparedImage {
  data: string
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'
  width: number
  height: number
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer())
  let s = ''
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  return btoa(s)
}

async function fromBlob(blob: Blob): Promise<PreparedImage | null> {
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(blob)
  } catch {
    return null
  }
  if (Math.min(bmp.width, bmp.height) < MIN_EDGE) return null
  const scale = Math.min(1, LONG_EDGE / Math.max(bmp.width, bmp.height))
  const w = Math.round(bmp.width * scale)
  const h = Math.round(bmp.height * scale)
  const canvas = new OffscreenCanvas(w, h)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(bmp, 0, 0, w, h)
  const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })
  return { data: await blobToBase64(out), mediaType: 'image/jpeg', width: w, height: h }
}

async function download(src: string): Promise<PreparedImage | null> {
  try {
    const res = await fetch(src, { credentials: 'include' })
    if (!res.ok) return null
    return await fromBlob(await res.blob())
  } catch {
    return null
  }
}

/** 準備這些圖：key 是 imageKey（PDF）或 src（網頁）；cache 跨批次共用；budget 是這份文件還能送幾張 */
export async function prepareImages(
  figs: Segment[],
  pdfImages: Record<string, string> | undefined,
  cache: Map<string, PreparedImage | null>,
  budget: { left: number }
): Promise<Map<string, PreparedImage>> {
  const out = new Map<string, PreparedImage>()
  for (const s of figs) {
    const key = s.figure?.imageKey ?? s.figure?.src
    if (!key || out.has(key)) continue
    if (!cache.has(key)) {
      if (budget.left <= 0) continue
      let img: PreparedImage | null = null
      if (s.figure?.imageKey && pdfImages?.[key]) {
        const blob = await (await fetch(`data:image/jpeg;base64,${pdfImages[key]}`)).blob()
        const bmp = await createImageBitmap(blob)
        img = { data: pdfImages[key], mediaType: 'image/jpeg', width: bmp.width, height: bmp.height }
      } else if (s.figure?.src) img = await download(s.figure.src)
      cache.set(key, img)
      if (img) budget.left--
    }
    const img = cache.get(key)
    if (img) out.set(key, img)
  }
  return out
}
