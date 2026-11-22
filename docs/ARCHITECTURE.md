# 正式应用架构

## 技术与分层

- Electron + TypeScript + React + Vite + PDF.js；SQLite 使用主进程内置 node:sqlite，不另引 native addon。
- main：LibraryService 管数据/文件事务；ImportBatchRunner 负责逐篇导入、批次进度与项间取消，FileOperationGate 保持整个批次的文件操作互斥；AcademicDiscoveryService 管关键词匹配、排序与本地分页，AcademicSearchService 按固定来源请求 OpenAlex / Crossref 候选；AcademicSearchWorkflow 管搜索书目与本地 PDF 的身份核对和显式补全；ResearchService 管网页搜索导航、系统加密密钥和期刊查询缓存。Electron 编排系统对话框和窄 IPC。
- preload：contextBridge 仅暴露 QiduAPI 的明确方法；没有通用 IPC/任意路径/SQL 执行接口。
- renderer：文献工作台与阅读组件；无 Node、磁盘、数据库权限。
- shared/contracts.ts：序列化数据契约，矩形坐标绑定 PDF 哈希与页码。

## 本地数据

Electron userData/library：SQLite 数据库与按哈希保存的 objects/ 原始 PDF。路径不进入 renderer 的 Paper 数据。主库 schema 5 的 saved_references 表保存独立的搜索书目快照，按规范化结果 DOI 去重，保留来源 retrievedAt 与 savedAt；保存书目不创建 Paper、PDF 对象或阅读位置，离线读取直接来自 SQLite。独立 research.sqlite 保存机器绑定的加密密钥和期刊查询缓存；不进入文献备份或引用导出，不作为论文书目真源。科研缓存版本 0→1 在启动事务内一次性失效前版分区缓存，保留加密密钥；新版安全缓存重启不清空，不依赖解密或自动联网。文件导入先校验再托管，重复基于原文内容而不是文件名。阅读位置与全部结构化知识持久化。

备份为版本化 manifest + 原文目录，恢复校验字段、关系和 PDF 哈希，再事务替换记录；自动留下恢复前备份。删除为软删除，备份须保留可恢复的原文和记录。数据库 schema version 5，建库及 v1→v2→v3→v4→v5 迁移均在事务内执行；拒绝较新版本。v4→v5 不重写记录，仅提升版本以允许 OpenAlex 来源的 savedReferences，并使旧版拒绝误读。备份 manifest 的 schemaVersion 为 5（formatVersion 仍为 1），专题笔记、旧版来源哈希与 savedReferences 一并备份；兼容恢复 schema 2/3/4 备份，schema 2/3 缺失的已保存书目按空集合恢复，schema 4 保留原书目。恢复前严格校验书目内容、来源时间和唯一标识，再与库内记录一起事务替换。全文索引为可重建派生数据，不纳入目录备份；恢复后清空并显式重建，避免陈旧命中。后续增加备份压缩/加密与更多版本迁移。导出限制扩展名、拒绝受管理库目录及链接路径，通过排他创建拒绝覆盖已有文件。

## 前后端职责与独立阅读场景

- [App](<../src/renderer/App.tsx>) 只负责组装桌面适配器并注入 QiduAPI。界面组件不访问 window.qidu；[LibraryWorkspace](<../src/renderer/features/library/LibraryWorkspace.tsx>) 负责文献库、学术搜索与阅读场景切换；[AcademicSearchScene](<../src/renderer/features/library/AcademicSearchScene.tsx>) 提供应用内检索、已保存书目与网页搜索标签：结果详情/分页、书目保存、本地 PDF 关联及已有文献差异确认通过窄 API 调用主进程；五个网页入口通过受控 API 驱动主进程独立 WebContentsView；renderer 仅显示工具栏并提供网页区域坐标，远程网页不获得本地 QiduAPI。库与搜索切换时保留挂载状态，隐藏库使用 hidden/inert 隔离焦点，草稿退出保护继续生效，[LibraryEditors](<../src/renderer/features/library/LibraryEditors.tsx>)/[LibraryControls](<../src/renderer/features/library/LibraryControls.tsx>) 分别负责编辑交互与库控件。
- [ReaderWorkspace](<../src/renderer/features/reader/ReaderWorkspace.tsx>) 管理独立阅读区的最多 8 个文献标签，按 Paper id 去重、按 id+sha256 绑定 [PdfReader](<../src/renderer/features/reader/PdfReader.tsx>) 会话。返回库和切换标签保留每篇页码、缩放、检索及草稿；隐藏会话使用 hidden/inert，暂停页面画布和快捷键响应。仅活动文献挂载 PdfPage；关闭才销毁文档任务和 worker。关闭草稿需确认，保存锁覆盖切换/关闭/返回；关闭或返回先等待页码写入与快照刷新，再销毁会话或切换场景，刷新失败保留标签和草稿。已保存笔记的干净编辑器随快照同步，脏稿保留；更新已有笔记前读取已存正文核对基线，变更或删除时拒绝覆盖并提供载入版本/另存入口。此核对沿用两次 IPC，不构成跨窗口的原子比较写入。恢复备份、移入回收站先通过阅读会话 guard。原文身份变化时旧草稿停写，不绑定到替代 PDF。进入阅读后隐藏管理外壳，目录、笔记与批注按需出现；阅读会话不新增数据库表、IPC 或磁盘权限。
- [desktop-api](<../src/renderer/services/desktop-api.ts>) 是 renderer 的传输适配器，逐方法转发共享契约；main 仍独占文件和 SQLite，preload 仍提供受控 IPC。未来替换另一适配器需单独设计文件选择、网络鉴权和部署。
- 当前是前后端代码/职责分离与阅读界面独立，保持一个离线桌面安装，不新增 HTTP 服务。详见 [ADR 0002](<adr/0002-frontend-reader-separation.md>)。

