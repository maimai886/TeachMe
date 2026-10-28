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

async function handle(msg: Msg): Promise<unknown> {
  setDevBaseUrls(await devBaseUrls())
  switch (msg.bg) {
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

export default defineBackground(() => {
  // 點工具列圖示（或 Alt+T）就在右邊打開控制台
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {})

  chrome.runtime.onInstalled.addListener(() => {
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
    void handle(msg).then(reply, (e) => reply({ error: String(e) }))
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
