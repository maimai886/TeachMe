// 側邊面板和頁面（網頁的內容腳本、擴充自己的 PDF 檢視頁）之間的訊息。
// 網頁：面板用 chrome.tabs.sendMessage；檢視頁是擴充頁面，收不到 tabs 訊息，改用 runtime 廣播加上 target 分頁 id。
import type { Segment } from './shared/types'

export interface HighlightCmd {
  segId: string | null
  /** 這一段裡目前在唸的分句（段落文字的位置，白話解說可能對到好幾句）；沒有就只亮段落 */
  clauses?: { start: number; end: number }[] | null
  /** 逐字：目前的字 */
  word?: { start: number; end: number } | null
  /** 換段時捲過去；同一段裡只有快離開畫面才捲 */
  scroll?: boolean
}

export type ToPage =
  | { tm: 'extract'; target?: number }
  | { tm: 'highlight'; target?: number; cmd: HighlightCmd }
  | { tm: 'state'; target?: number; active: boolean; toggleKey: string }
  | { tm: 'selection'; target?: number }
  /** PDF：有圖的頁面畫成 JPEG（解讀圖片時用） */
  | { tm: 'images'; target?: number }
  /** 播放器控制頁面上的 TeachMe 容器：切換小播放列／側邊欄、推開或浮動、小播放列大小、開始拖動、關掉 */
  | { tm: 'host'; target?: number; action: HostAction }
  /** 段落的補充：在原頁那段旁邊顯示小泡泡；text 為 null 時收起 */
  | { tm: 'bubble'; target?: number; segId: string | null; text: string | null }

export type HostAction =
  | { type: 'layout'; layout: 'mini' | 'sidebar' }
  | { type: 'push'; push: boolean }
  | { type: 'miniSize'; width: number; height: number }
  | { type: 'drag'; kind: 'move' | 'resize'; x: number; y: number }
  | { type: 'hide' }
  | { type: 'toggle' }

export type FromPage =
  /** 網址變了（SPA、hash 路由）：面板要重新抓 */
  | { tm: 'page-changed'; url: string }
  /** 點了原文：從這段的第幾個字開始唸 */
  | { tm: 'jump'; segId: string; offset: number }
  /** 在頁面上按了暫停／繼續 */
  | { tm: 'toggle' }
  /** 在頁面上按了 /：打開提問 */
  | { tm: 'ask' }
  /** 容器的樣子變了（iframe 依這個切換版面） */
  | { tm: 'layout'; layout: 'mini' | 'sidebar' | 'hidden' }

export interface ExtractResult {
  /** 檢視頁自己給（PDF 用檔案雜湊）；網頁由面板用網址算 */
  docKey?: string
  url: string
  title: string
  segments: Segment[]
  error?: string
}

export const VIEWER_PATH = '/viewer.html'

/** 這個分頁是不是擴充自己的 PDF／DOCX 檢視頁 */
export const isViewerUrl = (url?: string) => !!url && url.startsWith(chrome.runtime.getURL(VIEWER_PATH))

/** 送訊息給分頁裡的頁面（網頁或檢視頁） */
export async function toPage<T>(tabId: number, url: string | undefined, msg: ToPage): Promise<T | undefined> {
  try {
    if (isViewerUrl(url)) return (await chrome.runtime.sendMessage({ ...msg, target: tabId })) as T
    return (await chrome.tabs.sendMessage(tabId, msg)) as T
  } catch {
    return undefined // 頁面還沒載入內容腳本（例如 chrome:// 頁面），呼叫端自己處理
  }
}