## 应用内检索与书目工作流

- AcademicSearchService 仅请求固定的 https://api.crossref.org/works 或 https://api.openalex.org/works，匿名 GET 且省略凭据。renderer 提交检索词、模式、来源和页码；AcademicDiscoveryService 校验后协调候选检索。每次最多 100 条候选，题名模式规范化全文题名核对，关键词模式用共享拆词器要求所有词出现在题名或摘要，按题名匹配词数排序，本地每页 20 条（最多 5 页）。页面 total 是本次筛选后数量，sourceTotal 单独记录来源候选估算，checkedCandidates 标明检查范围；零匹配不宣称全库不存在。只展示有 DOI 的记录，跳过无法满足当前书目身份契约的候选。中文自动拆词公开显示，空格分隔覆盖自动拆词；不声称语义匹配或自动跨语言扩展。每来源 500 ms 最小间隔、10 秒超时、2 MiB 响应上限，拒绝重定向并校验状态/JSON。Crossref JATS 和 OpenAlex 逆索引摘要转为有界纯文本；来源页缓存 60 秒/64 页索引/200 条记录，discovery 另最多持有 200 条可供操作的匹配结果，来源缓存互相隔离。匿名额度、字段和限流以来源当前规则为准。
- 保存、打开来源、关联 PDF、补全请求携带结果 ID 与来源 `retrievedAt`。主进程从已保存快照或自身搜索缓存解析结果，并核对来源时间，不接受 renderer 提交的任意书目内容。已有 Paper 补全另携带期望 `updatedAt`；提交前文献已变化则要求重新查看差异，避免用陈旧对照覆盖新编辑。
- AcademicSearchWorkflow 先按 DOI 核对身份；本地无 DOI 时要求可靠正式题名规范化一致，个人名称与文件名不作为身份证据。已知版本冲突、预印本混用正式出版字段或 PDF 身份冲突均拒绝。来源缺字段保留已有值，补全只更新书目字段和识别状态，个人名称、专题、标签、收藏、阅读状态、笔记、批注与 PDF 保留。
- 关联 PDF 由用户选择本地文件，先读取与识别，再导入同一份已核验字节；按 SHA-256 复用已有文献，回收站重复项要求先恢复。书目关联不自动抓取全文；内置浏览器另外支持用户触发的 PDF 下载，再显式导入本地库；扫描 OCR 未接入。Crossref 覆盖与响应字段以来源实际数据为准。

## 安全

本地 BrowserWindow sandbox:true、contextIsolation:true、nodeIntegration:false；禁止本地窗口远程导航与新窗口，拒绝网站权限。只加载已构建本地入口，CSP限制脚本/网络。IPC 验证窗口与 frame 来源，主进程再校验字段；文件路径只能来自用户系统对话框或 preload 对真实磁盘 File 调用 webUtils.getPathForFile；后者不接受路径字符串或内存伪 File。主进程验证绝对路径、普通 PDF 文件和导入批次参数。期刊查询仅发送期刊名和密钥，拒绝重定向、超限响应和包含明文或 URI 编码凭据的返回字段；安全存储不可用时不降级为明文。PDF.js worker 和字体/映射/wasm随构建离线分发。

内置浏览器使用独立持久 session（persist:qidu-academic-browser）的 WebContentsView，无 preload、Node、QiduAPI 或网站权限。支持普通 HTTP / HTTPS 网页、DOI 与出版社跳转、机构登录及跨站网页框架；五个学术来源仅作为搜索入口和页面来源标签，不再是导航白名单。文件、脚本及外部应用协议不能作为主页面导航；Chromium 继续负责同源、证书与混合内容规则，页面资源不再被统一的 HTTPS-only 请求过滤器截断。弹出网页链接改在当前 view 打开。网页框架仅由主进程管理；切换场景、打开本地弹窗时隐藏，窗口销毁时清理 view。网站 cookies/存储保留在独立本机会话，不纳入文献备份。下载仍落独立临时目录，通过 200 MB 限制和 PDF 文件头检查；renderer 只拿下载 ID，不拿磁盘路径。显式导入复用原有文件操作锁与导入批次流程，另存拒绝覆盖、受管理库目录及链接路径。退出应用清理临时下载；本地窗口的来源限制和 IPC 身份校验保持不变。

## 边界与演进

先模块化单应用，不拆微服务/插件平台。LibraryService 无 Electron 依赖，可在临时目录做自动化数据测试。全文索引采用按原文哈希/页号保存的 SQLite 文本页，literal 大小写无关检索返回页码与上下文（最多 200 页命中）；当前不是 FTS 排名或分词检索。显式批量索引依次解析活动 PDF，可在文献之间取消；每文献最多 10,000 页、每页 1,000,000 字符、总量 32,000,000 字符。PDF 内搜索复用当前文档提取结果，Range 高亮是临时视觉层，不写入永久批注。引文格式、元数据提供器与 AI 后续在明确定义服务边界扩展，不在阅读组件内调用网络/模型。P2.1 增加最多 8 个保留会话的阅读标签，仅活动文献绘制单页画布；滚动虚拟页仍待后续专业阅读里程碑。
