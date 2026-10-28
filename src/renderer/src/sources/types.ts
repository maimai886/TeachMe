import type { Segment } from '@shared/types'

/**
 * 一份可以拿來上課的來源。講課引擎只透過這個介面和原文互動，所以換來源不用改引擎。
 *
 * PdfSource：PDF（之後 PPT／Word 先用 LibreOffice 轉成 PDF 再交給它）。
 * WebSource：網址。原網頁開在主程序的 WebContentsView，preload/web.ts 在頁面裡切段和高亮。
 */
export interface LessonSource {
  readonly kind: 'pdf' | 'web'
  /** 快取用的鍵：內容雜湊加切段演算法版本，切段規則改了就會重新產生講稿 */
  readonly docKey: string
  readonly title: string
  readonly segments: Segment[]
  /** 段落指紋：key 不含內容的來源（網頁）用來判斷快取還能不能用 */
  readonly fingerprint?: string
  /** 有圖的話：圖片 key → JPEG base64（長邊 1568 px 以內）。網頁的圖由主程序自己下載，不用這個 */
  loadImages?(): Promise<Record<string, string>>
  /** 把 sourceId 那段亮起來並捲到畫面中間；null 清掉高亮 */
  highlight(sourceId: string | null): void
  /** 使用者點了原文某段時呼叫（用來跳到那一段講稿） */
  onSegmentClick?: (sourceId: string) => void
  dispose(): void
}
