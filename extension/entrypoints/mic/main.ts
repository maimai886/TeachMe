// 一次性的麥克風授權頁：側邊面板不能跳出授權視窗，在擴充自己的分頁裡允許一次，之後面板就能用語音輸入
const msg = document.getElementById('msg')!
const btn = document.getElementById('btn') as HTMLButtonElement
btn.onclick = async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    stream.getTracks().forEach((t) => t.stop())
    msg.textContent = '好了！回到 TeachMe 面板再按一次麥克風。這個分頁可以關掉。'
    btn.textContent = '關閉分頁'
    btn.onclick = () => window.close()
  } catch {
    msg.textContent = '沒有拿到麥克風權限。請在網址列左邊的設定圖示裡允許麥克風，再按一次。'
  }
}
