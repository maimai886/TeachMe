import type { Segment } from '@shared/types'

/**
 * 一份可以拿來上課的來源。講課引擎只透過這個介面和原文互動，所以換來源不用改引擎。
 *
 * 現有：PdfSource（PDF；之後 PPT／Word 先用 LibreOffice 轉成 PDF 再交給它）。
 * 之後：WebSource（Electron WebContentsView + preload 腳本，在原網頁上切段和高亮），
 *       segments 由 preload 在頁面裡算好傳回來，highlight 透過 IPC 叫 preload 加樣式。
 */
export interface LessonSource {
  readonly kind: 'pdf' | 'web'
  /** 快取用的鍵：內容雜湊加切段演算法版本，切段規則改了就會重新產生講稿 */
  readonly docKey: string
  readonly title: string
  readonly segments: Segment[]
  /** 把 sourceId 那段亮起來並捲到畫面中間；null 清掉高亮 */
  highlight(sourceId: string | null): void
  /** 使用者點了原文某段時呼叫（用來跳到那一段講稿） */
  onSegmentClick?: (sourceId: string) => void
  dispose(): void
}
