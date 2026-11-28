/**
 * dataURL → File（v1.1.1）。
 *
 * 背景：页面 CSP 的 connect-src 是 `*`，不放行 data: 方案——fetch(dataURL) 会被浏览器
 * 直接拦下（舞台附件、首话立绘都栽在这：图片看着"选好了/上传了"，真正发时转换失败）。
 * data: 一律本地解码，http(s) 才由调用方自己 fetch（见舞台附件与 spriteToFile 的兜底）。
 */

export type DataUrlParts = { mime: string; base64: boolean; payload: string }

const DATA_URL_RE = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i

/** 拆 dataURL；不是 data: 形式返回 null */
export const parseDataUrl = (url: string): DataUrlParts | null => {
  const match = DATA_URL_RE.exec(url)
  if (!match) {
    return null
  }
  return { mime: match[1] || 'application/octet-stream', base64: !!match[2], payload: match[3] }
}

/** dataURL → File；解码失败返回 null（调用方决定是否走 fetch 兜底） */
export const dataUrlToFile = (url: string, name: string): File | null => {
  const parts = parseDataUrl(url)
  if (!parts) {
    return null
  }
  try {
    // 显式 Uint8Array<ArrayBuffer>：File 的 BlobPart 不收 ArrayBufferLike 视图（TS 7 严格化）
    let bytes: Uint8Array<ArrayBuffer>
    if (parts.base64) {
      const binary = atob(parts.payload)
      bytes = new Uint8Array(new ArrayBuffer(binary.length))
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i)
      }
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(parts.payload))
    }
    return new File([bytes], name, { type: parts.mime })
  } catch {
    return null
  }
}
