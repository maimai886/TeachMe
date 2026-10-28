// 找出 PDF 一頁裡的圖片和圖表：看 pdf.js 的繪圖指令，點陣圖取它畫在哪裡，向量圖（圖表、表格）取大量線條的範圍。
// 回傳的位置是頁面的比例（0–1，左上角為原點），之後在任何縮放下都能畫出高亮框。
import { OPS, type PDFPageProxy } from 'pdfjs-dist'
import type { FigureBox } from '../shared/types'

type Matrix = [number, number, number, number, number, number]

const mul = (m: Matrix, n: number[]): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5]
]

const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]

/** 在使用者座標的矩形經過 m 之後的外框 */
function boxOf(m: Matrix, x0: number, y0: number, x1: number, y1: number): [number, number, number, number] {
  const pts = [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)]
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

const area = (b: FigureBox) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0)
const near = (a: FigureBox, b: FigureBox, gap: number) =>
  a.x0 - gap < b.x1 && b.x0 - gap < a.x1 && a.y0 - gap < b.y1 && b.y0 - gap < a.y1
const union = (a: FigureBox, b: FigureBox): FigureBox => ({
  x0: Math.min(a.x0, b.x0),
  y0: Math.min(a.y0, b.y0),
  x1: Math.max(a.x1, b.x1),
  y1: Math.max(a.y1, b.y1)
})

/** 重疊或很靠近的框併成一個 */
function merge(boxes: FigureBox[], gap: number): FigureBox[] {
  const out = [...boxes]
  for (let changed = true; changed; ) {
    changed = false
    for (let i = 0; i < out.length && !changed; i++)
      for (let j = i + 1; j < out.length; j++)
        if (near(out[i], out[j], gap)) {
          out[i] = union(out[i], out[j])
          out.splice(j, 1)
          changed = true
          break
        }
  }
  return out
}

const MAX_FIGURES_PER_PAGE = 4

export async function findFigures(page: PDFPageProxy): Promise<FigureBox[]> {
  const vp = page.getViewport({ scale: 1 })
  const ops = await page.getOperatorList()
  const toFrac = (b: [number, number, number, number]): FigureBox => {
    const [ax, ay] = vp.convertToViewportPoint(b[0], b[1]) as [number, number]
    const [bx, by] = vp.convertToViewportPoint(b[2], b[3]) as [number, number]
    return {
      x0: Math.max(0, Math.min(ax, bx) / vp.width),
      y0: Math.max(0, Math.min(ay, by) / vp.height),
      x1: Math.min(1, Math.max(ax, bx) / vp.width),
      y1: Math.min(1, Math.max(ay, by) / vp.height)
    }
  }

  let ctm: Matrix = [1, 0, 0, 1, 0, 0]
  const stack: Matrix[] = []
  const images: FigureBox[] = []
  const paths: FigureBox[] = []
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i]
    const args = ops.argsArray[i] as unknown[]
    switch (fn) {
      case OPS.save:
        stack.push(ctm)
        break
      case OPS.restore:
        ctm = stack.pop() ?? ctm
        break
      case OPS.transform:
        ctm = mul(ctm, args as number[])
        break
      case OPS.paintFormXObjectBegin:
        stack.push(ctm)
        if (Array.isArray(args?.[0])) ctm = mul(ctm, args[0] as number[])
        break
      case OPS.paintFormXObjectEnd:
        ctm = stack.pop() ?? ctm
        break
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
      case OPS.paintImageXObjectRepeat:
        images.push(toFrac(boxOf(ctm, 0, 0, 1, 1)))
        break
      case OPS.constructPath: {
        const mm = args?.[2] as number[] | null | undefined
        if (mm && mm.length === 4 && Number.isFinite(mm[0])) paths.push(toFrac(boxOf(ctm, mm[0], mm[1], mm[2], mm[3])))
        break
      }
    }
  }

  // 點陣圖：太小的（logo、圖示、項目符號）不算
  const pics = merge(
    images.filter((b) => area(b) > 0.02 && b.x1 - b.x0 > 0.06 && b.y1 - b.y0 > 0.04),
    0.01
  )
  // 向量圖：線條很多的區塊才算（圖表、示意圖、表格）；整頁的底色和外框、單純的分隔線不算
  const strokes = paths.filter((b) => area(b) < 0.8 && !(b.y1 - b.y0 < 0.004 && b.x1 - b.x0 > 0.5))
  const clusters = merge(strokes, 0.02)
    .filter((c) => area(c) > 0.04 && strokes.filter((b) => near(b, c, 0)).length >= 20)
    .filter((c) => !pics.some((p) => near(p, c, 0)))

  return [...pics, ...clusters].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0).slice(0, MAX_FIGURES_PER_PAGE)
}
