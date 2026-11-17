/** Chromium network errors, without exposing URL queries or arbitrary response text. */
export function browserLoadError(code: number): string | null {
  if (code === -3) return null; // Superseded navigation and download hand-off are normal.
  const reason = code === -105 ? '无法解析网站域名（DNS）。请检查系统网络或代理配置后重试。'
    : code === -106 ? '网络已断开。请连接网络后重试。'
    : code === -130 || code === -111 ? '无法连接代理服务器。请检查系统代理配置。'
    : code === -7 || code === -118 ? '连接网站超时。请稍后重试或检查系统网络。'
    : code <= -200 && code > -300 ? '网站安全证书验证失败。请检查系统时间或网络证书配置。'
    : '网站连接失败，请检查系统网络后重试。';
  return reason + '（错误 ' + code + '）';
}
export function blockedBrowserNavigation(value: string, subframe = false): string {
  let target = '无效地址';
  try { const url = new URL(value); target = url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : url.protocol; } catch { /* no untrusted text in error */ }
  return '已阻止' + (subframe ? '网页内嵌页面' : '网页') + '跳转至 ' + target + '：仅支持普通 HTTP / HTTPS 网页，不打开本地文件、脚本或外部应用协议。';
}
