// 背景 service worker：所有 AI 呼叫都在這裡（金鑰不離開背景）、解讀快取、PDF 用 TeachMe 開啟。
import type { AskRequest, InterpretRequest, LlmSettingsPatch, LlmSettingsView, ProviderId } from '../lib/shared/types'
import { answerQuestion } from '../lib/lecture'
import { estimate, interpret, loadInterpretation } from '../lib/interpret'
import { friendlyError, listModels, resolveTask, setDevBaseUrls, testTask, type ResolvedTask } from '../lib/llm'
import { devBaseUrls, getLlmConfig, isFakeLlm, resolveKey, scriptKeyStatus, setLlmConfig, setProviderKey } from '../lib/store'
import { VIEWER_PATH } from '../lib/messages'

async function llmView(): Promise<LlmSettingsView> {
  const cfg = await getLlmConfig()
  const ids: ProviderId[] = ['anthropic', 'openai', 'gemini', 'compat']
  const keys = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, (await resolveKey(id)).source] as const)))
  return { ...cfg, keys: keys as LlmSettingsView['keys'] }
}

const viewerUrl = (src?: string) => chrome.runtime.getURL(VIEWER_PATH) + (src ? `?src=${encodeURIComponent(src)}` : '')

type Msg =
  | { bg: 'keyStatus' }
  | { bg: 'llm:get' }
  | { bg: 'llm:set'; patch: LlmSettingsPatch }
  | { bg: 'llm:setKey'; provider: ProviderId; key: string }
  | { bg: 'llm:test'; which: 'script' | 'ask' }
  | { bg: 'llm:models'; provider: ProviderId }
  | { bg: 'estimate'; req: InterpretRequest }
  | { bg: 'load'; req: InterpretRequest }
  | { bg: 'ask'; req: AskRequest }
  | { bg: 'openViewer'; src?: string; tabId?: number }
  | { bg: 'isFake' }
  | { bg: 'myTabId' }

async function handle(msg: Msg, sender: chrome.runtime.MessageSender): Promise<unknown> {
  setDevBaseUrls(await devBaseUrls())
  switch (msg.bg) {
    case 'myTabId':
      return sender.tab?.id
    case 'keyStatus':
      return scriptKeyStatus()
    case 'isFake':
      return isFakeLlm()
    case 'llm:get':
      return llmView()
    case 'llm:set':
      await setLlmConfig(msg.patch)
      return llmView()
    case 'llm:setKey':
      await setProviderKey(msg.provider, msg.key)
      return llmView()
    case 'llm:test':
      return testTask(msg.which)
    case 'llm:models':
      return listModels(msg.provider)
    case 'estimate':
      return estimate(msg.req)
    case 'load':
      return loadInterpretation(msg.req)
    case 'ask': {
      const fake = await isFakeLlm()
      let llm: ResolvedTask | null = null
      try {
        if (!fake) llm = await resolveTask('ask')
        return { answer: await answerQuestion(llm, fake, msg.req) }
      } catch (e) {
        return { error: friendlyError(e, llm?.task.provider, llm?.baseUrl, llm?.task.model) }
      }
    }
    case 'openViewer': {
      const url = viewerUrl(msg.src)
      if (msg.tabId !== undefined) await chrome.tabs.update(msg.tabId, { url })
      else await chrome.tabs.create({ url })
      return true
    }
  }
}

