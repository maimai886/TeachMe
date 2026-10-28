// 頁面上 TeachMe 容器裡的 iframe：小播放列和側邊欄是同一個頁面（同一個播放引擎），切換時播放不會中斷
import { createRoot } from 'react-dom/client'
import App from '../../lib/panel/App'
import '../../lib/styles.css'
import '../../lib/panel.css'

createRoot(document.getElementById('root')!).render(<App />)
