/**
 * 触发浏览器下载。
 * 浏览器里走 blob: URL + a[download]；Capacitor WebView（APK）里 blob: 会被
 * 原生 DownloadListener 无视（native 侧只覆盖 data:），转成 data: URL
 * 落到系统「下载」目录（MainActivity 的 DownloadListener 负责 MediaStore 写入）。
 */
export const downloadFile = (name: string, blob: Blob): void => {
  const inCapacitor = typeof window !== 'undefined' && 'Capacitor' in window
  if (!inCapacitor) {
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
    return
  }
  const reader = new FileReader()
  reader.onload = () => {
    const link = document.createElement('a')
    link.href = String(reader.result)
    link.download = name
    link.click()
  }
  reader.readAsDataURL(blob)
}