/** 這個網址為什麼不能放 TeachMe；可以放的話回傳 null */
function unsupportedReason(url: string): 'browser' | 'store' | 'pdf' | null {
  if (url.startsWith(chrome.runtime.getURL(''))) return null // 擴充自己的檢視頁
  if (!/^(https?|file):/.test(url)) return 'browser'
  if (/^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/.test(url)) return 'store'
  if (/\.pdf(\?|#|$)/i.test(url)) return 'pdf'
  return null
}

/** 在分頁上打開／收起 TeachMe；內容腳本還沒載入（擴充裝好之前就開著的分頁）就先注入 */
async function toggleOnTab(tab: chrome.tabs.Tab): Promise<void> {
  if (!tab.id || !tab.url) return
  const msg = { tm: 'host', action: { type: 'toggle' } }
  if (tab.url.startsWith(viewerUrl())) {
    await chrome.runtime.sendMessage({ ...msg, target: tab.id }).catch(() => {})
    return
  }
  try {
    await chrome.tabs.sendMessage(tab.id, msg)
  } catch {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content-scripts/content.js'] })
    await new Promise((r) => setTimeout(r, 300))
    await chrome.tabs.sendMessage(tab.id, msg).catch(() => {})
  }
}

/** 擴充更新後，把新版內容腳本注入已經開著的一般網頁 */
async function reinjectOpenTabs(): Promise<void> {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*', 'file:///*'] })
  await Promise.all(
    tabs.map((t) =>
      t.id === undefined || t.discarded
        ? null
        : chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['content-scripts/content.js'] }).catch(() => {})
    )
  )
}

export default defineBackground(() => {
  // 點工具列圖示（或 Alt+T）：在頁面上打開／收起 TeachMe（小播放列）
  chrome.action.onClicked.addListener((tab) => void toggleOnTab(tab))
  // 不能放 TeachMe 的頁面（chrome://、Chrome 線上應用程式商店、Chrome 內建的 PDF 檢視器）：點圖示改成跳出說明
  const updatePopup = (tabId: number, url?: string) =>
    void chrome.action.setPopup({ tabId, popup: url && unsupportedReason(url) ? 'notice.html' : '' }).catch(() => {})
  chrome.tabs.onUpdated.addListener((id, info, tab) => (info.url || info.status === 'complete') && updatePopup(id, tab.url))
  chrome.tabs.onActivated.addListener(({ tabId }) => void chrome.tabs.get(tabId).then((t) => updatePopup(tabId, t.url)))

  chrome.runtime.onInstalled.addListener((details) => {
    // 更新（含開發時重新載入）：已經開著的分頁上的舊內容腳本失效了，重新注入新版，TeachMe 原本開著就接著顯示
    // （舊版偵測到失效會自己收掉；注入不了的頁面，舊版會提示重新整理）
    if (details.reason === 'update') void reinjectOpenTabs()
    chrome.contextMenus.create({
      id: 'teachme-open-pdf',
      title: '用 TeachMe 開啟這個 PDF',
      contexts: ['link', 'page'],
      targetUrlPatterns: ['*://*/*.pdf', '*://*/*.pdf?*', 'file:///*.pdf'],
      documentUrlPatterns: ['*://*/*', 'file:///*']
    })
    chrome.contextMenus.create({ id: 'teachme-open-file', title: 'TeachMe：開啟本機 PDF／Word 檔', contexts: ['action'] })
  })
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === 'teachme-open-file') return void chrome.tabs.create({ url: viewerUrl() })
    const src = info.linkUrl || info.pageUrl
    if (src) void chrome.tabs.create({ url: viewerUrl(src), index: tab ? tab.index + 1 : undefined })
  })

  chrome.runtime.onMessage.addListener((msg: Msg, _sender, reply) => {
    if (!msg || typeof msg !== 'object' || !('bg' in msg)) return
    void handle(msg, _sender).then(reply, (e) => reply({ error: String(e) }))
    return true
  })

  // 解讀用長連線：面板中斷連線（按停止、關掉面板）就停止
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'interpret') return
    const ctrl = new AbortController()
    port.onDisconnect.addListener(() => ctrl.abort())
    port.onMessage.addListener((req: InterpretRequest) => {
      void interpret(req, (p) => !ctrl.signal.aborted && port.postMessage(p), ctrl.signal).finally(() => {
        if (!ctrl.signal.aborted) port.postMessage({ finished: true })
      })
    })
  })
})
