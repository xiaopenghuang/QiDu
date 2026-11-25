import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const root = fileURLToPath(new URL('..', import.meta.url));
const mainEntry = join(root, 'dist', 'main', 'index.cjs');
const rendererEntry = join(root, 'dist', 'renderer', 'index.html');
if (!existsSync(mainEntry) || !existsSync(rendererEntry)) {
  console.error('[qidu] 未找到构建产物（dist/），请先运行 `npm run build` 或直接使用 `npm run dev`。');
  process.exit(1);
}

console.log('[qidu] 正在启动栖读桌面端（npm start 直接启动已有构建；如需重新构建请运行 npm run dev）...');
const env = { ...process.env, QIDU_STARTUP_LOG: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.'], { cwd: root, env, stdio: 'inherit', windowsHide: false });
child.once('error', error => {
  console.error('[qidu] 启动 Electron 失败:', error.message);
  process.exitCode = 1;
});
child.once('exit', (code, signal) => {
  if (signal) console.log(`[qidu] 栖读已退出（signal: ${signal}）。`);
  else if (code && code !== 0) console.error(`[qidu] 栖读异常退出（exit code: ${code}）。`);
  process.exitCode = code ?? 1;
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (!child.killed) {
      if (process.platform === 'win32') child.kill();
      else child.kill(signal);
    }
  });
}
