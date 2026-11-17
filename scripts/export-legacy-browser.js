/** Paste into DevTools Console at the ORIGINAL prototype URL. Runs only on explicit user action. */
(() => {
  const raw = localStorage.getItem('qidu.reader.v1');
  if (!raw) throw new Error('当前来源没有栖读原型存储，请在原型原地址导出。');
  const value = JSON.parse(raw);
  if (value?.version !== 1 || !Array.isArray(value.papers) || !Array.isArray(value.folders) || !Array.isArray(value.notes)) throw new Error('原型存储格式无效，请保留原始数据以便检查。');
  const blob = new Blob([raw], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob); const anchor = document.createElement('a');
  anchor.href = url; anchor.download = 'qidu-prototype-v1.json'; document.body.append(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  console.info('已导出原型 JSON；没有写入或清除 localStorage。PDF 临时对象不在原型存储内，需要重新导入原文件。');
})();
