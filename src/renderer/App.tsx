import LibraryWorkspace from './features/library/LibraryWorkspace';
import { createDesktopAPI } from './services/desktop-api';
import type { QiduAPI } from '../shared/contracts';

// Only the bootstrap knows the desktop bridge; feature components depend on an injected port.
const desktop = window.qidu ? createDesktopAPI(window.qidu) : undefined;
export default function App({ api = desktop }: { api?: QiduAPI }) {
  if (!api) return <main className="desktop-required"><h1>栖读 · 文献工作台</h1><p>请使用 npm start 打开本地桌面应用。</p><p>此界面不直接访问文件或数据库，不会使用浏览器存储模拟文献库。</p></main>;
  return <LibraryWorkspace api={api} />;
}
