// 自動檢查：送進語音的字等於原文（只允許一對一替換），而且每個字都在某個唸的單位裡（冒號後面不會漏唸）。
// 用法：npm run check:tts
import { forTts, ttsMismatch, utterancesOf } from '../extension/lib/shared/sentences.ts'

const CASES = [
  '新局限: 缺乏具体实现路径',
  '解决痛点: 知识与推理难整合，难适应动态环境',
  '方案: LLM为核 + 工具调用闭环',
  '使用虚拟环境隔离: 为业务逻辑层创建独立的虚拟环境,避免与其他模块的依赖冲突',
  '锁定版本: 在 requirements.txt 中明确指定所有依赖的精确版本',
  '生成时间: 2025-10-11 00:59:38',
  '智能体: TestAgent',
  '充分性论断：任何一个物理符号系统，都具备产生通用智能行为的充分手段。',
  'Note: this stays half-width. See https://example.com:8080/a',
  '時間 12:30 開始'
]

let failed = 0
for (const text of CASES) {
  const said = forTts(text)
  const bad = ttsMismatch(text, said)
  // 每個非空白字都要落在某個唸的單位裡
  const covered = new Array(text.length).fill(false)
  for (const u of utterancesOf(said)) for (let i = u.start; i < u.end; i++) covered[i] = true
  const missing = [...text].findIndex((c, i) => c.trim() && !covered[i])
  const ok = bad < 0 && missing < 0
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${JSON.stringify(said)}${bad >= 0 ? ` 第 ${bad} 個字不同` : ''}${missing >= 0 ? ` 第 ${missing} 個字沒唸到` : ''}`)
}
// 英文、時間、網址的冒號不換
for (const [text, want] of [['時間 12:30 開始', '時間 12:30 開始'], ['https://a.com:80', 'https://a.com:80'], ['方案: x', '方案： x']]) {
  const got = forTts(text)
  if (got !== want) {
    failed++
    console.log(`FAIL forTts(${JSON.stringify(text)}) = ${JSON.stringify(got)}，應該是 ${JSON.stringify(want)}`)
  }
}
console.log(failed ? `${failed} 個失敗` : '全部通過')
process.exit(failed ? 1 : 0)
