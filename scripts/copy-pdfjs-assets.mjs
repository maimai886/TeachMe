// 把 pdf.js 的 cmaps（中日韓字型文字抽取需要）和 standard_fonts 複製到 public/pdfjs（預設 Electron 的 renderer；參數可以指定別的目錄，例如擴充的 extension/public/pdfjs）。
import { cpSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const from = join(root, 'node_modules/pdfjs-dist')
const to = join(root, process.argv[2] ?? 'src/renderer/public/pdfjs')
mkdirSync(to, { recursive: true })
for (const d of ['cmaps', 'standard_fonts']) cpSync(join(from, d), join(to, d), { recursive: true })
console.log(`pdf.js assets → ${to}`)
