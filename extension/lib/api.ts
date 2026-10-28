// 面板呼叫背景的小封裝（形狀和桌面版的 window.teachme 一樣，設定頁可以直接沿用）
import type { KeyStatus, LlmSettingsPatch, LlmSettingsView, LlmTestResult, ModelList, ProviderId } from './shared/types'

const bg = <T>(msg: object) => chrome.runtime.sendMessage(msg) as Promise<T>

export const api = {
  getKeyStatus: () => bg<KeyStatus>({ bg: 'keyStatus' }),
  isFake: () => bg<boolean>({ bg: 'isFake' }),
  llm: {
    get: () => bg<LlmSettingsView>({ bg: 'llm:get' }),
    set: (patch: LlmSettingsPatch) => bg<LlmSettingsView>({ bg: 'llm:set', patch }),
    setKey: (provider: ProviderId, key: string) => bg<LlmSettingsView>({ bg: 'llm:setKey', provider, key }),
    test: (which: 'script' | 'ask') => bg<LlmTestResult>({ bg: 'llm:test', which }),
    models: (provider: ProviderId) => bg<ModelList>({ bg: 'llm:models', provider })
  }
}
