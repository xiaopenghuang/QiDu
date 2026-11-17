export function browserNavigationAddress(value: string): string {
  const address = value.trim();
  if (!address || /\s/.test(address)) throw new Error('请输入完整网页地址，例如 https://arxiv.org。');
  const normalized = /^[a-z][a-z0-9+.-]*:/i.test(address) ? address : 'https://' + address;
  let url: URL;
  try { url = new URL(normalized); } catch { throw new Error('网页地址格式不正确，请检查后重试。'); }
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw new Error('请输入不含用户名和密码的 HTTP 或 HTTPS 网页地址。');
  return url.href;
}
