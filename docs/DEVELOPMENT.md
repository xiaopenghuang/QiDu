# 开发记录

## 2026-11-26 · 桌面级设置中心重构（左侧导航双栏布局 + 视觉主题预览 + 存储迁出 C 盘 + 科研 Agent 快捷入口）

- 将原先狭长单列折叠的「设置」弹窗彻底升级为双栏桌面级设置中心（[LibrarySettings.tsx](<../src/renderer/features/library/LibrarySettings.tsx>)、[library-settings.css](<../src/renderer/features/library/library-settings.css>)、[WatchFolderSettings.tsx](<../src/renderer/features/library/WatchFolderSettings.tsx>)、[TranslationSettings.tsx](<../src/renderer/features/library/TranslationSettings.tsx>)、[ResearchSettings.tsx](<../src/renderer/features/research/ResearchSettings.tsx>)）：
  - **左侧导航栏 + 右侧分组卡片**（`860×640` 桌面比例，支持浅/深双主题与窄屏响应式）：划分为「外观与常规」「存储与备份」「翻译引擎」「学术与分区」「科研 Agent」五大清晰板块，移除生硬的 `<details>` 折叠堆叠（同时保留组件非嵌入模式以 100% 兼容既有单测）。
  - **外观与常规**：提供三张可视化微型界面主题预览卡（静墨纸白 / 静墨深岩 / 跟随系统）与高频快捷键速查表。
  - **存储与备份**：直接呈现文献库/数据库存储位置、C 盘状态徽章及「迁移至非 C 盘目录…」入口；整合展开式自动监听文件夹配置，并将备份/恢复/导入旧版 JSON 升级为带图标与说明的清晰操作行。
  - **翻译 / 学术 / 科研 Agent**：翻译引擎与 easyScholar 分区配置直展即用；新增「科研 Agent」总览页签，可一眼查看当前推理模型与协议、直接切换 4 档权限与文献库防误改开关、选择实验工作区或一键进入完整模型/记忆设置弹窗。
  - **界面减噪与视觉精细化**：新增通用悬停问号提示组件（[HelpTip.tsx](<../src/renderer/components/HelpTip.tsx>)），大幅精简主设置与栖研设置中的常驻小字说明并将存储路径操作文案中性化为「更换存储位置…」；文献列表期刊分区标签（[JournalRankingTags.tsx](<../src/renderer/features/research/JournalRankingTags.tsx>)、[publication-model.ts](<../src/renderer/features/research/publication-model.ts>)）按权威优先级（中科院 Top/大类 → SCI/SSCI → CCF → IF → EI）固定展示最多 4 项核心标签 + `+N` 悬浮溢出胶囊（详情面板保留全部指标），消除行高参差不齐；首页顶栏（[LibraryWorkspace.tsx](<../src/renderer/features/library/LibraryWorkspace.tsx>)、[LibraryControls.tsx](<../src/renderer/features/library/LibraryControls.tsx>)、[library-workspace.css](<../src/renderer/features/library/library-workspace.css>)）将裸字符箭头 `‹ / ›` 替换为标准侧栏/详情面板 SVG 图标并统一工具按钮高度与边框视觉。
  - **全文精译超时修复与 Agent 品牌定名「栖研」**：将 `callModelStreaming` 固定 60s 总时长定时器升级为「90s 流式无输出空闲超时（收到任意 chunk 自动续期）+ 300s 总上限」，`translateDocPage` 改用 `reasoningEffort: 'auto'`（避免对中转/Anthropic 强行开启思考预算）并自动按「≤10 段 / ≤3600 字」拆批翻译且支持失败减半自动重试，同时将 `translation.ts` 的 `AI_TIMEOUT_MS` 放宽至 65s（[harness.ts](<../src/main/agent/harness.ts>)、[translation.ts](<../src/main/translation.ts>)）；全界面用户可见 Agent 品牌名称统一更名为「栖研」（与「栖读」呼应）。
  - **文献内「栖研」侧栏重构、跨视图实时流式同步、划词问栖研与自主 PDF 批注**：
    - **跨视图实时流同步**：`AgentSessionDetail` 新增实时运行快照 `activeRun`（含 `streamingText`、`streamingReasoning`、`toolCalls`、`pendingApproval`），阅读器切回论文页或重新展开右侧 AI 面板时自动拉取并挂载进行中的流式回答，不再出现回答结束前白屏（[agent.ts](<../src/shared/agent.ts>)、[harness.ts](<../src/main/agent/harness.ts>)、[AgentChatView.tsx](<../src/renderer/features/agent/AgentChatView.tsx>)、[PdfReader.tsx](<../src/renderer/features/reader/PdfReader.tsx>)）。
    - **单行精简侧栏 + 划词一键「问栖研」**：将阅读器右侧 AI 顶栏由两行控件合并为单行分段开关（`栖研 / 速览` + 会话下拉 + 图标化新建/设置），隐藏紧凑输入框上方常驻的 5 枚技能方框改由 `/` 快捷触发；PDF 划词浮窗新增「✦ 问栖研」按钮，点击自动展开右侧栖研面板并在输入框挂载可移除的 `p.X` 引文胶囊（[ReaderSideTools.tsx](<../src/renderer/features/reader/ReaderSideTools.tsx>)、[ReaderSelectionPopover.tsx](<../src/renderer/features/reader/ReaderSelectionPopover.tsx>)、[agent.css](<../src/renderer/features/agent/agent.css>)）。
    - **栖研自主操作文献（`annotate_paper` 工具）与 `/SCI 润色` 技能**：在主进程新增基于 `pdfjs-dist` 坐标变换的精确文本坐标定位器 `locatePdfQuoteRects`（[pdf-pages.ts](<../src/main/agent/pdf-pages.ts>)）与第 19 项内置工具 `annotate_paper`（[tools.ts](<../src/main/agent/tools.ts>)），支持栖研按语义配色（黄-核心结论 / 蓝-方法公式 / 绿-实验数据 / 粉-局限质疑）直接在 PDF 原文精确坐标上添加高亮/下划线/波浪线与中文批注（严格绑定 `sha256 + page + rects`，不改原始 PDF，`workspace_auto` 自动放行，实时刷新页面显示并支持一键「撤销写入」）；新增内置 `/SCI 润色` 技能，吸收 Manchester Academic Phrasebank 规范支持学术英译、去中式表达与审稿人回复润色。
  - **栖研联网检索闭环（网页搜索 + 网页/GitHub 正文读取 + arXiv 检索 + 开放获取 PDF 一键入库）**：
    - 新增主进程联网引擎 [web.ts](<../src/main/agent/web.ts>)（全链路 SSRF 防护拦截本机/内网/云元数据 IP 及重定向跳转、超时与响应体积上限），内置工具总数扩展至 **22 项**（[tools.ts](<../src/main/agent/tools.ts>)、[harness.ts](<../src/main/agent/harness.ts>)、[index.ts](<../src/main/index.ts>)）：
      - `web_search`：通用网页搜索（Bing RSS 优先 + DuckDuckGo HTML 自动回退，无额外 API Key，国内网络友好）。
      - `fetch_webpage`：抓取并清洗公网网页正文（去脚本/导航噪声、自动将 GitHub 仓库/文件链接转为 `raw.githubusercontent.com` 直读 README 或源码，支持 `startOffset` 分页）。
      - `search_online_literature` 扩展支持 `source: 'arxiv'`（官方 arXiv Atom API，返回摘要、分类、DOI 与直链 `pdfUrl`）。
      - `download_open_access_pdf`：需人工审批的写入工具，校验 `%PDF-` 魔数后经 `ImportBatchRunner` 直接导入栖读本地文献库（自动 `sha256` 去重 + 触发后台元数据与全文索引，入库后可立刻精读与批注）；新增 [agent-web.test.ts](<../tests/agent-web.test.ts>) 覆盖全链路单测。
  - **个人科研知识库闭环（读完即沉淀 → 统一检索 → SCI 写作风格卡）**：
    - 新增统一知识检索模块 [knowledge.ts](<../src/main/agent/knowledge.ts>)，不新增冗余数据表，直接将既有「PDF 彩色批注」「论文/专题笔记」「持久化对比矩阵」「长期科研记忆」四大知识源整合为单一排序检索与语义筛选引擎（支持按颜色如 `pink` 局限性、专题、论文过滤，自动附带 `[paper:<id>|p.X]` 出处）。
    - 新增两项高杠杆工具（内置工具总数 24 项，[tools.ts](<../src/main/agent/tools.ts>)、[harness.ts](<../src/main/agent/harness.ts>)）：`search_knowledge_base`（统一跨源知识召回）与 `update_comparison_matrix`（精读后一键沉淀核心维度与页码进持久化对比矩阵，`workspace_auto` 自动放行并支持 `undoWrite` 逐格回滚）。
    - 在「栖研设置 → 记忆库」新增 4 套可一键置顶并自定义微调的 **SCI 写作风格卡与术语模板**（工程/能源顶刊、AI 顶会、审稿意见回复 Rebuttal、学科术语符号表，[agent.ts](<../src/shared/agent.ts>)、[AgentSettingsDialog.tsx](<../src/renderer/features/agent/AgentSettingsDialog.tsx>)）；写作/润色技能运行时置顶记忆预算提升至 3600 字并优先保障写作偏好与术语表完整注入；新增 [agent-knowledge.test.ts](<../tests/agent-knowledge.test.ts>) 覆盖检索、矩阵沉淀与一键撤销闭环。

## 2026-11-27 · 全仓库工程化目录规整与前后端/领域分层重构

- 按工程化标准完成三阶段渐进式重构并新增架构说明文档 [ARCHITECTURE.md](<./ARCHITECTURE.md>)，严格保持 `src/main`（后端）/ `src/preload`（桥接）/ `src/shared`（契约）/ `src/renderer`（纯前端）四层物理分离：
  - **阶段 1（栖研 Agent 模块化与独立 `skills/` 目录）**：新增根目录标准技能文件夹 `skills/<id>/SKILL.md`（6 套内置技能独立维护，构建脚本 [build.mjs](<../scripts/build.mjs>) 自动随产物拷贝至 `dist/skills/`，运行时由 [skills-loader.ts](<../src/main/agent/skills-loader.ts>) 读取）；将 1783 行的单体 `tools.ts` 拆分为 `src/main/agent/tools/` 下 5 个领域工具模块（`library-tools` / `knowledge-tools` / `online-tools` / `translate-tools` / `workspace-tools` + `types` + `index`）；从 `harness.ts` 剥离纯提示词构建模块 [prompts.ts](<../src/main/agent/prompts.ts>)；将 `src/shared/agent.ts` 拆分为 `src/shared/agent/{types,skills,style-presets,citations}.ts`；清理根目录历史残留的 `undefined/` 临时目录，并新增 [agent-skills.test.ts](<../tests/agent-skills.test.ts>)。
  - **阶段 2（后端 `src/main/` 领域目录归档）**：将原先平铺在 `src/main/` 根目录的 38 个后端文件按职责归档至 `academic/`、`browser/`、`library/`、`metadata/`、`translation/` 五大领域目录（与 `agent/` 并列，`index.ts` 保持简洁主入口），并完成全库 66 个文件 139 处导入路径重构。
  - **阶段 3（前端巨型组件与样式表拆分）**：将 5350 行的 `agent.css` 保持级联顺序拆分为 `src/renderer/features/agent/styles/` 下 5 个分域样式文件；从 `AgentSettingsDialog.tsx` 与 `AgentChatView.tsx` 拆出 [AgentMemorySettingsPanel.tsx](<../src/renderer/features/agent/components/AgentMemorySettingsPanel.tsx>)、[AgentSkillsSettingsPanel.tsx](<../src/renderer/features/agent/components/AgentSkillsSettingsPanel.tsx>)、[AgentArtifactShelf.tsx](<../src/renderer/features/agent/components/AgentArtifactShelf.tsx>)。

## 2026-11-30 · GitHub 外部 `SKILL.md` 技能包热加载与资源渐进式读取

- 补齐外部技能生态最后一公里，实现从 GitHub 下载/克隆标准 Agent Skill 文件夹即放即用（[skills-loader.ts](<../src/main/agent/skills-loader.ts>)、[harness.ts](<../src/main/agent/harness.ts>)、[knowledge-tools.ts](<../src/main/agent/tools/knowledge-tools.ts>)、[AgentSkillsSettingsPanel.tsx](<../src/renderer/features/agent/components/AgentSkillsSettingsPanel.tsx>)）：
  - **标准 GitHub `SKILL.md` 兼容与目录热发现**：兼容 `name`/`description` 及多行 YAML frontmatter，自动扫描 `<数据目录>/skills/` 与当前实验工作区的 `skills/`、`.qidu/skills/`（支持单技能目录及整仓库 `git clone` 嵌套 `<repo>/skills/<name>/SKILL.md`），无需重启即可通过 `agentListCustomSkills()` 同步至 `/` 技能菜单。
  - **附带 `references/`、`scripts/` 渐进式按需读取**：扫描技能文件夹内附带参考文档与脚本清单并在触发技能时注入目录索引；新增第 25 项只读工具 `read_skill_file`（严格路径沙箱防穿越），让栖研按需查阅技能自带参考文档与模板。
  - **一键入口**：新增 `agentOpenSkillsDir` IPC，在「栖研设置 → 技能」提供「打开技能文件夹」与「刷新扫描」按钮，并自动生成 `README.txt` 放置说明。
- **Windows 单文件图形安装程序（Inno Setup 6）**：新增 [qidu.iss](<../scripts/inno/qidu.iss>) 与 [package-setup-inno.mjs](<../scripts/package-setup-inno.mjs>)（`npm run package:setup`），可基于已校验离线包一键编译带中文图形向导、自选磁盘路径、桌面/开始菜单快捷方式及安全卸载（保留用户文献库）的单文件 `Qidu-Setup-*.exe`。

## 2026-11-25 · 科研 Agent 本地执行内核：非 C 盘工作区、4 档权限模式、6 项文件/命令原语与产物内联预览

- 面向「复现论文算法并看图、复现并编译 LaTeX 排版 PDF、减少系统盘占用」的深度科研诉求，为原生科研 Agent 补齐类似 Claude Code / Codex 的本地受控执行内核与非系统盘存储管理（[src/shared/agent.ts](<../src/shared/agent.ts>)、[src/shared/contracts.ts](<../src/shared/contracts.ts>)、[src/main/agent/workspace.ts](<../src/main/agent/workspace.ts>)、[src/main/agent/tools.ts](<../src/main/agent/tools.ts>)、[src/main/agent/harness.ts](<../src/main/agent/harness.ts>)、[src/main/storage-config.ts](<../src/main/storage-config.ts>)、[src/main/index.ts](<../src/main/index.ts>)、[src/preload/index.ts](<../src/preload/index.ts>)、[src/renderer/services/desktop-api.ts](<../src/renderer/services/desktop-api.ts>)、[ResearchAgentScene.tsx](<../src/renderer/features/agent/ResearchAgentScene.tsx>)、[AgentChatView.tsx](<../src/renderer/features/agent/AgentChatView.tsx>)、[AgentSettingsDialog.tsx](<../src/renderer/features/agent/AgentSettingsDialog.tsx>)、[agent.css](<../src/renderer/features/agent/agent.css>)）：
  - **4 档可切换权限模式 + 文献库保护底线**：扩展 `writePolicy` 为 `readonly`（纯只读）/ `ask`（审批模式·默认）/ `workspace_auto`（工作区自动：工作区内文件读写、写笔记及常规科研命令如 `python`/`xelatex`/`pdflatex`/`rg`/`node`/`java` 自动放行，删除/安装/越界命令仍弹窗审批）/ `full`（完全开放：免审批直接运行 + 顶栏橙色警示条与一键切回）。内置 `protectLibrary` 保护开关（默认开启），防止命令或写入直接篡改栖读原始 PDF 文献库与内部 SQLite 数据库。
  - **6 项科研实验工作区工具（内置工具总数升至 18 项）**：新增 3 项只读工具（`list_workspace_files`、`read_workspace_file`、`grep_workspace`）与 3 项写入/执行工具（`write_workspace_file`、`edit_workspace_file`、`run_command`）；`run_command` 在 Windows 上通过 UTF-8 PowerShell 执行，支持单条命令超时（10–600s）与停止按钮进程树终止（`taskkill /T /F`），并在执行前后自动扫描工作区变更，收集新生成的 `.png`/`.svg`/`.jpg`/`.webp` 图表（内联预览与点击放大灯箱）及 `.pdf`/`.tex`/`.csv` 产物（一键打开或定位所在目录）。
  - **非系统盘工作区与 C 盘减负引导指针**：科研实验工作区由用户在顶栏或设置页主动选择（建议 D/E/I 盘，绝不在 C 盘静默落大文件）；新增 [storage-config.ts](<../src/main/storage-config.ts>)，支持在「Agent 设置 → 行为与画像」查看当前数据目录是否位于系统盘并一键将文献库与数据库安全拷贝迁移至非 C 盘目录，C 盘仅留几 KB 的 `storage-config.json` 指针（保留 `QIDU_DATA_DIR` 隔离优先权）。
- **验证**：`npm run check`、`npm run build`、`npm test` 全绿通过（新增 [agent-workspace.test.ts](<../tests/agent-workspace.test.ts>) 覆盖路径越界与文献库保护、命令风险分级、真实脚本产物采集、非系统盘指针迁移与 `workspace_auto` 端到端免审批闭环，以及 [frontend-api.test.ts](<../tests/frontend-api.test.ts>) 4 项新 IPC 转发用例）。
- **界面与同步修补**：修复设置弹窗内「接口协议」与「权限模式」卡片继承全局按钮 `white-space: nowrap` 导致描述文字穿模溢出的问题（[agent.css](<../src/renderer/features/agent/agent.css>)）；增大阅读器「全文译文」引擎下拉框行高与截断长度避免压字/截断（[reader.css](<../src/renderer/features/reader/reader.css>)、[PdfReader.tsx](<../src/renderer/features/reader/PdfReader.tsx>)）；通过 `qidu:agent-settings-changed` 实时广播及标签页激活刷新，彻底解决已打开 PDF 标签页在切换 Agent 模型后仍显示旧模型名的问题（[AgentSettingsDialog.tsx](<../src/renderer/features/agent/AgentSettingsDialog.tsx>)、[ResearchAgentScene.tsx](<../src/renderer/features/agent/ResearchAgentScene.tsx>)、[ReaderSideTools.tsx](<../src/renderer/features/reader/ReaderSideTools.tsx>)、[PdfReader.tsx](<../src/renderer/features/reader/PdfReader.tsx>)）。

## 2026-11-25 · 方案 B：版面还原·公式图表无损的全文译文对照与双语 PDF 导出引擎

- 针对科研英语精读中「侧栏对照割裂、数学公式和图表丢失、缺少正式排版双语对比稿」的痛点，在零 Python/Docker 与零新增 npm 依赖前提下，原生搭建学术 PDF 版面级全文翻译与矢量 PDF 导出系统（[src/shared/pdf-layout.ts](<../src/shared/pdf-layout.ts>)、[src/shared/doc-translation.ts](<../src/shared/doc-translation.ts>)、[src/main/translation.ts](<../src/main/translation.ts>)、[src/main/doc-pdf-export.ts](<../src/main/doc-pdf-export.ts>)、[pdf-page-extract.ts](<../src/renderer/features/reader/pdf-page-extract.ts>)、[PdfTranslationOverlay.tsx](<../src/renderer/features/reader/PdfTranslationOverlay.tsx>)、[PdfPage.tsx](<../src/renderer/features/reader/PdfPage.tsx>)、[ContinuousPdfPages.tsx](<../src/renderer/features/reader/ContinuousPdfPages.tsx>)、[PdfReader.tsx](<../src/renderer/features/reader/PdfReader.tsx>)、[reader.css](<../src/renderer/features/reader/reader.css>)）：
  - **学术版面解析与公式/图表精准保护引擎**（[pdf-layout.ts](<../src/shared/pdf-layout.ts>)）：通过 X 坐标水平投影直方图自动识别双栏论文（跨栏标题/摘要 → 左栏 → 右栏有序阅读，绝不串栏）；结合数学字体族（`CMMI/CMSY/CMEX/Symbol/STIX` 等）、数学符号密度、右侧方程编号与表格数值行特征，自动保护行间公式、图表坐标轴与数据表格原样不动，仅提取纯正文/章节标题/图表题注矩形坐标，并支持自动识别 `References / 参考文献` 起始位以便按需跳过。
  - **阅读器原版面译文层 + 连续滚动左右双语对照**：阅读器工具栏新增「全文译文」快捷栏，支持在 **`原文` / `双语对照（左原文 | 右译文水平 1:1 同步滚动）` / `原版面译文`** 三态间瞬切；鼠标悬停任意段落两侧同步联动高亮；按 `sha256` 持久化至 `translation.sqlite`（`doc_translation_pages` 表），支持一键翻译全文、仅译当前页、随时暂停与断点续译。
  - **正式排版译文 / 双语对照 PDF 导出（不修改原始 PDF）**：主进程利用 Electron 内置离屏 Chromium `printToPDF` 矢量排版引擎（[doc-pdf-export.ts](<../src/main/doc-pdf-export.ts>)），支持一键导出 **`双语对照 PDF`（左原页 | 右译文页水平齐平）**、**`中文译文 PDF`（保留高清图表公式 + 矢量可选中中文）** 与 **`交替打印 PDF`（奇页原文 / 偶页译文）**。
  - **科研 Agent 全文版面翻译闭环（`translate_paper_layout` 工具 + 整页批量精译）**（[tools.ts](<../src/main/agent/tools.ts>)、[harness.ts](<../src/main/agent/harness.ts>)、[pdf-pages.ts](<../src/main/agent/pdf-pages.ts>)、[AgentChatView.tsx](<../src/renderer/features/agent/AgentChatView.tsx>)、[PdfReader.tsx](<../src/renderer/features/reader/PdfReader.tsx>)）：阅读器「全文译文」下拉框置顶新增「✦ 科研 Agent · 整页精译」（单页合并 1 次结构化 JSON 请求，自动复用三协议中转配置与置顶术语记忆，并清洗 IPC 报错前缀）；科研 Agent 新增第 11 项内置受控工具 `translate_paper_layout`（批准后在主进程执行双栏与公式保护解析、逐页精译并直写 `doc_translation_pages`），对话工具卡片内置「✦ 双语对照阅读」直跳按钮，一键衔接阅读器双语对照与双语 PDF 导出。
- **验证**：`npm run check`、`npm run build`、`npm test` 全绿通过（新增 [pdf-layout.test.ts](<../tests/pdf-layout.test.ts>)、[agent-harness.test.ts](<../tests/agent-harness.test.ts>) Agent 全文版面翻译与术语记忆注入单测、[frontend-api.test.ts](<../tests/frontend-api.test.ts>) 5 项新 IPC 转发用例），并在隔离克隆库上对真实英文学术 PDF 完成「双语对照 / 原版面译文」原生 Electron 实机截图复核。

## 2026-11-25 · Phase 3 切片 3D：整页双语对照阅读、监听文件夹自动入库与 Agent 写入一键撤销

- 补齐日常高强度英文精读、批量下载零摩擦入库以及 Agent 写入可逆审计三大科研效率拼图（[src/shared/watch-folder.ts](<../src/shared/watch-folder.ts>)、[src/main/watch-folder.ts](<../src/main/watch-folder.ts>)、[src/shared/agent.ts](<../src/shared/agent.ts>)、[src/main/agent/tools.ts](<../src/main/agent/tools.ts>)、[src/main/agent/harness.ts](<../src/main/agent/harness.ts>)、[src/main/index.ts](<../src/main/index.ts>)、[WatchFolderSettings.tsx](<../src/renderer/features/library/WatchFolderSettings.tsx>)、[LibrarySettings.tsx](<../src/renderer/features/library/LibrarySettings.tsx>)、[LibraryWorkspace.tsx](<../src/renderer/features/library/LibraryWorkspace.tsx>)、[PdfReader.tsx](<../src/renderer/features/reader/PdfReader.tsx>)、[ReaderSideTools.tsx](<../src/renderer/features/reader/ReaderSideTools.tsx>)、[AgentChatView.tsx](<../src/renderer/features/agent/AgentChatView.tsx>)）：
  - **阅读器「整页双语对照」模式**：右侧翻译栏升级为「划词翻译 / 整页双语对照」双模式；自动按行距将当前 PDF 页面拆分为自然段并逐段对照翻译（支持勾选「随翻页同步」、随时停止、强制重译、每段一键复制与双语摘录笔记），复现页面直接命中内存与 SQLite 翻译缓存。
  - **监听文件夹自动入库**：新增主进程 [WatchFolderService](<../src/main/watch-folder.ts>)（支持在「设置 → 自动监听文件夹导入」选择本地收件目录与默认归入专题）；自动等待 PDF 写入尺寸稳定后再去重入库并触发后台元数据补全与全文索引，不删除原始文件，实时通知界面刷新。
  - **Agent 写入可审计一键撤销**：在 `agent.sqlite` 新增 `agent_write_undos` 日志表，对 `save_paper_note`、`save_topic_note`、`update_paper_organization`、`save_research_memory` 四项写入工具自动记录回滚前快照与 `undoId`；对话内已完成的写入步骤卡片提供行内「撤销写入」按钮，一键还原并持久化「已撤销」状态。
- **验证**：`npm run check`、`npm run build`、`npm test` 全绿通过（新增 [watch-folder.test.ts](<../tests/watch-folder.test.ts>)、[agent-harness.test.ts](<../tests/agent-harness.test.ts>) Phase 3D 写入撤销全链路单测及 [frontend-api.test.ts](<../tests/frontend-api.test.ts>) 4 项新 IPC 转发用例），并完成原生 Electron 隔离库浅/深双主题实机截图复核。

## 2026-11-25 · Phase 3 切片 3C：论文写作级 `\cite{}` / GB/T 7714 导出闭环与 OpenAlex 双向引文脉络

- 打通「读完文献 → 综述对比 → 直接进稿件」与「一篇经典文献 → 溯源上游基础 + 追踪下游进展」两大高频科研工作流（[src/shared/manuscript-export.ts](<../src/shared/manuscript-export.ts>)、[src/shared/citation-graph.ts](<../src/shared/citation-graph.ts>)、[src/main/citation-graph.ts](<../src/main/citation-graph.ts>)、[src/shared/contracts.ts](<../src/shared/contracts.ts>)、[src/preload/index.ts](<../src/preload/index.ts>)、[src/renderer/services/desktop-api.ts](<../src/renderer/services/desktop-api.ts>)、[src/main/index.ts](<../src/main/index.ts>)、[CitationGraphPanel.tsx](<../src/renderer/features/research/CitationGraphPanel.tsx>)、[citation-graph.css](<../src/renderer/features/research/citation-graph.css>)、[LibraryWorkspace.tsx](<../src/renderer/features/library/LibraryWorkspace.tsx>)、[AgentChatView.tsx](<../src/renderer/features/agent/AgentChatView.tsx>)、[AgentMatrixView.tsx](<../src/renderer/features/agent/AgentMatrixView.tsx>)）：
  - **论文写作级一键导出（LaTeX + `.bib` & GB/T 7714—2015）**：新增纯确定性稿件转换引擎 [manuscript-export.ts](<../src/shared/manuscript-export.ts>)，自动生成无冲突 BibTeX 键（如 `Gu2024Mamba`）；科研 Agent 回复底栏新增「复制 LaTeX」（将 `[paper:id|p.X]` / `[p.X]` 合并转为 `\cite{k1,k2}` 并自动拼接配套 `.bib` 块）与「复制 GB/T 7714」（按首次出现顺序自动编号 `[1, 2]` 并在文末生成 GB/T 7714—2015 参考文献表）；文献对比矩阵工具栏新增「复制 LaTeX」，一键输出 `booktabs` 宏包学术对比表（含 `\cite{key}` 与特殊字符转义）+ 完整 `.bib`。
  - **OpenAlex 双向引文脉络（References + Cited By）**：新增主进程 [CitationGraphService](<../src/main/citation-graph.ts>)（经 `net.fetch` 访问 OpenAlex、10 分钟 TTL 缓存、严格参数与响应上限校验），文献库右侧详情新增「引文」页签（显式点击触发，遵循本地优先）；支持按 DOI/精确题名解析文献的参考文献（向后溯源）与施引文献（向前追踪），实时与本地文献库 DOI/题名比对并标出「本地已有」（点击直跳阅读），外部未入库文献支持一键「+ 存为书目」（直入 `saved_references`）或「开放 PDF / 打开网页」，支持按被引/年份排序与「仅看本地已有」筛选。
- **验证**：`npm run check`、`npm run build`、`npm test` 全绿通过（新增 [manuscript-export.test.ts](<../tests/manuscript-export.test.ts>)、[citation-graph.test.ts](<../tests/citation-graph.test.ts>) 及 [frontend-api.test.ts](<../tests/frontend-api.test.ts>) 2 项新 IPC 转发用例），并完成原生 Electron 隔离库浅/深双主题实机截图复核。

## 2026-11-25 · Phase 3 切片 3B：专题持久化「文献对比矩阵」（AI 自动填表 + 页码溯源 + 人工修订 + Markdown/CSV 导出）

- 解决跨论文调研中「每次聊天临时生成表格、换个会话就丢失且无法按自定义维度持续积累」的痛点，参考 Elicit / Notion Database 模式落地本地 SQLite 持久化的专题文献对比矩阵（[src/shared/agent.ts](<../src/shared/agent.ts>)、[src/shared/contracts.ts](<../src/shared/contracts.ts>)、[src/preload/index.ts](<../src/preload/index.ts>)、[src/renderer/services/desktop-api.ts](<../src/renderer/services/desktop-api.ts>)、[src/main/index.ts](<../src/main/index.ts>)、[src/main/agent/harness.ts](<../src/main/agent/harness.ts>)、[AgentMatrixView.tsx](<../src/renderer/features/agent/AgentMatrixView.tsx>)、[ResearchAgentScene.tsx](<../src/renderer/features/agent/ResearchAgentScene.tsx>)、[agent.css](<../src/renderer/features/agent/agent.css>)）：
  - **独立表结构持久化（不触碰 `library.sqlite`）**：在 `agent.sqlite` 新增 `agent_matrix_schemas` 与 `agent_matrix_cells` 表，按 `library` 或 `collection:<id>` 专题独立持久化列模板（默认预置「研究问题 / 核心方法 / 数据集与工况 / 基线与核心指标 / 局限与启发」5 列，支持自由增删改列与提炼提示）与每个单元格的文本、页码数组及来源标记（`agent` / `user`）。
  - **单篇与批量 AI 提炼 + 严格原文页码溯源**：支持单行一键「AI 提炼」及工具栏「AI 填充未填 (N)」逐篇批量提取（带实时进度与随时停止）；后端优先读取本地全文索引与用户笔记/批注（未索引时自动回退主进程 `pdfjs-dist` 提取），经当前配置协议返回结构化 JSON，自动校验并过滤越界页码，单元格内生成可点击的 `[p.X]` 出处芯片，点击直跳对应 PDF 页码。
  - **行内双击/点击编辑与论文投稿导出**：任意单元格点击即可手动修订要点与页码（清空自动删除记录）；支持固定首列横向滚动、专题切换与关键词检索、一键复制 Markdown 对比表（可直接贴入综述草稿或飞书/Notion）以及带 UTF-8 BOM 的 Excel 兼容 CSV 文件下载。
- **验证**：`npm run check`、`npm run build`、`npm test` 全绿通过（新增 [agent-harness.test.ts](<../tests/agent-harness.test.ts>) 3B 矩阵持久化/AI 提炼/删列清理单测与 [frontend-api.test.ts](<../tests/frontend-api.test.ts>) 4 项新 IPC 转发用例），并完成原生 Electron 隔离库浅/深双主题实机截图复核。

## 2026-11-25 · Phase 3 切片 3A：多模态图表/公式视觉解读与导入自动后台全文索引

- 攻克科研 PDF 纯文本提取对「数学公式、实验图表、复杂跨栏表格」信息缺失以及新导入文献未建全文索引导致 Agent 漏召回的两大痛点（[src/shared/agent.ts](<../src/shared/agent.ts>)、[src/main/agent/protocols.ts](<../src/main/agent/protocols.ts>)、[src/main/agent/harness.ts](<../src/main/agent/harness.ts>)、[src/main/agent/pdf-pages.ts](<../src/main/agent/pdf-pages.ts>)、[src/main/automatic-text-index.ts](<../src/main/automatic-text-index.ts>)、[src/main/index.ts](<../src/main/index.ts>)、[ReaderSelectionPopover.tsx](<../src/renderer/features/reader/ReaderSelectionPopover.tsx>)、[PdfReader.tsx](<../src/renderer/features/reader/PdfReader.tsx>)、[ReaderSideTools.tsx](<../src/renderer/features/reader/ReaderSideTools.tsx>)、[AgentChatView.tsx](<../src/renderer/features/agent/AgentChatView.tsx>)、[agent.css](<../src/renderer/features/agent/agent.css>)）：
  - **三协议原生多模态 Vision 通道**：新增 `AgentImageAttachment`（严格校验 `png/jpeg/webp` base64 data URL 与大小上限，拒绝 SVG/非法载体），完整适配 `OpenAI Chat`（`image_url`）、`OpenAI Responses`（`input_image`）与 `Anthropic Messages`（base64 `image` 块）；历史对话仅对最近 2 轮含图消息发送图像载荷，更早轮次自动降级为 `[历史附图]` 文本占位并纳入上下文 Token 估算。
  - **阅读器框选一键「AI 解读图表 / 转 LaTeX / 转表格」+ 对话框贴图**：点击 PDF 区域框选批注气泡新增三枚多模态快捷按钮，自动高分辨率裁切当前选框、展开右侧科研 Agent 并携带 `[p.X]` 页码发起解读/转写；所有 Agent 输入框均支持 `Ctrl+V` 直接粘贴剪贴板截图并展示可移除缩略图与气泡附图。
  - **主进程自动后台全文索引队列**：新增单飞、代际隔离的 `AutomaticTextIndexQueue`（与 `AutomaticMetadataQueue` 对齐），导入新 PDF 立即静默排队建全量全文索引，启动后自动补全历史未索引文献，备份恢复与退出时安全 `reset/stop`，让全文搜索与 Agent 跨库检索开箱即用。
- **验证**：`npm run check`、`npm run build`、`npm test` 全绿通过（新增 [automatic-text-index.test.ts](<../tests/automatic-text-index.test.ts>) 与 [agent-harness.test.ts](<../tests/agent-harness.test.ts>) 三协议多模态 Vision 单测），并完成原生 Electron 隔离库实机截图复核。

## 2026-11-25 · 科研 Agent Harness 二期落地（长期研究记忆、自定义技能库、联网文献检索与学术 Markdown 渲染）

- 借鉴开源社区成熟 Agent 架构（`Letta/MemGPT` & `Hermes` 分层记忆、`Claude Code` 渐进披露自定义 Skill、`PaperQA2/OpenScholar` 本地优先+联网查漏补缺、`Stanford STORM` 大纲先行的深度综述），在保持 SQLite 单一真源、原始 PDF 不可变与写入审批门禁的前提下，完成科研 Agent 二期 4 项核心能力建设（[src/shared/agent.ts](<../src/shared/agent.ts>)、[src/shared/contracts.ts](<../src/shared/contracts.ts>)、[src/preload/index.ts](<../src/preload/index.ts>)、[src/main/index.ts](<../src/main/index.ts>)、[src/main/agent/tools.ts](<../src/main/agent/tools.ts>)、[src/main/agent/harness.ts](<../src/main/agent/harness.ts>)、[agent-markdown-parser.ts](<../src/renderer/features/agent/agent-markdown-parser.ts>)、[AgentMarkdown.tsx](<../src/renderer/features/agent/AgentMarkdown.tsx>)、[AgentChatView.tsx](<../src/renderer/features/agent/AgentChatView.tsx>)、[ResearchAgentScene.tsx](<../src/renderer/features/agent/ResearchAgentScene.tsx>)、[ReaderSideTools.tsx](<../src/renderer/features/reader/ReaderSideTools.tsx>)、[AgentSettingsDialog.tsx](<../src/renderer/features/agent/AgentSettingsDialog.tsx>)、[agent.css](<../src/renderer/features/agent/agent.css>)）：
  - **分层长期研究记忆（Core + Archival Memory）**：在独立 `agent.sqlite` 新增 `agent_memories` 表（分类：研究背景 / 课题结论 / 写作偏好 / 术语约定，区分用户维护与智能体沉淀）；置顶核心记忆按有界字符预算自动注入系统提示，归档记忆通过只读工具 `search_research_memory` 按需检索，新结论经 `save_research_memory` 人工审批后沉淀入库。
  - **自定义科研技能库（渐进披露 Progressive Disclosure）**：在 `agent.sqlite` 新增 `agent_skills` 表并内置 3 套一键科研模板（`公式核验` / `实验消融设计` / `投稿润色`），支持增删改与启用停用；已启用自定义技能与 5 项内置技能统一进入 `/` 技能面板、首页技能栏与阅读器侧栏，仅在被触发时才将指令注入上下文，避免长对话提示词膨胀。
  - **在线学术文献检索与书目存库工具**：复用主进程 `AcademicDiscoveryService`（OpenAlex / Crossref），新增只读工具 `search_online_literature` 与需人工审批的写入工具 `save_online_reference`（直接保存至 `saved_references` 并刷新本地库）；设置页新增显式「联网学术检索权限」开关（支持切换纯离线模式，关闭时直接从工具集剔除联网工具）。
  - **学术 Markdown 安全渲染器 + STORM 深度综述技能**：新增内置 `/深度综述`（`storm-review`，大纲先行 → 多视角检索 → 带出处成稿）；自研零 `dangerouslySetInnerHTML` 的 React AST 渲染器（[agent-markdown-parser.ts](<../src/renderer/features/agent/agent-markdown-parser.ts>)、[AgentMarkdown.tsx](<../src/renderer/features/agent/AgentMarkdown.tsx>)），支持标题层级、可横向滚动 GFM 论文对比矩阵表格（保护单元格内 `[paper:id|p.X]` 管道符不被误切）、代码块、引用块、列表与行内可点击 `[p.X]` / `[paper:<id>|p.X]` 溯源跳转芯片；Agent 设置弹窗升级为「接口与协议」「模型列表」「记忆库」「技能库」「行为与画像」5 栏结构并补齐深浅主题样式。
  - **上下文窗口管理、自动/手动 `/compact` 压缩与工具输出折叠**：在 `agent.sqlite` 新增 `agent_session_compactions` 表与中英学术友好的 Token 估算器（`estimateAgentTokens`）；设置页「行为与画像」支持设定上下文窗口上限（`32K / 64K / 128K / 200K` 或 `8K–1000K` 自定义）与自动压缩阈值（`65% / 75% / 85% / 仅手动`）；支持对话内随时输入 `/compact`、从 `/` 菜单或点击输入框实时占用环一键压缩，超过阈值自动调用当前协议模型将早期对话提炼为带 `[p.X]` 页码出处的结构化摘要（完整历史仍保留在界面中，并在压缩边界展示可展开的「早期对话压缩摘要」分隔条）；多轮工具调用自动折叠较早轮次的超长工具输出，按上下文预算装配活跃对话。
  - **多篇论文 `@` 精准提及对比与极简动态 Logo**：移除输入框底栏冗余按钮（保留键入 `@` 实时搜索多选论文/专题与键入 `/` 唤出技能及 `/compact`），主进程校验 `@` 提及并将精确 `paperId` 与元数据注入系统提示；将科研助手图标升级为去纯色底框的分层矢量动态 SVG 徽标（[AgentLogoMark.tsx](<../src/renderer/features/agent/AgentLogoMark.tsx>)，「流线栖羽」方案 A），支持静息呼吸、悬停舒翼与思考态金星旋转动效，并同步更新透明背景 PNG 资产。
- **验证**：`npm run check`、`npm run build`、`npm test` 全绿通过（新增 [agent-markdown.test.ts](<../tests/agent-markdown.test.ts>)、[agent-harness.test.ts](<../tests/agent-harness.test.ts>) 二期全链路记忆/技能/联网与离线门禁单测、以及 [frontend-api.test.ts](<../tests/frontend-api.test.ts>) 6 个新 IPC 转发单测），并完成原生 Electron 隔离库截图复核。

## 2026-11-25 · 科研助手极简动态首页与思考强度（Reasoning Effort）全链路支持

- 参考 Antigravity 等现代 Agent 工作区，精简科研助手首页信息密度并补齐思考强度与推理过程流（[src/shared/agent.ts](<../src/shared/agent.ts>)、[src/main/agent/protocols.ts](<../src/main/agent/protocols.ts>)、[src/main/agent/harness.ts](<../src/main/agent/harness.ts>)、[AgentChatView.tsx](<../src/renderer/features/agent/AgentChatView.tsx>)、[ResearchAgentScene.tsx](<../src/renderer/features/agent/ResearchAgentScene.tsx>)、[AgentSettingsDialog.tsx](<../src/renderer/features/agent/AgentSettingsDialog.tsx>)、[agent-suggestions.ts](<../src/renderer/features/agent/agent-suggestions.ts>)、[agent.css](<../src/renderer/features/agent/agent.css>)）：
  - **极简居中首页 + 动态打字机主标题**：移除重复出现 3 次的模型/范围胶囊、长段副标题与底部免责条，聚焦为松墨星羽呼吸徽标 + 随本地文献库动态轮播的打字机流光标题 + 居中万能输入框 + 单行 4 枚追光技能胶囊 + 极简 2 条灵感推荐与换一批按钮；顶栏仅保留会话、新对话与设置入口。
  - **思考强度（Reasoning Effort）跨 3 协议真实透传**：支持 `默认 / 低 / 中 / 高` 四档，输入框底栏与设置页「行为与画像」均可一键切换并落盘；按协议分别透传 `reasoning_effort`（OpenAI Chat）、`reasoning: { effort, summary: 'auto' }`（OpenAI Responses）与 `thinking: { type: 'enabled', budget_tokens }`（Anthropic Messages）。
  - **实时思考过程流与折叠展示**：解析三协议的 `reasoning_content` / `reasoning` / `response.reasoning_summary_text.delta` / `thinking_delta`，流式展示「正在深度思考…」折叠块并随消息落盘持久化。

## 2026-11-25 · 中转多协议适配、设置分栏重构与引用跳转会话无缝衔接

- **多协议中转底座**（[protocols.ts](<../src/main/agent/protocols.ts>)、[harness.ts](<../src/main/agent/harness.ts>)、[agent.ts](<../src/shared/agent.ts>)）：
  - 新增「自定义中转」服务商预设与 3 种协议切换：`OpenAI Chat`（`/chat/completions`）、`OpenAI Responses`（`/responses`，支持 `instructions` / `input` / `function_call` / `function_call_output` 及 SSE 增量流）与 `Anthropic Messages`（`/messages`，支持 `x-api-key`、`anthropic-version`、`tool_use`/`tool_result` 与 SSE 流）；
  - Base URL 支持自动规整末尾路径并在设置页实时预览最终请求端点，`测试连通` 与 `获取模型列表` 按选定协议发送请求。
- **科研 Agent 设置 3 栏重构**（[AgentSettingsDialog.tsx](<../src/renderer/features/agent/AgentSettingsDialog.tsx>)、[agent.css](<../src/renderer/features/agent/agent.css>)）：
  - 拆分为「接口与协议」「模型列表 (N)」「行为与画像」三个清爽分组页签，固定底栏实时汇总当前协议与默认模型，显著降低视觉拥挤感。
- **科研助手 ↔ 阅读器 AI 会话无缝衔接与出处聚合**（[ResearchAgentScene.tsx](<../src/renderer/features/agent/ResearchAgentScene.tsx>)、[LibraryWorkspace.tsx](<../src/renderer/features/library/LibraryWorkspace.tsx>)、[ReaderWorkspace.tsx](<../src/renderer/features/reader/ReaderWorkspace.tsx>)、[PdfReader.tsx](<../src/renderer/features/reader/PdfReader.tsx>)、[ReaderSideTools.tsx](<../src/renderer/features/reader/ReaderSideTools.tsx>)、[AgentChatView.tsx](<../src/renderer/features/agent/AgentChatView.tsx>)）：
  - 点击科研助手中的原文出处跳转 PDF 时，自动携带当前 `sessionId` 并在阅读器右侧直接展开「AI → 科研 Agent」载入同一场对话，支持边对照原文边继续追问，跨篇引用亦可直接切开对应文献标签页并延续会话；返回主科研助手后自动刷新最新消息；
  - 阅读器右侧 AI 新增紧凑会话切换条与自动续接本篇最近对话；原文出处芯片按文献分组并按页码升序排列，去掉重复长题名堆砌。

## 2026-11-25 · 科研 Agent 多模型列表管理与一键热切换

- 升级科研 Agent 模型配置与对话切换链路（[src/shared/agent.ts](<../src/shared/agent.ts>)、[src/main/agent/harness.ts](<../src/main/agent/harness.ts>)、[AgentSettingsDialog.tsx](<../src/renderer/features/agent/AgentSettingsDialog.tsx>)、[ResearchAgentScene.tsx](<../src/renderer/features/agent/ResearchAgentScene.tsx>)、[AgentChatView.tsx](<../src/renderer/features/agent/AgentChatView.tsx>)、[ReaderSideTools.tsx](<../src/renderer/features/reader/ReaderSideTools.tsx>)）：
  - `AgentSettings` 新增 `availableModels: string[]` 持久化存储于 `agent.sqlite`（去重限长、自动保障当前默认模型在线）；
  - 设置弹窗的「推理模型」区块重构为多选模型列表：支持从 `/models` 勾选多个模型（带筛选、全选、仅留默认、单行「设为默认」）、手动添加自定义模型 ID，以及已启用模型胶囊条点击切换默认或移除；
  - 科研助手顶栏模型胶囊、首页模型状态徽标、输入框底栏以及阅读器右侧 AI 面板均支持一键弹出模型切换列表，对话过程中免进设置即时热切换模型。

## 2026-11-25 · 科研助手首页动态交互与灵活工作流升级

- 优化专属科研助手首页与对话动效（[AgentChatView.tsx](<../src/renderer/features/agent/AgentChatView.tsx>)、[ResearchAgentScene.tsx](<../src/renderer/features/agent/ResearchAgentScene.tsx>)、[agent-suggestions.ts](<../src/renderer/features/agent/agent-suggestions.ts>)、[agent.css](<../src/renderer/features/agent/agent.css>)）：
  - **居中聚焦到对话停靠的空间流转**：空首页将悬浮输入框直接置于品牌头下方、技能卡片上方，消除底部大块留白；开始对话后自然切至底部停靠，背景加入柔和漂移的松绿/暖金环境光晕与渐变点阵纸纹（全面兼容深色主题及 `prefers-reduced-motion`）。
  - **更灵活的输入与快捷操作**：输入框支持自动增高、IME 安全的 `Enter` 发送 / `Shift+Enter` 换行、随本机文献库轮播的动态占位提示、输入 `/` 弹出的键盘可导航技能面板，以及底栏内嵌可搜索的「范围快切弹窗」（全库 / 专题 / 单篇实时同步）。
  - **光标追光技能卡 + 动态文献库推荐**：4 张技能卡支持鼠标跟随松绿聚光与错峰入场，点击卡片自动武装技能并填入可编辑草稿（输入框呼吸高亮并聚焦），悬停显示「直接运行 ↗」一键直发；新增「基于你的本地文献库推荐」灵感条与「换一批」旋转刷新，按真实专题和在读论文动态生成提示词；历史会话侧栏升级为平滑滑入/滑出抽屉，实时工具步骤新增流光进度与呼吸脉冲。

## 2026-11-25 · 桌面端启动日志与主窗口显示兜底加固

- 针对 `npm start` 在终端静默阻塞且偶发未见主窗口的问题，加固 [src/main/index.ts](<../src/main/index.ts>) 与 [scripts/start.mjs](<../scripts/start.mjs>)：
  - 主窗口显示由单一 `ready-to-show` 升级为 `revealWindow` 统一唤起（兼容 `ready-to-show`、`did-finish-load`、2.5s 安全超时兜底与 `second-instance`），修复此前 `second-instance` 仅 `focus()` 未调用 `show()` 导致隐藏实例无法唤起的问题，并补充 `did-fail-load` / `render-process-gone` / `loadFile` 错误日志；
  - `scripts/start.mjs` 新增 `dist/` 产物预检、启动状态提示与 `QIDU_STARTUP_LOG=1` 窗口位置回显，显式传入 `windowsHide: false`，并修复 Windows 下 `Ctrl+C` 向子进程转发终止信号的行为。

## 2026-11-25 · 原生内置专属科研 Agent Harness（一期落地）

- 借鉴 `pi-mono`（进程内极简 TypeScript 工具原语）、`OpenCode`/`Cline`（流式工具轨迹 + 分级权限审批 + 防死循环熔断）、`Hermes Agent`（渐进披露科研技能）与 `PaperQA2`（按页原文查证与出处溯源），在栖读主进程原生搭建专属科研智能体底座（零外部 Python/Docker 依赖，复用现有 `safeStorage` 加密的 DeepSeek / OpenAI / 硅基流动 / 本机 Ollama 配置与 `net.fetch` 系统代理通道）：
  - **共享契约与出处解析**（[src/shared/agent.ts](<../src/shared/agent.ts>)、[src/shared/contracts.ts](<../src/shared/contracts.ts>)）：定义 `AgentScope`（全库 / 研究专题 / 单篇论文）、4 项内置科研技能（`/精读拆解`、`/方法对比`、`/审稿挑刺`、`/综述起草`）、流式事件流协议（`AgentStreamEvent`）及 `extractAgentCitations`（解析并校验多篇 `[paper:<id>|p.X]` 与单篇 `[p.X]` 页码出处）。
  - **主进程 Agent Harness 内核与 7 项科研工具**（[harness.ts](<../src/main/agent/harness.ts>)、[tools.ts](<../src/main/agent/tools.ts>)、[pdf-pages.ts](<../src/main/agent/pdf-pages.ts>)、[src/main/library.ts](<../src/main/library.ts>)）：
    - 独立 `agent.sqlite` 持久化多轮会话与工具轨迹（不修改 `library.sqlite` schema 5，不污染文献库备份）；
    - **只读工具（4 项，自动执行）**：`list_library_papers`（筛选文献库与专题）、`search_fulltext`（复用 SQLite 全文索引跨文献检索）、`read_paper_pages`（单次最多 5 页，优先读 `text_pages` 索引，未索引时自动调用主进程 `pdfjs-dist` 直读原文）、`read_paper_notes_and_annotations`（读取已有批注与笔记）；
    - **写入工具（3 项，强制暂停并弹出人工审批预览）**：`save_paper_note`、`save_topic_note`、`update_paper_organization`；内置单轮最多 8 步工具循环、输出截断、连续拒绝 2 次自动熔断与实时中止（`AbortController`），严禁触碰原始 PDF 与系统命令；
    - 支持 OpenAI 兼容 SSE 流式分片拼接（文本流 + chunked `tool_calls`）及非流式 JSON 兼容回退。
  - **双入口科研交互界面**（[AgentChatView.tsx](<../src/renderer/features/agent/AgentChatView.tsx>)、[ResearchAgentScene.tsx](<../src/renderer/features/agent/ResearchAgentScene.tsx>)、[agent.css](<../src/renderer/features/agent/agent.css>)、[LibraryWorkspace.tsx](<../src/renderer/features/library/LibraryWorkspace.tsx>)、[ReaderSideTools.tsx](<../src/renderer/features/reader/ReaderSideTools.tsx>)、[PdfReader.tsx](<../src/renderer/features/reader/PdfReader.tsx>)）：
    - 文献库左侧栏新增「科研助手」独立场景，支持多会话管理、全库/专题/单篇范围切换、实时工具步骤卡片、行内审批卡片（批准后自动刷新文献库）与点击出处芯片直跳对应 PDF 页码；
    - 阅读器右侧栏「AI」面板默认升级为当前论文专属的紧凑版「科研 Agent（多轮工具）」，并保留「快速速览」标签页。
  - **独立 Agent 专属设置与模型拉取**（[AgentSettingsDialog.tsx](<../src/renderer/features/agent/AgentSettingsDialog.tsx>)、[harness.ts](<../src/main/agent/harness.ts>)）：
    - 右上角「Agent 设置」与阅读器 AI 面板「设置」均直连专属弹窗，API Key 经 `safeStorage` 独立加密存于 `agent.sqlite`（未单独保存前可温和沿用划词翻译 AI 配置，保存后完全独立）；
    - 内置 7 家 OpenAI 兼容服务商预设（DeepSeek / OpenAI / 硅基流动 / Kimi / 智谱 GLM / OpenRouter / 本机 Ollama），支持一键「获取模型列表」（`GET /models` 带筛选列表）、「测试连通」、温度 / 单轮最大工具步数 / 写入权限（弹窗审批 vs 纯只读）配置，以及自动注入对话的「研究者画像与偏好」；
    - 科研助手顶栏提供模型状态胶囊与默认收起的可折叠会话抽屉（避免与主侧栏双层挤压，窄屏自动覆层），空状态首页重绘为居中松绿徽标、实时文献库上下文条、2×2 矢量图标科研技能卡与悬浮卡片式输入框；定稿并集成方案 A「松墨星羽」科研助手专属 Logo（[assets/icons/](<../assets/icons>) `qidu-agent-icon-512.png`/`128.png` 与 [qidu-agent-icon.png](<../src/renderer/assets/qidu-agent-icon.png>)），覆盖侧栏入口、首页主徽标、对话头像与 Agent 设置弹窗头。
- **验证结果**：
  - `npm run check`、`QIDU_CNKI_ACTUAL_PDF=1 QIDU_SAND_RISK_ACTUAL_PDF=1 npm test`、`npm run build` 全部通过：**961 项单测（含 [agent-harness.test.ts](<../tests/agent-harness.test.ts>) 覆盖 SSE 分片工具循环、持久会话、出处提取、写入审批/拒绝、独立加密设置、`/models` 拉取、连通测试与纯只读策略 + [frontend-api.test.ts](<../tests/frontend-api.test.ts>) 11 个 Agent IPC 转发用例）+ 22 项发布/PS 测试 = 983 项通过、0 失败、0 取消**。
  - 原生 Electron 回归通过：[smoke-reader-pro.mjs](<../scripts/smoke-reader-pro.mjs>)（8/8）、`smoke-desktop`（32/32）、`smoke-p2-professional`（9/9），并完成科研助手首页与专属 Agent 设置弹窗实机截图视觉复核。

## 2026-11-23 · 10 项全量打磨与 P3 首批切片（引用悬停预览、截图复制、常驻翻译、全局深色主题、AI 原文溯源助手）

- 围绕阅读流畅度、文献库产出效率、视觉统一与 P3 智能辅助首批能力，完成 4 轮共 10 项全量升级（严格保持 SQLite 真源、原始 PDF 不变、渲染器无 Node/磁盘/网络权限及显式用户授权边界）：
  - **Wave 1 · 阅读器专业体验升级**（[ReaderLinkPreview.tsx](<../src/renderer/features/reader/ReaderLinkPreview.tsx>)、[PdfPage.tsx](<../src/renderer/features/reader/PdfPage.tsx>)、[ContinuousPdfPages.tsx](<../src/renderer/features/reader/ContinuousPdfPages.tsx>)、[ReaderSelectionPopover.tsx](<../src/renderer/features/reader/ReaderSelectionPopover.tsx>)、[PdfReader.tsx](<../src/renderer/features/reader/PdfReader.tsx>)、[ReaderSideTools.tsx](<../src/renderer/features/reader/ReaderSideTools.tsx>)、[ReaderWorkspace.tsx](<../src/renderer/features/reader/ReaderWorkspace.tsx>)、[reader-preferences.ts](<../src/renderer/features/reader/reader-preferences.ts>)）：
    1. **文内引用/图表悬停预览卡**：鼠标悬停在 PDF 内部链接（如 `[8]`、`Fig. 1`、`Eq. (2)`）340ms 后，自动离屏渲染目标页指定纵坐标处的高清缩略预览卡并标出焦点线，不离开当前段落即可速览参考文献/图表，点击预览卡直接跳转；
    2. **区域框选高清截图复制**：点击页面区域框选批注的气泡新增「截图」按钮（`<ReaderIcon name="camera" />`），直接从实时画布或 2× 离屏渲染裁切 PNG 写入系统剪贴板，便于粘贴进论文笔记或 PPT；
    3. **常驻右侧栏对照翻译 + 设置直达**：右侧面板新增「翻译」常驻标签页（展开时划选正文自动在侧栏对照翻译、不遮挡 PDF 正文，也支持手动粘贴翻译），浮窗报错与侧栏均提供一键直达「打开翻译设置」；
    4. **末页状态流转与上次阅读会话恢复**：读至多页文献末页时底部状态栏温和提示「已读到末页 · 标为已读」一键标记；打开的阅读标签列表持久化至本地偏好，下次重启进入文献库时工具栏按需显示「恢复上次阅读（N）」（显式点击恢复，不强制打断启动）。
  - **Wave 2 · 文献库产出效率与视觉统一**（[LibraryWorkspace.tsx](<../src/renderer/features/library/LibraryWorkspace.tsx>)、[library.ts](<../src/main/library.ts>)、[src/main/index.ts](<../src/main/index.ts>)、[library-workspace.css](<../src/renderer/features/library/library-workspace.css>)）：
    5. **单篇一键复制引用 & 本篇整理 Markdown**：文献右键菜单与详情头新增「复制 GB/T 7714 引用」「复制 APA 7 引用」「复制 BibTeX」一键复制；阅读器批注栏新增「复制整理 MD」一键导出整篇批注与论文笔记；
    6. **资源管理器定位原 PDF**：新增只读校验 IPC `revealPaperPdf`（校验文献存在与受管常规文件后调用 `shell.showItemInFolder`），在右键菜单与详情面板提供「在资源管理器中显示 PDF / 原文件」；
    7. **学术搜索全场景色彩统一**：清理学术搜索面板与导入进度条中残留的冷蓝灰（`#eff6ff` / `#1e3a8a` / `#f8fafc`），全应用三场景 100% 统一为「静墨纸白」暖石与深松绿体系。
  - **Wave 3 · 全局深色主题「静墨深岩」与 Windows 快捷方式图标**（[styles.css](<../src/renderer/styles.css>)、[library-workspace.css](<../src/renderer/features/library/library-workspace.css>)、[reader.css](<../src/renderer/features/reader/reader.css>)、[reader-tabs.css](<../src/renderer/features/reader/reader-tabs.css>)、[LibrarySettings.tsx](<../src/renderer/features/library/LibrarySettings.tsx>)、[package-powershell.mjs](<../scripts/package-powershell.mjs>)）：
    8. **全应用主题切换**：设置弹窗新增「浅色 · 静墨纸白 / 深色 · 静墨深岩 / 跟随系统」三态切换，经主进程 IPC `setWindowTheme` 同步切换 Electron 窗口背景色与原生最小化/最大化/关闭按钮（`titleBarOverlay.symbolColor`）；
    9. **安装脚本可选快捷方式图标**：`Install-Qidu.ps1` / `Uninstall-Qidu.ps1` 保持纯 ASCII 兼容 PowerShell 5.1，新增可选 `-CreateShortcut` / `-RemoveShortcut` 开关以创建/清理带 `qidu-icon.ico` 图标的开始菜单 `.lnk` 快捷方式（默认关闭，不影响隔离发布自动化测试）。
  - **Wave 4 · P3 首批切片：原文溯源 AI 文献助手**（[src/shared/ai-assistant.ts](<../src/shared/ai-assistant.ts>)、[src/main/ai-assistant.ts](<../src/main/ai-assistant.ts>)、[src/main/translation.ts](<../src/main/translation.ts>)、[ReaderSideTools.tsx](<../src/renderer/features/reader/ReaderSideTools.tsx>)）：
    10. 复用已通过 `safeStorage` 加密的 OpenAI 兼容配置（DeepSeek / OpenAI / 硅基流动 / 本机免 Key Ollama），经主进程 `aiAssistantQuery` IPC（使用 Electron `net.fetch` 支持系统代理）提供「论文结构化速览」与「基于本篇论文提问」；仅在用户显式点击时发送本地提取的有界页切片，自动解析 `[p.页码]` 为可点击跳转芯片，支持一键「转存为论文笔记」与按 `sha256` 落盘本地 SQLite 缓存。
- **验证与实机截图复核**：
  - `npm run check`、`QIDU_CNKI_ACTUAL_PDF=1 QIDU_SAND_RISK_ACTUAL_PDF=1 npm test`、`npm run build` 全部通过：**937 项 TS/PDF 单测（含新增 [ai-assistant.test.ts](<../tests/ai-assistant.test.ts>)、[reader-preferences.test.ts](<../src/renderer/features/reader/reader-preferences.test.ts>) 与 [frontend-api.test.ts](<../tests/frontend-api.test.ts>) 新 IPC 转发用例）+ 22 项发布/PS 测试 = 959 项通过、0 失败、0 跳过**。
  - **全部 5 套核心原生 Electron 回归全绿通过**：[smoke-reader-pro.mjs](<../scripts/smoke-reader-pro.mjs>)（8/8）、`smoke-desktop`（32/32）、`smoke-continuous-reader`（13/13）、`smoke-reader-tabs`（27/27）、`smoke-p2-professional`（9/9），零页面/控制台错误，并完成实机截图视觉复核。

## 2026-11-23 · 栖读桌面软件图标设计与全端集成

- 设计并定稿「栖读（Qidu）」品牌软件图标（方案 C：深松墨绿圆角底板 + 层叠象牙纸页 + 哑金松绿栖鸟书签），经 4× 超采样抗锯齿透明圆角裁切输出多尺寸生产资产（[assets/icons/](<../assets/icons>)：`qidu-icon.ico` 含 16/24/32/48/64/128/256px、`qidu-icon-512.png`、`qidu-icon-256.png`、`qidu-icon-64.png`）：
  - **窗口与任务栏图标**（[src/main/index.ts](<../src/main/index.ts>)、[scripts/build.mjs](<../scripts/build.mjs>)）：构建自动将 `assets/icons/` 同步至 `dist/assets/icons/`（同时随 Windows 离线发布包 `dist/` 一并打包），主进程 `BrowserWindow` 按平台加载 `qidu-icon.ico` / `qidu-icon-256.png`。
  - **应用内标题栏与页面图标**（[LibraryWorkspace.tsx](<../src/renderer/features/library/LibraryWorkspace.tsx>)、[library-workspace.css](<../src/renderer/features/library/library-workspace.css>)、[index.html](<../src/renderer/index.html>)、[qidu-icon.png](<../src/renderer/assets/qidu-icon.png>)）：`34px` 一体化标题栏左上角与 HTML favicon 统一替换为正式栖读图标。

## 2026-11-23 · 双轨划词翻译系统（传统极速 API + AI 学术接口）

- 在阅读器选区工作流中落地「传统翻译 + AI 学术翻译」双轨划词翻译系统，严格遵循渲染器无网络/密钥权限、显式触发（绝不静默上传论文）、`safeStorage` 加密密钥与独立 SQLite 本地缓存的架构边界：
  - **六引擎双轨后端与文本清洗**（[translation.ts](<../src/shared/translation.ts>)、[translation-providers.ts](<../src/main/translation-providers.ts>)、[src/main/translation.ts](<../src/main/translation.ts>)）：
    - **传统翻译（5 家）**：DeepL / DeepLX（自动识别官方 Free `:fx` / Pro Key 及 `https://api.deeplx.org/<key>/translate` 等 DeepLX 完整地址）、微软翻译（默认免 Key 免代理国内直连 Edge 新版 `translatetext` 接口，也可选填 Azure 官方密钥与 Region）、Google 翻译（免密钥公共通道 + 可选 Cloud v2 Key）、有道智云翻译（官方 v3 SHA-256 签名）、百度翻译开放平台（官方 MD5 签名）；主进程统一改用 Electron `net.fetch`，自动遵循 Windows 系统代理 / PAC / VPN；
    - **AI 学术翻译（OpenAI 兼容）**：一套接口兼容 DeepSeek、OpenAI、硅基流动及本机 Ollama（`http://127.0.0.1:11434/v1` 离线免 Key），支持携带当前论文题名作为学科术语语境，提供「学术直译 / 术语解释」双模式，Base URL 严格限制为 `https:` 或本机环回 `http:`；
    - **PDF 断行清洗与本地缓存**：发送前自动合并 PDF 跨行连字符断词（如 `fractur-\ning` → `fracturing`）与段内多余硬换行；密钥经 Electron `safeStorage` 加密存于独立 `translation.sqlite`（不进入文献备份、不回显给渲染器），译文按内容哈希自动缓存于本地 SQLite（上限 2,000 条 LRU，支持强制重译与清空）。
  - **IPC 契约、设置面板与浮窗体验**（[contracts.ts](<../src/shared/contracts.ts>)、[preload/index.ts](<../src/preload/index.ts>)、[src/main/index.ts](<../src/main/index.ts>)、[TranslationSettings.tsx](<../src/renderer/features/library/TranslationSettings.tsx>)、[LibrarySettings.tsx](<../src/renderer/features/library/LibrarySettings.tsx>)、[ReaderSelectionPopover.tsx](<../src/renderer/features/reader/ReaderSelectionPopover.tsx>)、[ReaderContextMenu.tsx](<../src/renderer/features/reader/ReaderContextMenu.tsx>)、[PdfReader.tsx](<../src/renderer/features/reader/PdfReader.tsx>)）：
    - 设置弹窗新增「划词翻译引擎（传统 / AI）」折叠配置区，支持 6 引擎独立密钥保存/清除、AI 快捷预设（DeepSeek / OpenAI / 硅基流动 / 本机 Ollama）、一键连通测试与缓存清理；
    - 阅读器选区悬浮工具条新增「翻译」入口（同步支持选中后按 `T` 键与右键菜单触发），浮窗内可一键切换传统/AI 引擎对比、切智能互译/中/英、强制重译，并提供「复制译文」「存为批注」「双语摘录」三项科研沉淀动作。
- **验证与实机截图复核**：
  - `npm run check`、`QIDU_CNKI_ACTUAL_PDF=1 QIDU_SAND_RISK_ACTUAL_PDF=1 npm test`、`npm run build` 全部通过：**921 项 TS/PDF 单测（含新增 [translation.test.ts](<../tests/translation.test.ts>) 6 组覆盖全部 6 引擎、安全存储与缓存）+ 22 项发布/PS 测试 = 943 项通过、0 失败、0 跳过**。
  - **全部 5 套核心原生 Electron 回归全绿通过**：[smoke-reader-pro.mjs](<../scripts/smoke-reader-pro.mjs>)（8/8，含 DeepL 划词翻译浮窗实机截图复核）、`smoke-desktop`（32/32）、`smoke-continuous-reader`（13/13）、`smoke-reader-tabs`（27/27）、`smoke-p2-professional`（9/9）。

## 2026-11-23 · PDF 内嵌引用/图表/DOI 链接跳转与极简 34px 一体化顶栏

- 补齐学术 PDF 阅读器的原生链接跳转能力，并将一体化顶栏进一步去噪精简为成熟桌面软件范式（零数据/原有 IPC 破坏）：
  - **PDF 原生 Link 注释解析与精准定位跳转**（[pdf-links.ts](<../src/renderer/features/reader/pdf-links.ts>)、[pdf-links.test.ts](<../src/renderer/features/reader/pdf-links.test.ts>)、[PdfPage.tsx](<../src/renderer/features/reader/PdfPage.tsx>)、[ContinuousPdfPages.tsx](<../src/renderer/features/reader/ContinuousPdfPages.tsx>)、[PdfReader.tsx](<../src/renderer/features/reader/PdfReader.tsx>)、[reader.css](<../src/renderer/features/reader/reader.css>)）：
    - 基于 PDF.js `page.getAnnotations({ intent: 'display' })` 解析所有 `subtype === 'Link'` 注释（支持单矩形 `rect` 与跨行 `quadPoints`，自动适配缩放与 0°/90°/180°/270° 旋转），覆盖 Elsevier / IEEE / Springer / LaTeX 论文中的参考文献引用（如 `[1–3]`、`[8]`）、图表与公式交叉引用（`Fig. 1`、`Table 1`、`Eq. (1)`、`Section 2`）、命名动作（`NextPage`/`PrevPage`/`GoBack` 等）及外部 DOI/邮箱链接；
    - 采用与用户批注一致的非侵入式坐标命中检测（`pointer-events: none` 悬停下划线高亮 + `cursor: pointer` + 提示文案），确保拖选经过 `[1–3]` 时完全不阻挡正文选区与标注；
    - 内部目标（命名目标字符串及 `XYZ`/`FitH`/`FitBH`/`FitR` 显式目标）解析至精确页码与页内纵坐标（`progress`），跳转后自动定位到目标条目附近并显示 1.6s 柔和松绿落点提示带，同时记录 30 步跳转历史并提示 `Alt+←` 一键返回原页（目录跳转同步升级为精确纵坐标定位）；
    - 新增受严格协议白名单（仅允许 `http:` / `https:` / `mailto:`，拒绝 `javascript:`/`file:`/`data:`）校验的主进程 IPC `openExternalUrl`（[contracts.ts](<../src/shared/contracts.ts>)、[index.ts](<../src/main/index.ts>)、[preload/index.ts](<../src/preload/index.ts>)、[desktop-api.ts](<../src/renderer/services/desktop-api.ts>)、[frontend-api.test.ts](<../tests/frontend-api.test.ts>)）。
  - **极简 34px 去按钮化一体化顶栏**（[index.ts](<../src/main/index.ts>)、[LibraryWorkspace.tsx](<../src/renderer/features/library/LibraryWorkspace.tsx>)、[library-workspace.css](<../src/renderer/features/library/library-workspace.css>)、[workspace-interactions.css](<../src/renderer/features/library/workspace-interactions.css>)、[ReaderWorkspace.tsx](<../src/renderer/features/reader/ReaderWorkspace.tsx>)、[reader-tabs.css](<../src/renderer/features/reader/reader-tabs.css>)）：
    - 参考 Zotero 7 / Obsidian / Notion 桌面窗口布局，将主窗口 `titleBarOverlay` 收紧至 `34px` 暖石色条（`#ecebe6`）；
    - 文献库与学术搜索顶部采用纯净无按钮的 `34px` `.app-titlebar`（仅左侧弱化展示 `栖读 / 当前视图`，全栏可拖拽且无任何按钮与系统 `— □ ×` 拥挤），搜索框、`展开信息`、`全文检索` 与学术搜索标签页下移至下方全宽工具栏，左侧栏顶部改为 `[+ 导入 PDF] [‹]` 并排紧凑结构；
    - PDF 阅读器顶栏同步收口为 `34px` 暖石标签栏（仅保留 `首页`、文档标签与 `+`，单标签时隐藏右侧计数，右侧留白纯净可拖拽）。
- **验证与实机截图复核**：
  - `npm run check`、`QIDU_CNKI_ACTUAL_PDF=1 QIDU_SAND_RISK_ACTUAL_PDF=1 npm test`、`npm run build` 全部通过：**911 项 TS/PDF 单测 + 22 项发布/PS 测试 = 933 项通过、0 失败、0 跳过**。
  - **全部 5 套核心原生 Electron 回归零退化通过**：[smoke-reader-pro.mjs](<../scripts/smoke-reader-pro.mjs>)（8/8，新增第 1 页内嵌 `[1]` PDF `/Link` 点击跳转至第 6 页参考文献并 `Alt+←` 返回实机断言）、`smoke-desktop`（32/32）、`smoke-continuous-reader`（13/13）、`smoke-reader-tabs`（27/27）、`smoke-p2-professional`（9/9），并完成实机截图复核。

## 2026-11-23 · 「静墨纸白」桌面视觉系统重构、专业分列表格视图与一体化顶部标题栏

- 针对界面原有 Tailwind 模板蓝、大圆角网页卡片导致的“AI 味”以及默认系统标题栏与工作台顶栏双层叠放的“壳包前端”割裂感，对标 Zotero 7 / EndNote / VS Code 等成熟桌面软件完成全应用视觉与窗口 chrome 重塑（零数据/IPC 契约破坏，保留全部无障碍与回归选择器）：
  - **一体化原生窗口标题栏**（[index.ts](<../src/main/index.ts>)、[library-workspace.css](<../src/renderer/features/library/library-workspace.css>)、[workspace-interactions.css](<../src/renderer/features/library/workspace-interactions.css>)、[reader-tabs.css](<../src/renderer/features/reader/reader-tabs.css>)）：
    - 主窗口启用 Electron `titleBarStyle: 'hidden'` 与 `titleBarOverlay`（Windows 透明叠加 `40px` 高原生最小化/最大化/关闭按钮及 Windows 11 Snap Layouts，macOS 自动适配交通灯位置），消除顶部双栏堆叠；
    - 文献库品牌栏/搜索顶栏（`.brand` + `.workspace-header`）、学术搜索顶栏（`.academic-scene-topbar`）与 PDF 阅读器标签栏（`.reader-workspace-bar`）统一收口为 `40px` 一体化标题栏，空白区域支持 `-webkit-app-region: drag` 原生拖拽与双击最大化，所有按钮/输入框/标签设 `no-drag`，右侧预留 `144px` 系统窗口按钮安全区（含 800px 窄窗适配）。
  - **「静墨纸白」桌面材质与色彩体系**（[styles.css](<../src/renderer/styles.css>)、[library-workspace.css](<../src/renderer/features/library/library-workspace.css>)、[reader.css](<../src/renderer/features/reader/reader.css>)、[reader-tabs.css](<../src/renderer/features/reader/reader-tabs.css>)、[workspace-interactions.css](<../src/renderer/features/library/workspace-interactions.css>)）：
    - 全面去除冷蓝灰与高饱和亮蓝，统一采用温润暖石浅灰侧栏（`#f2f1ed`）、象牙纸白工具区（`#faf9f6`）、纯白工作画布（`#ffffff`）、细发丝分隔线（`#e5e3dc`）与单一克制的深松墨绿主色（`#1f4e43`），文献库、学术搜索、弹窗与 PDF 阅读器形成同一套桌面视觉语言；
    - 界面标题全面去除 Windows 下易发虚锯齿的宋体混排，统一为现代系统无衬线层级与等宽数字；顶栏与检查器按钮收口为无边框桌面幽灵控件，原生 `<progress>` 统一替换为 4px 深松绿细进度条，消除 `[role="tabpanel"]` 点击态浏览器默认黄框。
  - **专业分列表格文献视图**（[LibraryWorkspace.tsx](<../src/renderer/features/library/LibraryWorkspace.tsx>)、[research.css](<../src/renderer/features/research/research.css>)、[metadata-candidates.css](<../src/renderer/features/library/metadata-candidates.css>)）：
    - 文献列表重构为带吸顶列头（`题名` / `作者` / `来源 / 期刊` / `年份` / `状态` / `操作`）的高密度对齐表格，支持直接点击列头切换排序，紧凑模式下单行高度收紧至约 36px，窄窗自动渐进降级且在 800px 下无横向溢出；
    - 列表行内隐藏无信息量的「出版状态待确认」灰胶囊（详情检查器仍完整保留），期刊等级标签改为克制的低饱和学术纸笺色系；右侧详情检查器切换为 Zotero 7 风格下划线标签页。
- **验证与实机截图复核**：
  - `npm run check`、`QIDU_CNKI_ACTUAL_PDF=1 QIDU_SAND_RISK_ACTUAL_PDF=1 npm test`、`npm run build` 全部通过：**906 项 TS/PDF 单测 + 22 项发布/PS 测试 = 928 项通过、0 失败、0 跳过**。
  - **全部 5 套原生 Electron 回归零退化通过**：[smoke-reader-pro.mjs](<../scripts/smoke-reader-pro.mjs>)（8/8）、`smoke-desktop`（32/32，含 1024/800 响应式无溢出）、`smoke-continuous-reader`（13/13）、`smoke-reader-tabs`（27/27，含 800px 8 标签与阅读库覆层）、`smoke-p2-professional`（9/9），并完成实机截图视觉复核（文献库一体化顶栏 + 分列表格、PDF 阅读器一体化标签顶栏与双页视图）。

## 2026-11-23 · 阅读器进阶交互与文献库工作台 UI/UX 升级

- 在前一轮现代阅读器重构（`bb6d793`）基础上，继续围绕高频科研阅读效率与文献库视觉一致性完成第二轮打磨（零 IPC/SQLite 契约破坏，全部无障碍与既有回归契约保持不变）：
  - **阅读器高频手势、历史与快捷键体系**（[PdfReader.tsx](<../src/renderer/features/reader/PdfReader.tsx>)、[PdfPage.tsx](<../src/renderer/features/reader/PdfPage.tsx>)、[reader-preferences.ts](<../src/renderer/features/reader/reader-preferences.ts>)）：
    - 支持 `Ctrl/Cmd + 滚轮` 平滑缩放、`Ctrl/Cmd + + / - / 0` 缩放与重置、按住 `Space` 或鼠标中键临时抓手拖拽页面、`R / Shift+R` 快速旋转；
    - 新增 30 步阅读位置跳转历史（工具栏后退/前进图标 + `Alt+← / Alt+→`），跳看目录/参考文献后可一键回到原页；
    - 选中文本后支持 `1–4` 一键 4 色高亮、`U / W / S` 快捷下划线/波浪线/删除线，顶部增加 2px 细阅读进度条与 `?` 快捷键速查浮层；
    - 为带评论的标注在正文首矩形右上角渲染独立同色小角标（点击直接唤起批注气泡、悬停预览评论，不影响文本选择）。
  - **文献库工作台视觉与效率升级**（[LibraryWorkspace.tsx](<../src/renderer/features/library/LibraryWorkspace.tsx>)、[LibraryControls.tsx](<../src/renderer/features/library/LibraryControls.tsx>)、[library-view.ts](<../src/renderer/features/library/library-view.ts>)、[library-workspace.css](<../src/renderer/features/library/library-workspace.css>)）：
    - 侧栏导航替换为差异化矢量图标（书架/收藏/未读/在读/已读/回收站/调整宽度/设置），并支持全局 `Ctrl/Cmd + K` 一键聚焦文献搜索框；
    - 列表工具栏新增 6 种稳定排序（默认/年份新旧/题名 A–Z/批注数/阅读进度）与「舒适 / 紧凑」视图密度切换（本地持久化）；
    - 文献卡片优化现代无衬线标题排版、按阅读状态区分顶部色条的 PDF 图标、行内阅读进度条与批注/笔记计数徽章、一键收藏星标按钮，并在详情批注页同步展示标注样式与颜色圆点。
  - **弹窗与提示体系视觉重构**（[ConfirmDialog.tsx](<../src/renderer/features/library/ConfirmDialog.tsx>)、[workspace-interactions.css](<../src/renderer/features/library/workspace-interactions.css>)、[citation-export.css](<../src/renderer/features/library/citation-export.css>)、[library-workspace.css](<../src/renderer/features/library/library-workspace.css>)、[reader.css](<../src/renderer/features/reader/reader.css>)）：
    - 确认弹窗改为「左侧圆形 SVG 警示/信息图标 + 右侧现代无衬线标题/说明 + 底部浅灰分栏操作区」结构与轻量弹出动效，去除老式宋体标题和大片留白；
    - 统一重命名弹窗、设置弹窗、CSL 引用导出弹窗、顶部状态提示条（`.feedback` / `.reader-alert`）与毛玻璃 Toast 视觉规范。
- **验证与截图复核**：
  - `npm run check`、`QIDU_CNKI_ACTUAL_PDF=1 QIDU_SAND_RISK_ACTUAL_PDF=1 npm test`、`npm run build` 全部通过：**906 项 TS/PDF 单测 + 22 项发布/PS 测试 = 928 项通过、0 失败、0 跳过**（含新增 [library-view.test.ts](<../tests/library-view.test.ts>) 与 [reader-preferences.test.ts](<../src/renderer/features/reader/reader-preferences.test.ts>) 历史/缩放单测）。
  - 全部 5 套原生 Electron 实机验收全绿通过：[smoke-reader-pro.mjs](<../scripts/smoke-reader-pro.mjs>) 8 组（新增文献库排序/密度/星标/`Ctrl+K`、正文评论角标、阅读位置后退前进与快捷键速查，含 7 张实机截图复核）、`smoke-desktop` 32 项、`smoke-continuous-reader` 13 组、`smoke-reader-tabs` 27 组、`smoke-p2-professional` 9 组，零页面/控制台错误。

## 2026-11-23 · 阅读器专业化视觉重构与交互升级

- 对标小绿鲸 / Zotero 7 等现代科研阅读器重构阅读器顶部布局并补齐高频本地阅读功能（保持 SQLite 真源、原始 PDF 不变及全部既有无障碍/回归契约）：
  - **现代双层紧凑顶栏**：顶部标签栏最左侧新增固定「首页」入口（点击返回文献库并保留会话），文档标签采用无割裂连接式圆角标签页，右侧紧跟紧凑 `+` 打开文献入口；主工具栏移除重复的文献大标题和厚重文字边框按钮，重构为左（返回/目录/缩略图/翻页/缩放）· 中（文本选择/抓手拖拽/区域框选分段器、连续/单页/双页对开、90° 旋转、4 种阅读背景主题、注释栏开关）· 右（搜索/批注/笔记）图标化分区，并支持展开细长二级「注释样式快捷栏」。
  - **选区悬浮工具条与正文批注气泡**（[ReaderSelectionPopover.tsx](<../src/renderer/features/reader/ReaderSelectionPopover.tsx>)）：选中正文仅就近弹出悬浮工具条（不再自动撑开右侧批注栏；点击空白处、按 `Esc`、滚动页面或执行复制/摘录/检索后立即收起，同时保留未保存评论草稿保护）；支持一键复制、4 色一键高亮、下划线、波浪线、删除线、就地快捷评论（`Ctrl+Enter`）、摘录到论文笔记、复制带出处引文、文内搜索选中词与跳转内置学术搜索；直接点击正文已有标注弹出快捷气泡，可一键换色、切换样式、编辑、复制、摘录或删除（基于坐标命中检测，不阻挡文本选择）。
  - **多栏 PDF 精准选区与连续行高亮**：新增 [text-layer-selection.ts](<../src/renderer/features/reader/text-layer-selection.ts>) 实现 PDF.js 官方 `endOfContent` 选区边界保护（释放鼠标时将落在 `endOfContent` 的 Range 端点锚回父节点原位），修复 Elsevier 等双栏学术 PDF 拖动摘要经过空白区时整页跳选的 Chromium 问题；在 [geometry.ts](<../src/renderer/features/reader/geometry.ts>) 实现同行相邻词块坐标合并（保留行间与分栏间距），取消新建标注自动套用选中外框并柔化选中态样式，消除逐词碎块与蓝色方框；修复 [reader-tabs.css](<../src/renderer/features/reader/reader-tabs.css>) 中「首页」按钮受全局 `button` 最小高度影响导致的顶栏错位。
  - **右键上下文菜单**（[ReaderContextMenu.tsx](<../src/renderer/features/reader/ReaderContextMenu.tsx>)）：区分「已有标注」「文本选区」「页面空白」三种上下文，集中提供换色/改样式/编辑/删除、标注与摘录/检索、工具与视图切换、旋转及护眼主题切换。
  - **标注样式与视图扩展**：[contracts.ts](<../src/shared/contracts.ts>)、[library.ts](<../src/main/library.ts>) 与 [index.ts](<../src/main/index.ts>) 新增向后兼容的可选 `style`（`highlight` / `underline` / `squiggly` / `strikethrough` / `area`），默认 `highlight` 保持原有 10 键存储格式与 schema 5 / 备份兼容；新增区域框选批注、左侧懒加载页面缩略图导航（[ReaderThumbnails.tsx](<../src/renderer/features/reader/ReaderThumbnails.tsx>)）、双页对开视图、90° 旋转、抓手拖拽平移及清爽白/暖纸黄/护眼绿/夜间深色 4 种阅读背景。
- **验证与截图复核**：
  - `npm run check`、`QIDU_CNKI_ACTUAL_PDF=1 QIDU_SAND_RISK_ACTUAL_PDF=1 npm test`、`npm run build` 全部通过：**902 项 TS/PDF 单测 + 22 项发布/PS 测试 = 924 项通过、0 失败、0 跳过**（含新增同行词块合并单测 [geometry.test.ts](<../src/renderer/features/reader/geometry.test.ts>)、样式持久化与 [reader-preferences.test.ts](<../src/renderer/features/reader/reader-preferences.test.ts>)）。
  - 全部 4 套既有原生 Electron 回归零退化通过（P2 专项 9 组、连续阅读 13 组、多文档标签 27 组、桌面主流程 32 项）；新增 [smoke-reader-pro.mjs](<../scripts/smoke-reader-pro.mjs>) 6 组专业阅读原生验收与 5 张实机截图复核通过（含顶栏对齐度量、选区不自动弹侧栏、点击空白/`Esc` 收起浮窗、逐词合并平滑行高亮与双栏空白防跳选，见 [验收报告](<../reports/reader-pro-20261123/acceptance.json>)），零页面/控制台错误，原始 PDF 哈希不变。

## 2026-11-22 · P2 专业能力收尾与 Windows 离线发布验收

- 接续前序中断的 P2 收尾工作，完整核实并验收 P2.3–P2.6 全部新增能力：
  - **P2.3 复杂批注**：连续阅读支持跨页鼠标拖拽与 Shift 键盘选区、手势页范围保留及事务级批量保存（`addAnnotationBatch`）；批注编辑仅修改类型/颜色/评论，严格保持页码、引文、坐标与 `sha256` 锚点不可变；新增引文/评论搜索与颜色/类型筛选，更新与删除（`updateAnnotation` / `deleteAnnotationChecked`）均执行乐观并发校验。
  - **P2.4 元数据提供器与离线 CSL 引用导出**：新增显式联网开关与本地缓存的元数据提供器面板（`MetadataProviderPanel`），采用草稿填入与显式核对保存，不静默覆盖用户数据；集成 `citeproc` 2.4.63 与离线 APA 7、IEEE、GB/T 7714—2015（numeric）样式及 en-US/zh-CN 本地化（[csl-export.ts](<../src/main/csl-export.ts>)、[CitationExportDialog.tsx](<../src/renderer/features/library/CitationExportDialog.tsx>)），第三方许可与归属完整记录于 [THIRD-PARTY-LICENSES.md](<THIRD-PARTY-LICENSES.md>)。
  - **P2.5 性能与可访问性**：PDF 文内搜索迁至 Web Worker（[search-worker.ts](<../src/renderer/features/search/search-worker.ts>)），连续阅读强化 10% 最小缩放与可见页槽/canvas/文本层预算控制，文献库补齐列表键盘导航、详情标签与返回焦点交接（[library-a11y.ts](<../src/renderer/features/library/library-a11y.ts>)）。
  - **P2.6 Windows x64 离线发布与校验**：实现离线组装（[package-windows.mjs](<../scripts/package-windows.mjs>)）、静态目录与 ZIP 哈希校验（[verify-release.mjs](<../scripts/verify-release.mjs>)）、PowerShell 用户级校验/安装/同版本替换/卸载脚本（[package-powershell.mjs](<../scripts/package-powershell.mjs>)）及实际安装包原生冒烟脚本（[verify-release-app.mjs](<../scripts/verify-release-app.mjs>)），说明见 [RELEASING.md](<RELEASING.md>)。
- **本轮排查并修复的问题**：
  1. [smoke-continuous-reader.mjs](<../scripts/smoke-continuous-reader.mjs#L390-L404>) 选区测试仅合成 `pointerup` 缺少前置 `pointerdown`，被 P2.3 连续页手势包络正确忽略导致超时；补齐 `pointerdown → range → pointerup` 真实手势顺序后通过。
  2. [package-powershell.mjs](<../scripts/package-powershell.mjs#L72-L108>) 原 `Get-FileHash` 在从 PowerShell 7（`pwsh`）拉起 Windows PowerShell 5.1 时受继承的 `PSModulePath` 影响找不到命令；改为纯 .NET `Get-QiduSha256`（`[Security.Cryptography.SHA256]` + `[IO.File]::OpenRead`），消除模块路径依赖并提升校验速度。
  3. [verify-release-app.mjs](<../scripts/verify-release-app.mjs>) 修复三项：在系统临时目录创建全新隔离目标 `qidu-release-smoke-*`（避免工作区继承的 `Low Mandatory Level` ACL 触发 Chromium 沙箱 `0x80000003`）；`app.evaluate` 改用 `process.getBuiltinModule` 替代不可用的动态 `import()`；直接 IPC 离线导入后执行 `page.reload()` 刷新列表。同步在 [.gitignore](<../.gitignore>) 忽略 `/release/` 并移除 4 个临时一次性 `.sh` 脚本。
- **最终验收结果（均在隔离库运行，未触及用户真实文献库）**：
  - `npm run check`、`QIDU_CNKI_ACTUAL_PDF=1 QIDU_SAND_RISK_ACTUAL_PDF=1 npm test`、`npm run build` 全部通过：**895 项 TS/真实 PDF 单测 + 22 项发布与 Windows PowerShell 测试 = 917 项通过、0 失败、0 跳过**；见 [检查](<../reports/p2-20261122/p2-final-check.log>)、[测试](<../reports/p2-20261122/p2-final-tests.log>)、[构建](<../reports/p2-20261122/p2-final-build.log>)。
  - 原生 Electron 回归全部通过：[P2 综合专项 9 组](<../reports/p2-professional-2026-11-22T08-00-04-416Z-71256-f9b050c9/acceptance.json>)、[连续阅读 13 组](<../reports/continuous-2026-11-22T15-21-01-524Z-83256/acceptance.json>)、[多文档标签 27 组](<../reports/reader-library-2026-11-22T15-21-17-711Z-76772/acceptance.json>)、[桌面主流程 32 项](<../reports/p2-20261122/release-final-desktop.log>)，页面/控制台错误为零，进程退出且隔离库清理完毕。
  - Windows 离线发布包 `qidu-0.1.0-win32-x64-p2-20261122-r2` 组装并验证通过（949 文件，目录 447,441,254 字节，ZIP 187,790,618 字节，manifest SHA-256 `e5b4d31a70816312d07a2252cb0b356f38607e7b8d7202d512b234cbbcdfec48`，ZIP SHA-256 `67e4201c51f6c4f67ed53dc6ea78b3457a22a19ffbe36c4ab63dc92e0c84296f`）：[组装回执](<../reports/p2-20261122/package-windows-r2.log>)、[静态校验](<../reports/p2-20261122/verify-release-r2.log>)、[原生安装包验收 6 组](<../reports/p2-20261122/verify-release-app-r2-v3.log>) 全部通过（覆盖 `Verify-Qidu.ps1`、`Install-Qidu.ps1 -Apply`、包内依赖解析、离线 PDF/CSL/BibTeX/备份恢复、`-Replace` 同版本替换保留隔离库与旧程序回滚目录、重启恢复、`Uninstall-Qidu.ps1 -Apply` 仅删程序保库，观测网络请求与页面/控制台错误均为零）。
- **明确边界**：`signed=false`、`publisherAuthenticated=false`、`differentVersionUpgradeTested=false`、`cleanMachineTested=false`、`airGapTested=false`；公开发行前仍需完成干净 Windows 机器验证、跨实际版本升级验证、代码签名/SmartScreen 及第三方许可（CPAL-1.0 / AGPL-3.0-or-later / CC BY-SA 3.0）合规决策。

## 2026-11-22 · 中断后接续：迟到目录导航保护与最终复验

- 从上游 content-blocked 中断恢复，核实最近范围为 P2.2 连续 PDF 阅读收尾。保留前序锚点、位置保存失败门禁及 flush→快照保护和全部既有未提交改动；本轮另修复一个独立复核发现的异步目录导航竞态，未提交或重置。
- **迟到导航失效**：保留在后台的阅读会话仍 mounted，旧目录的 `getDestination` / `getPageIndex` 回应可能在切标签、回库再打开后覆盖新锚点。新增 [请求代际门禁](<../src/renderer/features/reader/reader-navigation.ts>)，活动/可用/工作区锁状态改变、显式导航、会话写操作及卸载使旧请求失效；[阅读会话](<../src/renderer/features/reader/PdfReader.tsx#L282-L339>) 在 worker 和草稿确认等待后复核同一请求，不让旧响应清草稿、跳页或展示过期错误。A→B→A 也不会重新激活旧请求。
- 新增 [7 项延迟单元测试](<../src/renderer/features/reader/reader-navigation.test.ts>)。最终 `npm run check`、启用 `QIDU_CNKI_ACTUAL_PDF=1 QIDU_SAND_RISK_ACTUAL_PDF=1` 的 `npm test`、`npm run build` 全部 exit 0：**721 项通过、0 失败、0 跳过**；[检查](<../reports/resume-20261122/navigation-check.log>)、[测试](<../reports/resume-20261122/navigation-tests.log#L4360-L4368>)、[构建](<../reports/resume-20261122/navigation-build.log>)、[源码修订与验证回执](<../reports/resume-20261122/navigation-source-validation.json>)。既有 import.meta/CJS、混合导入及大分块警告保留。
- 当前最终生产构建的 [连续阅读](<../reports/continuous-2026-11-22T04-54-35-839Z-71152/acceptance.json>) **13 组**、[多文档标签](<../reports/reader-library-2026-11-22T04-51-17-244Z-50636/acceptance.json>) **27 组**、[桌面流程](<../reports/resume-20261122/navigation-desktop.json>) **32 项**全部通过；专项 notRun=[]，页面/控制台错误为零，Electron 退出且隔离库删除成功。
- 新增第 13 组原生回归在真实 `PDFDocumentProxy.getPageIndex` 已返回正确结果后仅延迟交付，不替换 PDF、worker 结果、canvas 或 IPC。A 第 76 页 0.449858839 → B 第 5 页 → 文献库 → B → A，释放旧第 123 页目录结果后仍为第 76 页相同比例；新的主动跳第 77 页同样不被覆盖，新的正常目录仍跳第 123 页。保存请求/响应/释放/交付时间链及方法描述符恢复证据，见 [原生测试](<../scripts/smoke-continuous-reader.mjs#L502-L585>) 和 [回归截图](<../reports/continuous-2026-11-22T04-54-35-839Z-71152/13-slow-outline-retains-page-progress.png>)。
- 已按报告身份、绝对路径及八个已知生成条目清理两份遗留、初次复验和最终复验桌面临时库；[初次回执](<../reports/resume-20261122/desktop-cleanup.json>)、[最终回执](<../reports/resume-20261122/navigation-desktop-cleanup.json>) 均保留，没有触及用户文献库。
- 更新 [接管记录](<../reports/TAKEOVER-20261122.md>)。content-blocked 是模型调用链上游 HTTP 400，不是栖读编译/运行错误；返回没有命中内容、规则或审核阶段，不能认定某个词或压缩为原因。本轮只携带必要任务摘要/当前代码，减少历史日志回灌，不原样重试失败请求。近期连续阅读切片完成；P1.3 长期使用与后续 P2 仍按 [ROADMAP](<ROADMAP.md>) 验收，不宣称整阶段完成。

## 2026-11-22 · P2.2 连续阅读收尾与会话接管复验

- 恢复两个不可用会话的最后需求，保留所有既有未提交改动，继续最近的连续滚动 PDF / 按需渲染收尾。连续阅读支持跨页滚轮、远页/目录/搜索/坐标批注定位，活动页及邻页按需绘制，离屏释放 canvas；非活动标签不绘制。单页模式保留。
- 修复页内进度丢失：在按文献 id + SHA256 绑定的阅读会话保存页码、页内比例和页间偏移；滚动立即捕获，标签切换、回库再继续阅读、缩放与原生窗口调整均恢复同页相对进度。显式导航覆盖旧锚点。锚点仅保存于运行期内存；重启恢复 SQLite 已保存页码，不承诺页内比例或未保存草稿持久化。
- 修复位置保存失败仍关闭/返回的问题：新增类型化顺序队列，最新请求失败由退出 flush 重试一次；持续失败保留标签、最新页和笔记/评论草稿，提示重试并解除忙碌锁。旧请求成功不覆盖新失败，成功重试清除旧位置错误，其他批注/操作错误继续保留；原文替换/删除后的不可写旧会话跳过位置写入，不无限阻止清理。13 项队列单元测试覆盖顺序、失败/恢复、并发 flush、新请求与观察器异常。
- 独立复核发现并修复 flush 与快照之间的晚写竞态：关闭/返回的整个操作冻结阅读视口、滚动发布及标记导航；flush 纳入 rAF 尚未发布的 live anchor，重复页码提交去重，避免后续 effect 再写。真实主进程位置保存持续失败、健康快照与快照等待时滚轮/脚本跨页滚动均纳入原生回归。
- 最终 `npm run check`、启用 `QIDU_CNKI_ACTUAL_PDF=1 QIDU_SAND_RISK_ACTUAL_PDF=1` 的 `npm test`、`npm run build` 通过：714 项通过、零失败、零跳过。证据：[检查](<../reports/takeover-20261122/check.log>)、[测试](<../reports/takeover-20261122/tests.log>)、[构建](<../reports/takeover-20261122/build.log>)。保留既有 import.meta/CJS、混合导入和大分块警告。
- [最终连续阅读原生验收](<../reports/continuous-2026-11-22T03-46-03-244Z-24888/acceptance.json>) 12 组通过：160 页混合尺寸 PDF 与 12 页 PDF、远页目标/搜索/批注实际进入视口、最多 7 个连续 canvas、隐藏标签 canvas=0、800px 与单页兼容、重启页码及原文哈希。第 76 页切换标签和回库后比例均为 0.449858839，缩放/调整窗口后为 0.449722882 / 0.449756569，显式导航重置为 0；容差 0.03。
- [最终多文档原生验收](<../reports/reader-library-2026-11-22T03-43-10-078Z-67968/acceptance.json>) 27 组通过：位置持续失败时两次关闭/返回均保留会话且解锁；恢复真实处理器后 SQLite 第 1 页更新至第 4 / 2 页，新标签读回正确页；返回保留草稿且清除陈旧失败反馈；flush 后快照等待期间新增失败写入为 0。含既有草稿/冲突/删除防复活、8 标签、文献侧栏及原文哈希回归。两套专项的页面与控制台错误均为零，Electron 已退出且隔离库已清理。
- 最后构建的 [32 项桌面流程](<../reports/desktop-smoke.json>) 全部通过，页面错误为零，覆盖导入、阅读/标注/笔记、重启、全文索引、导出、备份恢复和窄窗。外部书目查询仍使用确定性 no-match 注入，不等于真实网站完整验收。接管范围与未完成边界见 [接管记录](<../reports/TAKEOVER-20261122.md>)；P1.3 长期使用、极端短页/超窄 fit 的实际可见范围、复杂批注、元数据提供器/CSL 与安装发布仍待后续验收，不宣布 P1/P2 整阶段完成。

## 2026-11-22 · 阅读时直接打开文献

- 阅读标签左侧增加“打开文献”入口，可在当前阅读区搜索个人名称、正式题名、作者、文件名及标签，按专题或“未归入专题”筛选；点击直接打开新标签或回到已有标签，无需绕回文献库。列表显示当前阅读/已打开状态，保留搜索条件；搜索作用于全库，最多展示前 100 条并提示缩小范围。
- 侧栏按需覆盖在左侧，选中后收起，不改变 PDF 阅读宽度；支持 Escape 收起并回焦，点击外侧或焦点离开时收起。阅读工作区固定在视口高度内，长文献列表内部滚动；侧栏打开期间底层阅读内容设为 inert，保留页面渲染与草稿，防止 PDF 加载完成后的自动聚焦抢走侧栏焦点。保存期间停用打开和切换，沿用原有 8 标签上限、原文哈希绑定、独立页码/搜索/草稿及冲突保护。
- 本次 `npm run check`、启用两份真实 PDF 的 `npm test`、`npm run build` 均通过：696 项测试通过、零失败、零跳过。证据：[检查](<../reports/reader-library-check.log>)、[测试](<../reports/reader-library-tests.log>)、[构建](<../reports/reader-library-build.log>)。保留既有 import.meta/CJS、混合导入及大分块构建警告。
- [最终原生验收](<../reports/reader-library-2026-11-21T16-24-38-659Z-48580/acceptance.json>) 25 组全部通过，包含原有 22 组多文档流程及侧栏搜索/专题、直接开关文献和 800px 覆盖层。确认两份文献切换保留页码、缩放、搜索、笔记/评论草稿，侧栏不绕回文献库；保存等待时禁止侧栏切换，第 9 标签被拒绝。800×900 下工作区与文档均为 800×900，侧栏宽 340、高 837、底部恰为 900，打开前后 PDF 视口、页面及 canvas 几何完全一致。底层 viewport/search 的原生 DOM focus 被阻止，Ctrl+F 留在侧栏；这是确定性聚焦冲突覆盖，未另执行延迟 readPdf 的完整链路。生成夹具作者为空，作者搜索分支未单独实测；标题、文件名、标签和专题已实测。9 份源 PDF 与托管副本哈希保持一致，页面/控制台错误均为零，Electron 已退出，隔离库已清理。

## 2026-11-21 · P2.1 多文档阅读标签

- 阅读场景增加最多 8 个文献标签，同一文献重复打开回到原标签；每篇独立保留页码、缩放、文内搜索、笔记与评论草稿。返回文献库保留阅读会话，可从“继续阅读”恢复；关闭有草稿的标签需确认，关闭最后一个标签后回库。标签支持左右方向键、Home/End 与窄窗口横向滚动。
- 会话按文献 id 与原文 SHA256 绑定，只有活动标签绘制 PDF 页面及响应阅读快捷键。保存期间阻止切换、关闭和返回；隐藏标签的未保存草稿仍保护退出。删除文献或恢复文献库前先处理对应阅读标签；遇到原文替换或文献消失，保留旧草稿供复制并停止写入。
- 本轮保留会话仅限应用运行期间；重启后恢复已保存的笔记、坐标批注和阅读页码，不持久保存未保存草稿或标签列表。P1.3 长期使用验收继续积累，后续滚动虚拟页、复杂批注与发布可靠性仍属 P2。
- 独立复核发现的笔记版本冲突与快速重开旧页码问题已修复：干净笔记随库内更新/删除同步，脏稿保留；更新已有笔记前核对已存正文，变更或删除时拒绝覆盖，可载入已存版本或另存新笔记。关闭/返回先等待页码写入与快照刷新，等待期间禁止重开，刷新失败保留会话。现有两次 IPC 核对不构成跨窗口原子比较写入。
- 最终 `npm run check`、启用两份真实 PDF 样本的 `npm test`、`npm run build` 通过：696 项测试通过、零失败、零跳过；证据：[检查](<../reports/p2-reader-check.log>)、[测试](<../reports/p2-reader-tests.log>)、[构建](<../reports/p2-reader-build.log>)。保留既有 import.meta/CJS、混合导入及大分块构建警告。[最终多文档原生验收](<../reports/p2-reader-2026-11-21T14-41-18-307Z-36780/acceptance.json>) 22 组全部通过：9 篇生成 PDF、21 页，覆盖双文档独立草稿、真实保存失败/重试、版本冲突与删除防复活、A/B 快照各延迟 1000ms 后立即重开仍在第 2/4 页、8 标签上限及 800px 键盘操作；9 份源文件和托管副本哈希一致，页面/控制台错误均为零，两次 Electron 正常退出，测试库已清理。原有 [32 项桌面流程](<../reports/p2-reader-desktop.log>) 回归通过。
- 验收脚本同步保留阅读会话的新行为：返回库后搜索/笔记/目录面板保持原状态，返回本身不丢弃阅读草稿。专项首轮将“只读快照等待”额外断言为必须阻止退出，现按“页码已写入且无脏稿时不阻止退出”记录实际结果；忙碌期间的切换/重开门禁、真实保存期间的退出保护保留并通过。原始失败报告及[预期说明](<../reports/p2-reader-2026-11-21T14-41-18-307Z-36780/harness-expectation.json>) 已保留。

## 2026-11-20 · 修复粘贴知网网络首发引用漏字段

- 用用户原文复现：`[J/OL].期刊,1-16[2026-11-20].链接` 只能保存题名和作者简称，原因是原解析分支要求期刊名后有独立出版年。现在识别期刊、页码及纯文本或 Markdown 链接，方括号日期不写入出版年。
- “保存并更新”遇到知网首发引用时，若本地 PDF 的题名、链接及已填字段吻合，优先用 PDF 补 DOI、首发年份和完整作者，保留引用中已填的字段。其他引用继续走原查找流程。
- 用实际 PDF 和用户粘贴的引用在隔离 Electron 中做离线保存和重启验证；原有英文引用修正烟测通过。`npm run check`、`npm test`、`npm run build` 通过，685 项测试通过，2 项条件测试跳过。

## 2026-11-20 · 修复知网网络首发论文识别

- 原始 PDF 复现：知网加盖的网络首发封面被当成正文，大字“《煤田地质与勘探》网络首发论文”被误作题名，带标签的作者、首发年份和期刊没有读取，正文首页的 DOI 也被跳过。
- 优先读取由页眉与引用格式互相印证的封面题名、作者、期刊和网络首发日期。正文首页重复题名并有同一期刊页眉时，才从题名前的显式字段补取 DOI。卷、期、页码留空。
- “重试识别”可修复旧封面题名；若用户已手动保存匹配的题名，只补齐缺失字段。已保存的作者缩写与 PDF 作者顺序吻合时，可补齐结构化作者列表，保留用户输入。
- 使用原始样本在隔离 Electron 文献库验证新导入、旧识别记录重试、手动修正记录重试三条路径。保留阅读位置、名称、标签，验证原始 PDF 哈希不变。结果见 `reports/metadata-5039-electron.json`。
- `npm run check`、`npm test`、`npm run build` 通过；682 项测试通过、2 项实际样本条件测试跳过。

## 2026-11-19 · 修复内置浏览器新标签页下载丢失来源

- 用户在知网页面点击下载后看到知网 `bar.cnki.net` 返回的“来源应用不正确（01）”，同机普通浏览器可以下载。截图显示请求进入知网错误页，不能据此确认站点的具体校验条件。
- 栖读把网页的新窗口请求转到当前视图时原先只保留 URL，丢失 Chromium 提供的 Referer 与来源策略。现在转到当前页时一并传递原始来源信息，不为 `noreferrer` 链接补造来源。导航限制、网页会话隔离和 PDF 校验保持原有规则。
- 隔离 Electron [浏览器回归](../reports/embedded-browser-2026-11-19T15-47-36-712Z-50680/acceptance.json) 16 组通过：模拟要求来源的 PDF 新标签页链接，旧实现进入拒绝页，修复后下载完成且来源页保留；`noreferrer` 测试确认未发送来源。本轮未验证用户登录后的真实知网下载。
- `npm run check`、`npm test`、`npm run build` 均通过；677 项测试通过、2 项环境样本跳过。日志见 `reports/cnki-download-20261119/`。

## 2026-11-18 · 修复重复焦点框与弹窗阴影

- 阅读器和学术检索的局部 outline 仅用于按钮及其他非文本交互控件；input、select、textarea 统一沿用全局焦点样式，阅读器中带 tabindex 的文本控件也不叠加外框。按钮的键盘焦点提示保留。
- 补充 `--shadow-dialog`，设置与专题重命名弹窗使用同一阴影，其数值与已有确认弹窗一致。
- `npm run check`、`npm test`、`npm run build` 通过：677 项测试通过，2 项实际 PDF 条件测试跳过。构建仅保留既有警告。日志位于 `reports/ui-fixes-20261118/`。
- 隔离 Electron 实测 7 个输入控件的焦点样式，检索方式/来源、阅读器缩放/笔记均无独立 outline 且保留焦点阴影；键盘 Tab 返回按钮仍显示 outline。设置及重命名弹窗计算阴影均生效，CSS 未定义变量检查为空。截图与计算样式见 `reports/ui-fixes-20261118/visual-probe.json` 及同目录图片。
- 布局交互 5 组、内置浏览器 15 组回归通过，含拖拽/收起、草稿保留、弹窗焦点与浏览器地址栏单层焦点。测试实例与自身隔离目录已清理。此次修复关闭下方复核记录中的两项待修复问题。

## 2026-11-18 · Gemini UI 改版复核

- 检查范围：`9dcab39..231a6c6` 的 7 个 CSS 文件，含配色、排版、面板、弹窗和焦点样式；本次为审查，未修改生产 UI。
- 重新运行 `npm run check`、`npm test`、`npm run build` 均通过；单元测试共 679 项，677 通过，2 项实际 PDF 条件测试跳过。日志保存在 `reports/ui-review-20261118/`。构建保留已有 CJS/import.meta、混合导入和大分块警告。
- 隔离 Electron 回归通过：桌面主流程 32 组、布局交互 5 组、内置浏览器 15 组。覆盖导入/阅读/笔记、800/1024 窗宽、鼠标与键盘调宽/收起、隐藏草稿、确认弹窗和浏览器下载导入。浏览器使用固定网络样例，未重新验证真实学术网站访问；测试没有使用用户文献库。
- 待修复：全局文本控件焦点新增 3px 阴影，但阅读器和学术检索的局部 `:focus-visible` 仍加 2px、偏移 3px 的 outline。实测“检索方式 / 检索来源”、阅读器缩放和笔记输入框仍叠加焦点边框；文献库搜索框与浏览器地址栏没有复现。证据：`reports/ui-review-20261118/visual-probe.json` 与 `academic-select-1.png`、`reader-notes-focus.png`。
- 待修复：设置和专题重命名弹窗使用 `var(--shadow-dialog)`，但变量未定义，计算后的 `box-shadow` 为 `none`。应补齐该 token 或使用已有阴影变量。证据同上及 `settings-dialog.png`。
- 视觉探针已关闭自身 Electron 并清理自身隔离目录；桌面主回归按原脚本保留临时测试库供诊断。复核结果不代表 P1 全阶段完成。

## 2026-11-17 · 学术文献工作台前端设计与色彩重塑（Oxford Navy）

- **全新现代学术色彩体系（Oxford Navy & Clean Slate）**：
  - 彻底摒弃原有发闷的沼泽黄绿色底色（`#eef2ed`、`#355e4c`），重构为权威严谨的现代学术蓝调（类似 Nature / Zotero 7 / 顶刊数字出版物视觉体验）。
  - 主基调采用 Oxford Navy（`#1e40af` 藏青 / `#1e3a8a` 深度深蓝 / `#eff6ff` 冰蓝柔和底色），搭配清爽 Slate 冷灰白背景（`#f4f6f9` 底布、`#f8fafc` 画布、`#ffffff` 纸张卡片）。
  - 文字字阶采用深邃岩板墨色（`#0f172a` 主文字、`#334155` 次级信息、`#64748b` 弱化标注），对比度高、阅读清晰舒适、无视觉疲劳。
  - 阅读器背景切换为抗反光冷灰雾面（`#f1f5f9`），多层纸张投影，专注纯粹阅读；学术期刊级别徽章重置为规范的学术色彩（北大核心蓝紫、CSCD绯红、中科院蓝墨、预印本暖琥珀）。
- **输入控件与全文检索交互体验修复**：
  - 修复全文检索与文本输入框聚焦时出现“外层悬浮蓝框 + 内层灰框”的双层框视觉异常（原因为全局 `focus-visible` 对文本输入框错误设置了 `outline-offset: 3px`）。
  - 建立规范的控件焦点系统：交互性按钮/标签页/复选框保留清晰键盘无障碍焦点轮廓；文本输入框（`input`、`textarea`、`select`）改用紧密贴合的平滑微光环（`outline: none; border-color: var(--green); box-shadow: 0 0 0 3px rgba(30, 64, 175, 0.12)`）。
  - 全文检索栏排版升级：输入框与搜索按钮统一度量衡为 38px 高度、6px 圆角，搜索按钮设为主题色主操作按钮，与顶部文献搜索栏及学术搜索输入框风格保持严格一致。
- **视觉系统与排版标准升级**：
  - 引入更具学术厚重感与耐看性的双字体排版系统：UI 无衬线系统栈与正文标题学术人文衬线栈（`"Noto Serif SC", "Source Han Serif SC", "Songti SC", SimSun, Georgia, "Times New Roman", serif`）；等宽数字（`font-variant-numeric: tabular-nums`）全面应用于年份、页码、DOI 与计数徽标。
  - 规范 Design Tokens：增补 `--bg-canvas`、`--bg-subtle`、`--ink-secondary`、`--line-subtle`、`--line-strong` 与多层柔和阴影（`--shadow-xs` 至 `--shadow-dropdown`），提高层级对比度并减轻视觉疲劳。
  - 全局接入极细扁平自定义滚动条（6px 纤细滑块、悬停响应、完全透明轨道），移除 Windows 原生宽厚灰白滚动条的割裂感。
- **侧边栏与导航优化**：
  - 严格限制侧栏及专题列表横向溢出（`overflow-x: hidden; overflow-y: auto; max-width: 100%`），专题名称自动收缩省略并保留悬停 title 与键盘聚焦完整展示，彻底杜绝局部横向滚动条（解决 UI-01 遗留视觉隐患）。
  - 品牌区从方块印章升级为精致圆角徽标；优化“导入 PDF”主按钮微投影与悬停交互反馈；导航项（`.nav-item`）间距对齐，计数采用胶囊微标。
- **文献列表卡片与信息层级**：
  - 文献列表行（`.paper-row`）增加平滑过渡与悬停高亮；选中行（`.selected`）采用典雅 Oxford Navy 指示条（3.5px 藏青）与清爽冰蓝高亮底色；多选态（`.multi-selected`）具有清晰的层级反馈。
  - 重塑 `.paper-glyph` 纸张质感：折角微裁切与精致 PDF 标示。
  - 保持论文题名字号（desktop 20px / 窄屏 18px）以严格符合已有测试断言，行高调优至 1.45~1.55；作者与出版物（venue）分行层级更加分明；标签行药丸胶囊化，阅读状态与标星指示更加清晰。
- **详情面板与分段控制**：
  - `.detail-tabs` 升级为现代学术分段控制器（Segmented Control）交互风格，激活选项卡白底微投影，未激活态平滑悬停。
  - 元数据展示卡片化（`.paper-information-fields`），统一名值表（dt/dd）对齐与字阶；引用修正与管理文献折叠面板内边距与排版规整。
- **独立阅读器与学术搜索协同**：
  - 阅读器顶部工具栏、翻页器、缩放器以及侧栏切换按钮对齐；PDF 视口增加多层纸张微投影（box-shadow），增强阅读专注度。
  - 学术搜索结果卡片与内置浏览器地址栏焦点样式保持既有无独立边框、单层容器边框与内阴影断言。
- **严格测试与构建验收**：
  - `npm run check` 严格类型检查 100% 通过（0 错误）。
  - `npm test` 自动化单元测试通过（677 项测试通过，2 项真实环境样本跳过，0 失败）。
  - `npm run build` 生产构建成功产出 main、preload、renderer 与离线 PDF 资源。
  - Electron 隔离原生桌面回归测试通过：`smoke-desktop.mjs`（32 组全部通过）、`smoke-library.mjs`（17 组全部通过）、`smoke-automatic-ranking.mjs`（5 组全部通过）、`smoke-layout-interactions.mjs`（5 组全部通过）、`smoke-embedded-browser.mjs --buildready`（15 组全部通过）。

## 2026-11-17 · 初始化 Git 仓库

- 在项目根目录初始化本地 Git 仓库，默认分支 `main`，以现有正式源码、测试、脚本、文档与历史原型建立初始版本。使用本机已有 Git 提交身份，不配置远程仓库。
- 补充忽略本地验收产物 `reports/`、误生成运行目录 `undefined/`、本地备份和私钥文件；已有依赖、构建、日志、环境变量、SQLite 文件忽略规则保留。忽略项仍留在磁盘，不删除实际文件。
- 增加 `.gitattributes` 统一文本 LF 换行，图片/PDF/字体保持二进制。验收报告由本机测试重建，不随初始提交上传。
- 初始化前检查、测试和构建通过：677 项通过、2 项真实样本条件跳过；暂存清单确认运行产物不在提交中，凭据模式扫描未发现未标记的候选。首次提交保留现有源码格式，不做全局格式化。

## 2026-11-17 · 修复 P1 真实样本识别与侧栏溢出

- 界面复核额外修复状态误报：已由封面/摘要页确认题名且具有作者和年份的学位论文，在在线补全失败时显示“信息不完整”，不再把已完成的本地识别标成整体失败；内部识别证据只用于当前任务，不改数据库契约或把学校写入期刊。新增状态回归与真实界面断言。

- 学位论文新增有界封面识别：要求明确的题目、专业、研究生、导师字段，按封面位置提取题目，去掉与可见行重叠且被完整包含的残留文本；再检查第 2–4 页，只有摘要页独立重复同一完整题名才采用。支持本次真实 85 页论文的题目、吴杨思嘉、2026；不把校名当期刊，不引入 OCR/AI 或新依赖。为旧版校名误作题名的记录提供精确替换证据，沿用原有手工信息保护。
- 中文期刊保留作者片段之间的排版间距，恢复内部留空的二字姓名与相邻作者分界。新增无“引用格式”前缀的自引支持，但必须同时匹配刊头年份/卷期、题名、期刊名和作者前缀；中图分类号/文献标识码所在 DOI 栏仅在上述身份确认后采用，多个 DOI 仍由原有冲突检测拒绝。真实《基于滑动窗口的水力压裂井底压力实时计算研究》恢复六位作者、石油机械、2025、53(4):96–100 和 DOI 10.12473/cpm.202403097。
- 专题列表 grid/flex 允许名称收缩，保留图标及计数，长名称省略且悬停可查看，键盘聚焦时换行展示完整名称。未简单隐藏侧栏溢出。真实界面测试覆盖中文和连续英文长名称、160–340px 宽度，无侧栏横向滚动。
- [最终真实专题原生验收](../reports/p1-daily-1794910628269/acceptance.json)通过，`metadataFindings: []`；4 篇真实论文导入/阅读/笔记/离线重启/导出/大库检查以及两条旧错误记录点击“重试识别”全部通过，保留笔记、专题和阅读位置，原文/托管副本哈希不变。截图等待数据库与可见信息栏均更新后保存，避免用后台已完成但界面未刷新的截图充当通过证据。先前截图/作者分隔符断言失败记录保留；最终已按每位作者断言界面。
- 增加 11 项边界回归：封面证据不足、无独立题名确认、重叠文字、作者/年份冲突，自引题名/作者/卷期不符、正文/低位 DOI、重复自引和多 DOI。`npm run check`、`npm run build` 通过；默认测试套件含 2 条样本条件开关；本轮开启两份已有真实样本后 [679 项全通过](../reports/p1-fixes-tests-all-samples.log)，无失败/跳过。
- 最终构建下 [P1 15 组](../reports/p1-20261117101720503/acceptance.json)、[桌面 32 组](../reports/p1-fixes-desktop.log)、[布局 5 组](../reports/layout-interactions-1794910665367/acceptance.json)、[自动期刊 5 组](../reports/automatic-ranking-1794910670290/acceptance.json)均通过。新增专项使用隔离库并完成清理，未修改用户实际文献库；已有记录重启应用后可点击“重试识别”，无需重新导入。P1 长期使用与真实网站验证码后的流程仍待验收。

## 2026-11-17 · P1 综合回归与真实专题测试

- 按用户要求执行测试，使用隔离 Electron/SQLite 文献库。更新 `smoke-p1-research.mjs` 的原生浏览器来源选择与新期刊信息区域，更新 `smoke-desktop.mjs` 的应用内确认、隐藏保留草稿及面板焦点范围；退出保护探针独立控制并恢复原生 confirm，失败报告不再保留旧的通过结果。浏览器单层焦点边框断言、拖动稳定/命中断言同步更新。
- [P1 15 组](../reports/p1-20261117094437216/acceptance.json)、[桌面 32 组](../reports/p1-current-desktop.log)、[浏览器 15 组](../reports/embedded-browser-2026-11-17T09-53-48-925Z-61688/acceptance.json)、[应用内书目 9 组](../reports/internal-search-2026-11-17T09-53-56-100Z-52564/acceptance.json)、[布局 5 组](../reports/layout-interactions-1794909248838/acceptance.json)、[自动期刊 5 组](../reports/automatic-ranking-1794909145878/acceptance.json)通过。真实联网 OpenAlex/Crossref 检索、保存和离线重启也通过；Google Scholar/知网仍停留验证页。
- 新增 `scripts/smoke-p1-daily.mjs` 与 `npm run test:p1-daily`，4 篇真实压裂论文完成阅读、笔记、重复导入、重启、导出与原文哈希检查；附加 1000 条模拟记录/2000 条笔记测大库响应。最终报告明确区分工作流通过和元数据验收失败：发现学位论文将英文校名当题名，另一篇中文期刊漏识别作者/年份/期刊/DOI；另有长专题名侧栏横向滚动的视觉问题。产品实现本轮未修改，缺陷尚未修复，不能宣称 P1 完成。
- 完整结果、证据、原因定位、复跑说明及剩余范围见 [P1 当前验收记录](P1-ACCEPTANCE.md)。测试原文和托管副本哈希未变，未访问实际用户数据库；本轮新专题/浏览器/布局/排名/检索专项临时目录已清理。P1/桌面旧脚本仍保留各自隔离库供复现，未尝试清理此前被审批拦截的目录。
- 类型检查、单元测试与构建通过：666 通过、2 项既有条件跳过、0 失败；已知真实样本识别失败单独记录在专项验收中。

## 2026-11-17 · 搜索栏单层焦点边框

- 补齐上轮遗漏的搜索来源 select：展开/键盘聚焦时也只在原边框上变色加粗，移除外围 outline。[原生补验](<../reports/source-focus-1794906974700/acceptance.json>)确认打开下拉框无额外描边，方向键切换来源和对应搜索占位文字正常；已检查截图。重新运行 check、test、build 通过。
- 修正文献库搜索栏外层边框与内部 input 焦点描边叠加，以及学术搜索框边框外再出现 outline 的双框效果。文献库和地址栏由外层容器统一显示焦点边框，网页检索词与应用内检索框在自身边框上变色、向内加粗；保留键盘焦点提示，按钮等其他控件不受影响。
- `npm run check`、`npm test`、`npm run build` 通过（666 通过、2 项既有条件测试跳过）。[隔离原生验收](<../reports/search-focus-1794906810287/acceptance.json>)检查四处输入的实际计算样式，确认聚焦时无额外 outline，容器内 input 无独立边框；已检查文献库、学术检索和地址栏截图。验收进程与临时目录已清理。

## 2026-11-17 · 可拖拽面板与应用内确认弹窗

- 主导航、论文信息、阅读器目录与笔记/批注面板加入拖拽分隔条；左右调宽，缩到阈值后显示“松开收起”，松开收起并保留原宽度。导航留窄展开入口，论文信息从顶部重新展开，阅读面板沿用工具栏入口。提供方向键微调、Enter/Home 收起、End 最大宽度、拖拽中 Escape 取消，以及按钮切换宽度的替代操作。宽度和导航收起状态仅存本机布局偏好，窗口变窄时限制宽度；窄窗口维持覆盖式信息面板和阅读器侧栏。
- 收起论文信息和阅读面板不销毁编辑器、不清空草稿；重开恢复输入。切换文献/专题、丢弃修改及退出阅读器仍保留草稿确认，保存期间的关闭/切换保护继续有效。收起后的信息入口放在顶部工具栏，不占列表列宽。
- 新增 ConfirmProvider/ConfirmDialog，将文献移入回收站、永久删除/清空、专题删除、笔记与批注操作、草稿切换等常用确认迁到应用内 dialog。统一配色、遮罩、标题、简洁说明与明确操作按钮，危险动作红色显示；初始焦点为取消，Tab 保持在弹窗内，Escape/遮罩点击取消，结束后恢复焦点，卸载取消待处理请求。文件选择、主进程恢复确认和系统退出保护保持各自原流程。
- `npm run check`、`npm test`、`npm run build` 通过：668 项测试，666 通过、2 项既有真实 PDF 条件测试跳过、0 失败；构建保留原有警告。同步 `smoke-library.mjs` 的应用内弹窗操作和“隐藏保留草稿”预期，[17 组文献库原生回归](<../reports/layout-interactions-library.log>)通过，覆盖实际永久删除/清空后的 PDF 保留、批量操作、保存锁、筛选和窄窗口键盘操作。
- 新增 [专项原生验收](<../reports/layout-interactions-1794906411995/acceptance.json>)，使用真实 PDF、生产 Electron/IPC/SQLite 与隔离目录：拖拽/键盘调宽、Escape 回滚、拖到底收起、重开草稿、取消删除、焦点与遮罩、阅读器目录/笔记、800px 布局、完整重启偏好恢复和 PDF 哈希保持全部通过。未出现原生 confirm 或渲染错误；专项进程与临时目录已清理。已检查 [清空回收站弹窗](<../reports/layout-interactions-1794906411995/clear-trash-dialog.png>)、[宽窗口布局](<../reports/layout-interactions-1794906411995/resizable-library-1440.png>)和[窄窗口信息面板](<../reports/layout-interactions-1794906411995/information-800.png>)。

## 2026-11-17 · 导入后自动补全期刊级别

- 原流程只自动补全书目，期刊级别需要单独点击查询。现在配置 easyScholar 后，在线导入的书目识别结束、修正期刊信息、采用搜索结果时会自动排队查询；保存密钥、重启和恢复后会补查已有期刊。仅已识别的正式期刊论文参与，预印本、会议及未知出版类型跳过。离线导入的 online=false 保留到识别结束和重启，不自动联网查级别。
- 主进程 ResearchService 管理后台队列，与手动请求共用单请求锁及至少 3 秒的请求间隔；同刊复用 SQLite 缓存，失败/空结果在本次运行内抑制重复自动请求 10 分钟，仍可手动重试。排队和请求中检查文献身份，恢复/清除密钥/退出取消旧任务；查询期间的新修正不会被旧结果覆盖，也不会被旧任务的失败退避阻止。
- 新增窄桥接 onJournalRankingUpdated，后台结果写缓存后推送给共享标签 store；列表和已打开的信息面板同步显示，无需刷新或重开。列表本身仍只读缓存。设置文案同步为自动补全，密钥继续使用系统安全存储，仅期刊名与密钥发送给服务。
- `npm run check`、`npm test`、`npm run build` 通过：668 项测试中 666 项通过、2 项既有真实 PDF 环境开关测试跳过、0 失败。新增同刊去重、不同刊串行限速、无密钥/非期刊跳过、陈旧身份/恢复取消、失败抑制、查询期间修正后重试及事件桥接测试。构建保留既有警告。
- [真实 PDF 原生验收](<../reports/automatic-ranking-1794905025745/acceptance.json>)通过：默认导入自动出现标签、已打开详情同步更新、改期刊后自动换标签、配置密钥补查旧文献、离线导入与重启不联网、缓存复用与原始 PDF 哈希保持。[中文期刊原生回归](<../reports/journal-ranking-1794905166072/acceptance.json>)通过，含钻采工艺、石油科学通报、离线缓存、失败保留及宽窄布局。使用隔离库与确定性服务响应，不使用真实密钥，不把模拟分区当作真实查询结果。
- 附加执行旧 P1 综合脚本，因仍查找已改版的 `.academic-source-list input` 而在学术搜索阶段超时，尚未进入期刊段；[失败记录](<../reports/p1-20261117084627373/acceptance.json>)保留，不宣称综合回归通过或 P1 完成。本轮仅同步其中期刊自动查询的新预期，搜索选择器待该脚本后续维护。测试进程已关闭，两个期刊专项脚本的临时库已清理；P1 临时库 qidu-p1-research-9eiwim 的删除被自动审批策略拦截，暂时保留。

## 2026-11-17 · 粘贴引用修正与保存后自动补全

- 确认“管理文献”中的自定义标签保存后显示在文献列表，前四项之外新增 +N 提示与完整剩余标签名称，避免误以为未保存。自定义标签与期刊级别仍分别展示。
- “修正论文信息”默认展示引用输入，支持常见 GB/T、APA、数字顺序英文引用、单条 BibTeX/RIS，以及直接输入题名；本地解析后显示可编辑的题名与 DOI、作者/期刊/年份预览。“保存并更新”先保存用户核对的书目，再由现有后台队列查询：有 DOI 走 Crossref，否则用已保存题名走 OpenAlex。复杂表单收进“手动编辑”，仍保留全部字段和有序作者操作。
- 引用修正按完整书目字段组替换，清除旧错误 DOI、结构化作者和旧来源，保留个人名称、标签、专题、笔记及原文。缩写作者/et al. 的引用文本先保存为手动信息，补全只采用唯一精确题名或 DOI 且题名一致的结果；联网失败保留已修正内容。未识别题名时要求用户填写，不宣称能解析任意引用格式；原始引用不上传网络。
- refreshMetadata 新增可选布尔 useSavedCitation，仅显式修正/重试时启用；IPC 校验类型，默认自动识别仍保护手动字段。该模式不重新提取 PDF 题名，排队时保存书目指纹，排队期间或查询中的新编辑会取消旧结果；当前 PDF 识别正在运行时，引用修正能排到下一项执行。
- 引用草稿接入原有离开/关闭保护与保存锁，保存期间禁用输入；管理、名称、引用与详细手动草稿共同维护脏状态。新增测试覆盖四类引用格式、题名模式、错误/多条/过长输入、显式补全、失败保留、旧任务替换、排队后的人工修改保护和桥接参数。
- `npm run check`、`npm test`、`npm run build` 通过：[检查](<../reports/citation-correction-check.log>)、[测试](<../reports/citation-correction-tests.log>)、[构建](<../reports/citation-correction-build.log>)。663 项测试中 661 通过、2 项原有环境样本跳过、0 失败；[17 组原生日常文献库回归](<../reports/citation-library-regression.log>)通过，包含收起后的手动编辑、草稿取消、保存锁与窄窗交互。
- 新增 scripts/smoke-citation-correction.mjs，[最终 5 组原生专项验收](<../reports/citation-correction-1794902611044/acceptance.json>)通过：实际 PDF/生产 IPC/SQLite/UI，提供器使用确定性响应，验证标签 +2、APA 粘贴核对、清除旧 DOI 后按正确题名查询、完整作者补回、断网保留、DOI 路径、重启与窄窗口。测试进程与隔离临时库已清理。[宽窗预览](<../reports/citation-correction-1794902611044/citation-preview.png>)和[窄窗预览](<../reports/citation-correction-1794902611044/citation-800.png>)已检查。
- 另外通过[真实 OpenAlex 题名查询](<../reports/citation-title-live.json>)验证用户此前的英文论文能得到唯一精确结果及五位作者、DOI 10.1016/j.engappai.2025.110935；与原生模拟提供器验收分别记录。无新增依赖或数据库迁移，P1.3 持续使用验收状态不变。

## 2026-11-17 · 修复出版社刊头被误识别为论文题名

- 用户实际 PDF：`E:/1/Downloads/1-s2.0-S0952197625009352-main.pdf`，16 页，SHA-256 `b844f53aebc0f11d410e72bec0498f51692aa87d55bb9165fd6329e4fa8cf49d`。复现发现原排版规则选择了字号更大的刊名 Engineering Applications of Artificial Intelligence，覆盖正确内嵌题名并清空作者等字段，随后错误题名查询无法自动采用。页首运行刊头另有字体映射异常（Artiϧcial），正文 DOI 在首页底部，不满足原上半页 DOI 规则。
- 新增通用出版社刊头结构识别：页顶卷年/文章号、重复刊名、journal homepage 相互印证后排除刊头区域，再定位正文题名；字体映射异常时使用准确 Subject 引文、刊名、卷年/文章号共同校验，不全局替换字符或硬编码本论文。首页底部 DOI 必须与 Subject 引文、刊头和邻近出版历史块吻合，且内嵌题名与可见题名一致；一般正文引用仍不能充当论文 DOI。
- 识别小字号字母单位标记，按首页作者行补全仅有首作者的 PDF 信息。该原文件现可离线提取完整题名、Tao Zhang / Yuan Zhong / Jing Zhou / Ping Li / Jie Gong、2025 年、期刊、卷 154、文章号 110935、DOI 10.1016/j.engappai.2025.110935。随后真实 Crossref DOI 查询返回并自动保存正式记录。
- 对历史“只有刊名误作题名、其他出版字段为空”的 PDF 来源记录，提取时给出精确旧值证据，重试识别可修复；手动、已确认来源或已有独立书目字段仍受保护。已有完整本地出版信息时，在线补全失败显示部分完成状态，不再把本地成功识别标成整体失败。
- `npm run check`、`npm test`、`npm run build` 通过：[检查](<../reports/elsevier-check.log>)、[测试](<../reports/elsevier-tests.log>)、[构建](<../reports/elsevier-build.log>)。652 项测试中 650 通过、2 项原有环境样本跳过、0 失败；新增较大刊头、多行题名、字形映射交叉验证、页脚 DOI 负例、旧记录修复与人工字段保护回归。未把这个单样本结果表述为所有出版社均可识别。
- 新增 scripts/smoke-publisher-metadata.mjs，[最终真实文件原生验收](<../reports/publisher-metadata-1794898890626/acceptance.json>)通过：离线新导入、播种准确旧错误记录后通过 UI 重试、真实联网 Crossref 补全、离线重启和实际首页渲染；原文与托管副本哈希一致，个人名称、标签和笔记保留。[联网完成截图](<../reports/publisher-metadata-1794898890626/online-completed.png>)已检查。验收使用隔离临时库，进程及临时库已清理，未访问用户文献库。首轮报告因验收脚本误读 note.content 而失败，改为契约中的 note.text 后通过，首轮报告保留。

## 2026-11-17 · 文献列表期刊标签与信息栏精简

- 按用户截图要求，将已查询的期刊级别以彩色圆角标签放到文献列表期刊名下，与出版状态并列。北大中文核心、科技核心、CSCD/EI、高校目录和国际分区分别采用稳定配色；标签保留体系名称，如“长江大学 T3”“新疆大学 四区”，不混成 SCI 分区。完整原始分类可在详情“详细指标”展开，标签也保留完整可访问名称。
- 列表标题放大至 20px、作者与期刊名至 14px；窄窗口分别为 18px/13px。信息栏改为“期刊级别”、标签、来源更新时间、“查询级别/更新级别”和 LetPub；删除常驻身份核验说明、缺失年版解释、重复来源段落及成功查询提示。无数据时简短提示“暂无分区或级别信息”，更新失败时保留旧标签并简短提示。
- 新增按期刊共享的渲染端缓存订阅：同一期刊列表项合并本地缓存请求，详情查询后立即更新列表；列表挂载仅读取本地缓存，不自动发起网络查询。旧缓存读取晚于在线结果返回时不覆盖新结果；切换期刊及预印本不继承错误标签。未查询过的期刊不生成占位级别，不修改用户自定义标签或论文元数据。
- `npm run check`、`npm test`、`npm run build` 通过：[检查](<../reports/journal-tags-check.log>)、[测试](<../reports/journal-tags-tests.log>)、[构建](<../reports/journal-tags-build.log>)；646 项测试中 644 通过、2 项实际 PDF 环境样本跳过、0 失败。新增共享缓存去重、通知、陈旧读取、失败重试、期刊隔离、空结果与标签体系测试，并更新旧信息栏文案断言。
- [最终原生验收](<../reports/journal-ranking-1794898142461/acceptance.json>)通过：生产 Electron/IPC/SQLite/React 链路回放已有公开期刊响应，验证查询后列表即时更新、离线重启显示、断网更新保留旧标签、期刊切换不串标、预印本不套用、1280/800 宽字体与布局；隔离临时库和进程已清理。[列表截图](<../reports/journal-ranking-1794898142461/library-tags-1280.png>)、[精简详情](<../reports/journal-ranking-1794898142461/drilling-ranking.png>)及窄窗截图已检查。未重新查询真实接口或读写用户文献库，P1.3 日常验收状态不变。

## 2026-11-17 · 修复中文期刊分区与级别漏显

- 用户提供“钻采工艺”的 easyScholar 查询，截图中的当前期刊实际为“石油科学通报”。分别实查发现：前者 officialRank.all 返回 pku=1、cju=T3石油、天然气工业类、xju=四区；后者返回 zhongguokejihexin=中国科技核心期刊。原解析器仅接收六个 SCI/中科院/CCF 字段，将这些真实分类全部过滤，误显示为空结果。
- 补齐北大中文核心、CSSCI、CSCD、EI、中国科技核心、长江大学、新疆大学及影响因子等字段名称；其他合法 officialRank 字段按来源键显示“其他评价（字段）”，不再静默丢弃。每次最多 64 项，键/值长度和字符校验保留，缓存上限兼容 JSON 转义后的最大合法载荷。自定义数据集 customRank 仍未接入，不臆造其分类名称。
- 北大核心 pku=1 仅在展示层转为“已收录”，缓存保留原始值；新疆大学“四区”独立标注体系，不当作 JCR/SCI 分区。名称匹配、来源与未提供年版提示保留。字段名称及值均检查密钥回显；空结果且无旧缓存时不再声称“已保留原有查询结果”。未改动用户文献库、密钥设置或自动联网策略；已有记录需手动重新查询以补回旧版本未保存的字段。
- 实查依据：[easyScholar 官方说明](https://www.easyscholar.cc/document/detail)（网页通过 /api/index/getDocument 加载说明）及 [Zotero Style 字段适配](https://github.com/MuiseDestiny/zotero-style/blob/master/src/modules/easyscholar.ts)。两个无凭据的公开响应体保存在 tests/fixtures/easyscholar-chinese.json，未保存用户密钥或含密钥 URL；响应本身没有年版，不将官网目录描述强行写成单条响应年版。
- `npm run check`、`npm test`、`npm run build` 通过：[检查](<../reports/journal-ranking-check.log>)、[测试](<../reports/journal-ranking-tests.log>)、[构建](<../reports/journal-ranking-build.log>)。641 项测试中 639 通过、2 项真实 PDF 环境样本跳过、0 失败；覆盖中文响应、离线缓存、跨期刊隔离、未知字段边界、转义后缓存体积、字段名密钥回显和显示语义。构建保留已有分块等警告。
- 新增 scripts/smoke-journal-ranking.mjs：[最终原生验收](<../reports/journal-ranking-1794897156915/acceptance.json>)通过。实际 Electron + 生产解析/SQLite/IPC/React 链路回放实查响应，验证三套分类、石油科学通报科技核心、完整离线重启、期刊变更和 800 宽窗口；[钻采工艺截图](<../reports/journal-ranking-1794897156915/drilling-ranking.png>)、[窄窗截图](<../reports/journal-ranking-1794897156915/petroleum-800.png>)已检查。原生验收使用假测试密钥与隔离库，测试进程和临时库已清理；实网查询与原生响应回放分别记录，不混称为全程联网原生验收。

## 2026-11-17 · 关键词证据筛选与 OpenAlex 应用内检索

- 根据用户选择保留应用内结果列表，并先过滤无关结果、逐步增加来源。新增 OpenAlex，默认选中，保留 Crossref 下拉切换；不静默跨源查询或拼接书目字段。
- AcademicDiscoveryService 在候选来源与 IPC 之间执行关键词筛选：最多检查来源前 100 条候选，所有检索词须在题名或摘要中有字面证据，按题名命中词数排序，在本次匹配集合内每页 20 条分页。结果总数只报匹配数，来源估算与核对范围单独标明；不再将数万条宽泛结果作为主题命中。连续中文自动拆词并在界面显示，可通过空格明确专业词组；未实现语义判断、同义词扩展或跨语言翻译。
- OpenAlex 通过固定 works 端点匿名查询题名/摘要，逆索引摘要经大小/位置/重复索引校验后恢复为纯文本。请求仍有超时、体积上限、拒绝重定向、来源隔离缓存及限流处理。本轮只展示带 DOI 的记录；来源返回无摘要或无 DOI 可能降低召回，零结果不代表全库不存在。
- 来源标签、书目详情、补全对照与保存状态保留实际 OpenAlex / Crossref 身份。OpenAlex 保存、重启离线查看、引用补全的来源信息和备份恢复已接入。主库与备份 schema 5 在事务内升级，v4→v5 不重写原记录，拒绝旧程序误读新来源；恢复兼容 schema 2/3/4。设计见 [ADR 0003](<adr/0003-discovery-sources.md>)。
- [生产服务真实查询](<../reports/discovery-live-1794894347215.json>)：对“压裂砂堵风险预警”拆词为“压裂 / 砂堵 / 风险 / 预警”。Crossref 估算 58,874 条，检查前 100 条后保留 0 条；OpenAlex 题名/摘要限定查询返回并保留 1 条，DOI 为 10.1360/sspma-2026-0165，英文题名为 *Numerical simulation and mechanistic analysis of proppant bridging-induced screen-out in hydraulic fractures*，四词均在其中文摘要中出现。该结果是文字证据，不宣称完整覆盖相关研究。
- 最终 [类型检查](<../reports/discovery-check.log>)、[635 项测试](<../reports/discovery-tests.log>)、[构建](<../reports/discovery-build.log>)通过；633 项通过、2 项真实 PDF 环境开关测试跳过、0 失败。新增相关性、英文词边界、拆词覆盖、匹配分页、OpenAlex 解析/边界/版本、来源保真及 schema 5 保存恢复/旧 schema 4 恢复测试。构建仍保留既有 import.meta/CJS、混合导入和大分块警告。
- [9 组既有原生书目回归](<../reports/internal-search-2026-11-17T05-50-09-350Z-56572/acceptance.json>)通过，适配本地筛选分页，仍覆盖采用陈旧性拒绝、PDF 身份、备份恢复和离线流程。期间修正验收脚本以独立 Session 识别 WebContentsView，避免旧 getType 判断漏掉模拟远程响应；初始失败报告保留。
- 最终 [真实联网原生验收](<../reports/discovery-ui-1794894884985/acceptance.json>)通过，实际操作 OpenAlex 匹配列表/证据、保存书目、Crossref 无关结果过滤、完整退出并以禁止 fetch 的启动模式读取离线书目。800/1280 宽窗口截图已检查；筛选规则说明按需展开，保留紧凑顶部导航。使用隔离数据目录，测试进程和临时数据已清理，未读写用户文献库。

## 2026-11-17 · 中文主题检索相关性诊断

- 用户反馈关键词“压裂砂堵风险预警”返回大量无关书目。生产实现直接展示 Crossref 宽泛 query 结果，未验证题名/摘要是否包含核心主题，返回总数也只是来源的宽泛估算。
- [真实查询记录](<../reports/keyword-search-1794893504301.json>)：query 返回总数 58,874，前 100 条题名/摘要均不包含“压裂”或“砂堵”；query.bibliographic 返回 58,256，前 100 条同样没有这两个词；query.title 返回 29,235，前 100 条仅 1 条含“压裂”（《水力喷砂射孔压裂的工艺设计》），并不能支撑风险预警主题。因此仅换 Crossref 查询参数不能解决本次中文专业主题检索问题，不将这些宽泛结果当作主题相关文献，也不据此断言没有相关研究。
- 新增 scripts/diagnose-keyword-search.mjs 保留匿名实查方法与候选证据；该诊断不读取或修改用户文献库。

## 2026-11-17 · 学术浏览器紧凑工具栏

- 根据顶部控件占用过多正文空间的反馈，将标题、标签页合并为一行，删除重复介绍和“内置浏览器”标记。五个来源改为带可访问名称的原生下拉框，与检索词、搜索和首页按钮同栏；宽窗口将搜索与网址导航并排，窄窗口自动分行。首页/前往使用带名称与提示的图标按钮。
- 页面状态和下载入口合入底部紧凑状态栏，去掉网页四周的留白；错误和验证提示仍在需要时展示。主进程浏览与下载行为保持原有实现，网页区域继续由测量结果驱动原生视图。
- `npm run check`、`npm test`、`npm run build` 通过；621 项测试通过、2 项实际 PDF 环境开关测试跳过、0 失败。构建仍有既有 CJS import.meta、混合导入和大分块警告。
- [15 组隔离原生回归](<../reports/embedded-browser-2026-11-17T04-54-42-169Z-55832/acceptance.json>)通过，含来源选择、导航、PDF 下载/入库、草稿保留、弹窗隐藏及视图定位。1706/1280 窗宽下网页顶部为 93 px；1024/800 窗宽为 131 px。检查了宽窄窗口截图，正文视图与测量区域一致。验收网页是本地模拟内容，不代表新增真实站点连通性结论；测试进程和隔离临时数据已清理。

## 2026-11-17 · 内置浏览器开放普通网页导航

- 根据“网页打不开，希望直接使用内置浏览器”的反馈，取消五来源域名导航白名单。五来源保留为搜索快捷入口；普通 HTTP / HTTPS 地址、DOI 重定向、出版社页面、机构登录页面和跨站内嵌框架可在同一 WebContentsView 中浏览。保留知网旧 HTTP 链接的 HTTPS 升级。网页子资源交给 Chromium 的同源、混合内容与证书策略，不再用 HTTPS-only 资源过滤器阻断正常网页资源。
- 浏览器仍无 preload、Node、磁盘、SQL 或 QiduAPI 权限，主窗口来源与 IPC 参数校验不变。文件、脚本及外部应用协议不能作为主页面打开。PDF 下载仍需类型/大小/文件头校验后显式入库。
- “学术搜索”默认显示网页搜索；增加“打开首页”，网址栏支持普通站点，去掉重复浏览器标题以增加网页空间。Crossref “查看来源”经主进程核对结果 ID/来源时间后在内置浏览器打开；题名无匹配时转网页搜索会保留原检索词。
- 会话改为与文献库隔离的 persist:qidu-academic-browser，网站 cookies/本地存储保存在本机，不纳入文献备份。临时 PDF 下载继续在退出时清理；不保证网站会话 cookie 或已过期登录在重启后继续有效。
- 验证：`npm run check`、`npm test`、`npm run build` 通过；623 项测试中 621 项通过、2 项实际 PDF 环境开关测试跳过、0 失败。构建保留既有 import.meta/CJS、混合导入与大分块警告。
- [15 组原生浏览器验收](<../reports/embedded-browser-2026-11-17T03-52-00-677Z-61536/acceptance.json>)通过，涵盖 DOI→出版社跳转、机构框架、跨域弹出链接、出版社 PDF 下载/显式导入/哈希、权限隔离、草稿保留与关闭重开；网站内容由隔离协议模拟。[9 组书目工作流验收](<../reports/internal-search-2026-11-17T03-53-55-136Z-64976/acceptance.json>)通过，新增默认浏览器、检索词交接与来源在应用内打开，陈旧来源仍拒绝。
- [真实网络与完整重启记录](<../reports/general-browser-1794887685121/report.json>)：测试 cookie 跨应用重启保留；真实 DOI 10.48550/arXiv.1706.03762 跳转至 arXiv《Attention Is All You Need》并显示摘要，Nature《Deep learning》论文页显示题名、作者和摘要。当前会话解析为 DIRECT，Google Scholar 仍返回 DNS -105；知网显示安全验证，不代表验证后的搜索结果可用。未改用户系统代理或自动处理验证码。所有测试均使用隔离库，测试进程与临时数据已清理。


## 2026-11-12 · P0 完成，P1.1 首个开发切片通过自动验收

### 目录与架构

- 原版 split 原型保存在 prototypes/web/；单文件快照在 archives/prototype-v1/；原 README、设计说明、交接记录原样存入 docs/history/。
- 正式源码分层：src/main（SQLite、托管文件、IPC）、src/preload（窄桥接）、src/shared（数据契约）、src/renderer（文献工作台与 PDF 阅读器）。
- 建立 PRODUCT、ROADMAP、ARCHITECTURE、ADR 与 AGENTS 开发约定；不在原型中继续堆正式功能。
- Electron 45.3.1、React 19.3.1、TypeScript 5.9.3、Vite 7.3.5、PDF.js 6.5.438；主进程内置 SQLite。锁定安装由 package-lock.json 记录。

### 已落地的切片

1. 真实 PDF 多文件导入，签名校验、SHA-256 去重、原文托管与校验；重启无需重新选择文件。
2. 题名、作者、年份、期刊/会议、DOI、专题、标签、收藏、未读/在读/已读；检索元数据、标签、论文笔记和批注（不是 PDF 全文索引）。
3. 单文档逐页 canvas + PDF.js 文本层；内嵌目录、页码跳转、宽度/整页适配、缩放、阅读位置持久化。
4. 选区高亮与评论，按文献哈希、页码和归一化矩形保存；跳转与删除。选区不是基于首次文本匹配还原。
5. 论文笔记增改删；切换侧栏 tab 保留草稿，切换文献/退出前提醒，保存期间冻结受影响输入；信息只提交修改字段，不覆盖阅读器更新的状态。
6. BibTeX / RIS / Markdown 导出（Markdown 含笔记/批注）；拒绝受管理库目录、链接路径和已有文件，选择新文件名。
7. 完整目录备份与替换恢复：schema/格式/字段/关系/ID/哈希预检，恢复前自动备份、事务失败回滚；软删除不销毁原文，备份含软删除记录。
8. sandbox + contextIsolation、无 Node 渲染权限、来源验证与逐参数 IPC 校验；PDF worker、cmap、字体与 wasm 本地分发。

### 集成期间修复

- 元数据标签输入逗号被提前拆解、侧栏切换丢草稿、保存中继续编辑被旧响应清空、阅读状态被陈旧元数据覆盖。
- restore ID 与 IPC ID 校验不一致；统一 /^[a-zA-Z0-9-]{1,100}$/，预检失败不写当前库。
- 引用导出可覆盖托管原文/SQLite：改为受保护路径检查与排他创建。
- 阅读器返回按钮伪元素影响可访问名称；显式 aria-label。
- 整页适配因加载状态占位和滚动条宽度变化持续重绘：固定滚动条占位，状态覆盖层不参与布局。
- Electron 测试中 CDP 无法处理原生 JS 对话框：确认分支使用测试内 scoped stub；系统文件对话框由 Electron 主进程测试桩替代，不修改生产行为。

### 验证记录

- npm run check：通过，strict TypeScript。
- npm test：42/42 通过；34 个库核心测试、5 个坐标/导航测试、3 个导出保护测试。覆盖迁移事务、新版本拒绝、损坏备份、非法关联/ID、路径链接、软删除原文、重启、失败回滚和长文本序列化。
- npm run build：通过，main/preload/renderer 与离线 PDF 资源可构建。Vite 大于 500 kB 分块提示仍存在，后续按需加载优化；不是构建失败。
- npm run test:desktop：实际 Electron 45 桌面测试通过，14 个工作流检查、无 pageerror。测试使用临时隔离 userData 和生成的 3 页 PDF，不写用户文献库。
- 桌面测试覆盖导入/去重、专题/标签/收藏、笔记/tab 草稿、延迟保存冻结、目录/翻页/文本选区、评论草稿取消换页、标注持久化、150% 与整页高亮文字矩形误差 <2px、整页无重绘震荡、差量元数据、重启、外部批注跳页、导出、备份/软删除/恢复，以及 1024×768 与 800×600 无横向溢出。
- 可复查输出：reports/desktop-smoke.json、reports/workbench-empty.png、reports/workbench-library.png、reports/workbench-reader.png；重新运行会生成新记录。
- 工作区没有 Git 仓库，本次对照逐项编辑与最终文件进行集成审查，未创建 commit。

### 当前边界与下步

- **P1 整阶段仍进行中**。本次证明开发切片能运行，不等于真实研究专题的长期日常使用验收，也不是安装发布版。
- P1.2：专题笔记、PDF 内搜索/全文索引、原型显式迁移、回收站界面、拖放/导入流程增强。
- P1.3：同一研究专题的真实论文持续使用；复杂/长/扫描文档、离线、保存失败、跨空库迁移、大库响应的人工与自动验收。
- 当前不处理加密 PDF 密码或页面固有旋转；扫描文档可看图但无 OCR 文本选区。逐页阅读，尚无滚动虚拟页/多标签。
- 原型浏览器 localStorage 没有读取、覆盖或自动迁移；路径改变可能使旧来源数据不可见，重要笔记请在原型原地址先导出。
- 后续再做专业引文格式、元数据提供器、发行打包；AI、云同步、Agent 均未开始。

## 2026-11-13 · P1.2 核心五项补齐，通过自动验收

### 已实现与使用入口

1. **专题笔记**：选择左侧研究专题即可新建、修改、删除笔记；空专题也能记录研究问题。保存期间冻结编辑，取消切换保留草稿。Markdown 导出包含专题名称、笔记题名和正文，包括迁入的旧版资料。
2. **PDF 内搜索**：阅读器内输入词句，上一处/下一处跳转并临时高亮；支持中文与英文、跨文本片段匹配，不写入永久批注。Ctrl+F 聚焦搜索；缩放、整页适配后仍按文字矩形定位。
3. **文献库全文检索**：点击“建立全文索引”显式提取当前活动文献的文字，按页保存；“全文检索”返回文献、页码与片段，“阅读匹配页”直达原页。可以在文档边界取消；已完成文档保留，当前文档结束后不继续下一篇。重启索引仍在，恢复备份后需重新建立。
4. **恢复型回收站**：软删除文献后，从“回收站”恢复；原 PDF、论文笔记、坐标批注与阅读进度保留。当前不提供永久删除原文。
5. **显式原型迁移**：原浏览器原地址运行只读导出脚本，再从桌面“导入旧版 JSON”确认导入。旧资料成为专题笔记，不伪造 PDF、章节到页码或文本到坐标的映射。来源哈希去重，原浏览器存储和 JSON 源文件不修改；详见 [迁移指南](<LEGACY_MIGRATION.md>)。

### 数据与安全

- SQLite schema 2 → 3 事务迁移；新增专题笔记、逐页文本索引与旧版来源去重。已有论文和原文不改变。
- 备份仍为 formatVersion 1，schema 3 包含专题笔记和旧版来源记录；兼容恢复 schema 2。全文索引是派生数据，不进备份；恢复后清除并允许重建。
- IPC 对新接口逐参数校验，索引绑定活动文献与 SHA-256，限制连续页码、单页和整篇字符总量。检索按字面匹配而非注入 SQL/正则；最多返回 200 个命中页。
- 索引提取、搜索及跳页使用会话清理和过期请求保护；更改查询后旧响应不能覆盖新状态。
- 阅读器评论草稿与保存中的批注注册会话级 beforeunload 保护，直接关闭窗口会被阻止；先保存或取消评论后可关闭。不把已结算的位置队列误当作持续未保存状态。
- 未新增依赖、未读取用户真实资料库；历史原型和档案不修改。

### 最终集成修复与验收

- 审查修复：专题/旧版资料漏出 Markdown 导出；阅读器评论在窗口关闭时缺少保护。补上专题独立库导出、转义断言，以及草稿/保存中/清理后的 unload 事件回归。
- **npm run check：通过**，strict TypeScript。
- **npm test：109/109 通过**，覆盖核心库/备份兼容与回滚、专题、索引、旧版真实结构及异常拒绝、原型只读导出、坐标和文本匹配、文件导出保护。
- **npm run build：通过**，主进程、预加载、渲染器和离线 PDF 资源完整。现存提示：renderer 压缩后约 956.75 kB，PDF worker 1,271.92 kB；pdf-text 同时静态/动态导入未分块。后续性能工作处理，不隐藏警告。
- **npm run test:desktop：23 项工作流检查通过，errors = []**。真实 Electron 45，临时隔离 userData、生成的 3 页 PDF，未使用真实用户文献。
- 新增桌面覆盖：专题保存冻结/空专题 CRUD/取消草稿切换；全文索引重启持久化、匹配页跳转、取消后重建、过期响应拒绝；PDF 内搜索无命中和跨页取消；搜索/永久高亮在 150% 与整页模式的文字矩形误差 <2px；回收站恢复原有笔记/批注；旧版 JSON 显式导入及去重；专题 Markdown 导出；关闭事件草稿/保存中阻止和清理后释放。
- P1.1 的导入去重、沙箱桥、元数据差量写、批注/位置持久化、备份恢复与 1024×768 / 800×600 无横向溢出回归继续通过。
- 最新结果：[桌面验收 JSON](<../reports/desktop-smoke.json>)；[文献工作台截图](<../reports/workbench-library.png>)；[阅读器截图](<../reports/workbench-reader.png>)。截图为测试文献，不代表真实论文人工验收。
- 根代理已复查最终集成修改；只读审查确认两处修复，无剩余严重可行动缺陷。本目录仍无 Git 仓库，不创建提交或执行清理。

### 当前状态与下一步

**本次请求的核心五项完成，不等于 P1.2 全部或 P1 整阶段结束。** [阶段表](<ROADMAP.md>)仍把拖放导入、元数据提示、导入批处理取消列为待完成；随后开展 P1.3 同一研究专题真实论文的持续日常验收。

扫描 PDF 可阅读图像，但索引与搜索只覆盖可提取文本，不提供 OCR。页固有旋转、密码输入、连续虚拟页、多标签、CSL 引文格式与安装发布仍待开发；AI/云同步/Agent 尚未启动。

## 2026-11-13 · 论文优先的独立阅读工作区与前后端职责分离

### 本次调整

- 文献库与阅读场景成为顶层兄弟区域。打开论文后隐藏管理导航、文献列表和元数据侧栏；正文默认适合宽度，目录、搜索、批注与论文笔记按需展开，不再把 PDF 放在详情小栏。
- [前端入口](<../src/renderer/App.tsx>) 仅组装并注入 QiduAPI；管理交互拆为 [LibraryWorkspace](<../src/renderer/features/library/LibraryWorkspace.tsx>)、[LibraryEditors](<../src/renderer/features/library/LibraryEditors.tsx>) 与 [LibraryControls](<../src/renderer/features/library/LibraryControls.tsx>)。[桌面适配器](<../src/renderer/services/desktop-api.ts>) 显式转发契约方法，界面不直接访问全局桥、Node、文件或 SQL。
- 阅读器右侧提供论文笔记新增、编辑和删除。保存后继续显示已保存笔记，保持 clean 状态而不重复插入；新建/取消编辑切换草稿。工具面板和翻页保留草稿，返回与关闭窗口保护评论、笔记及保存中操作。
- 窄窗口侧栏采用覆盖层，开合不改变 PDF 文字/标注几何；大窗口可并列。目录、搜索和右侧面板默认收起，使用时才展开。
- 只读审查未发现阻塞性问题；修复其发现的管理页“清空已有笔记正文”绕过放弃确认，改为与原文比较 dirty，并补桌面回归。

### 最终验证

- **npm run check：通过；npm test：161/161 通过；npm run build：通过。** 新增 45 个端口适配器测试及阅读笔记/草稿/退出守卫测试。现存 Vite 分块提示保留：renderer 约 964.56 kB，PDF worker 1,271.92 kB；不是构建失败。
- **npm run test:desktop：28 项实际 Electron 工作流检查通过，errors = []。** 临时隔离 userData、自动生成 3 页 PDF，不读写用户真实文献库。
- 阅读布局断言：默认阅读视口超过窗口宽度 94%，PDF 超过 85%；管理场景隐藏，目录/右侧工具默认关闭。文内搜索、坐标批注在 150% 与整页适配下文字矩形误差 <2px，整页无渲染震荡。
- 数据/草稿覆盖：阅读笔记延迟保存时冻结输入与返回；单次模拟保存失败不插入记录、保留可编辑草稿；切批注/笔记和隐藏右面板保留草稿；取消返回不退出；保存/取消后释放退出保护。管理页空正文编辑也需放弃确认。
- 重启、批注外部跳页、差量元数据、导入去重、全文检索/取消索引、旧版显式迁移、导出、备份恢复、回收站继续通过。1024×768 / 800×600 管理与阅读场景无页面横向溢出，阅读器覆盖侧栏开合保持 PDF 几何。
- 根代理复查最终集成源码及真实桌面截图；[验收 JSON](<../reports/desktop-smoke.json>)、[正文优先截图](<../reports/reader-focused.png>)、[800 宽阅读器截图](<../reports/reader-800.png>) 可复查。截图均为生成测试文献，真实研究论文持续使用验收仍待完成。

### 边界与启动

本次完成的是独立阅读场景和前后端代码/职责分离：renderer → QiduAPI 桌面适配器 → preload 窄 IPC → main 本地后台。仍是一个离线桌面安装，未新增 HTTP 服务、监听端口或 Web 独立部署；[ADR 0002](<adr/0002-frontend-reader-separation.md>) 记录理由与演进边界。主进程、SQLite schema 与已有原文存储未变；原型/档案不修改，无新增依赖。

运行 `npm start` 打开已构建桌面应用；源码改动后的 `npm run dev` 为先构建再启动，不是热更新。连续虚拟页、多标签、OCR、固有旋转、密码输入、安装发布及 P1.3 真实论文日常验收仍未完成，本次不宣称 P1 整阶段结束。

## 2026-11-13 · 文献库界面精简与按需工具

### 本次调整

- 顶栏取消重复的模块标题，只保留文献搜索、全文检索和详情入口；去除常驻功能说明与空状态长解释。导航负责上下文，正文区域留给文献与专题笔记。
- 全文检索默认收起，点击顶部按钮后展开。索引启动会清空旧结果并使查询失效，处理中禁用搜索/清除；取消索引仍在当前文献提交后停止，迟到的检索响应不能覆盖新查询。
- 文献详情默认关闭，点选文献或顶部入口后显示。关闭释放列表宽度；未保存信息、论文笔记、专题笔记需确认，保存中不能关闭。窄窗口用覆盖层，背景 inert，Tab/Shift+Tab 限于详情，Escape 请求关闭并返回入口焦点。
- 左下只保留“设置”，备份、恢复和旧版 JSON 导入集中在设置对话框。原生模态框支持焦点返回、Escape；操作进行中禁用退出并防止程序化关闭。错误/成功反馈在对话框内可见，恢复前确认和本地数据安全规则不变。
- 审查发现并修复刷新改选导致隐藏笔记草稿丢失：保存状态、收藏或专题使文献退出筛选时，仍保留现存文献及挂载编辑器；只在原项不存在或无选择时按筛选候选补位。新建空专题仍无错误选中文献。

### 最终验证

- **npm run check：通过；npm test：161/161 通过；npm run build：通过。** renderer 约 966.52 kB、PDF worker 1,271.92 kB；现存混合导入/大分块提示保留，无新增依赖。
- **npm run test:desktop：31 项实际 Electron 工作流检查通过，errors = []。** 隔离临时 userData 与自动生成 PDF，不触碰用户真实文献库。
- 新回归覆盖默认收起/无重复标题/设置集中入口，模态焦点与忙时关闭保护，宽窗关闭后回焦与列表宽度恢复，1024×768 和 800×600 的覆盖详情、Tab 循环、Escape 回焦和无横向溢出。
- 草稿回归：收藏筛选内输入未保存笔记，切信息取消收藏并保存，列表为空但隐藏笔记仍保留；取消关闭不丢草稿，清空新草稿后释放退出保护。关闭信息草稿确认取消/接受均验收，接受不写入数据库。
- 原有导入去重、专题笔记、逐页阅读/文内搜索、坐标批注、阅读笔记保存失败/延迟、重启、导出、备份恢复、回收站、显式迁移、索引取消和迟到搜索响应继续通过。
- 根代理复查集成源码与桌面截图；[验收 JSON](<../reports/desktop-smoke.json>)、[精简文献库](<../reports/library-compact.png>)、[设置](<../reports/library-settings.png>)、[800 宽详情](<../reports/library-details-800.png>) 可复查。截图均为测试文献。

本次仅精简界面与保持交互安全；本地后台、IPC 契约、SQLite schema 与托管原文未变，原型/档案不修改。P1.2 导入增强、P1.3 真实论文持续使用及专业阅读能力仍按路线图验收，不宣称整阶段完成。

## 2026-11-13 · 日常文献整理与自动书目信息

### 本次交付

- 导入默认离线，从 PDF Info/XMP 与首页文字布局读取可靠题名、作者、DOI、出版年份和页数；未识别字段保留原值，题名回退文件名。只处理本次新导入记录，重复文件不改原专题。当前专题导入直接归类。
- “在线补全”默认关闭。显式勾选后导入可向 Crossref 查询；详情也可按需获取最多 5 个候选。只发送 DOI 或题名，不发送 PDF、笔记或本地路径；候选采用只改编辑草稿，需要保存才写库。导入自动补全仅接受唯一精确 DOI/规范化题名匹配，可靠本地题名冲突须人工选用。网络/解析失败保留已导入文献并反馈警告。
- 去掉冗余详情工具按钮：单击行打开详情，×关闭；双击或“阅读”进入已有阅读器。窄窗延迟单击打开覆盖详情，让双击能直接进入阅读；键盘 Enter/Space 即时打开。详情模态焦点、Escape、未保存草稿与忙时退出保护保留。
- 行复选框、Ctrl/Shift、Ctrl+A 多选；右键/Shift+F10 菜单支持收藏、阅读状态、归类、选中导出、移入回收站。可见选择与详情焦点分离，筛选移除不可见选择，文本输入框不接管列表快捷键。取消确认或操作失败不提前清除草稿。
- 库内拖动文献到专题、批量工具栏、右键或详情均可归类；专题右键支持重命名与删除。专题删除事务解除包含回收站在内的归属并删除专题笔记，保留文献。新建专题可取消、Escape、点外部关闭；导出/右键菜单点外部或 Escape 关闭并返回焦点。
- 回收站补齐恢复、永久删除选中与清空。永久删除仅移除文献记录及关联笔记、坐标批注和索引；原始及托管 PDF 均保留。批量 API 先校验全部目标，再以事务执行；无效目标不产生部分写入。
- shared/preload/renderer 适配器同步窄 API，main IPC 校验来源、ID 列表、动作、专题名称、补全参数与导入选项；渲染器不增加 Node/磁盘/SQL 权限。选中导出继续禁止托管目录、符号链接和已有目标文件，不覆盖原文。

### 审查与验收

- 独立只读审查覆盖主进程、书目识别、批量事务、导出安全、详情/菜单/多选/专题及脏草稿流程。
- 修复 DOI 误识别：正文折行中的独立 DOI/link/label 不再视作当前论文身份。首页 DOI 仅接受第一正文标题之前、上部 45% 区域的完整身份行；正文及页脚宁可漏识别。真实 PDF 回归覆盖 4 种中英文/编号正文标题 × 3 种 DOI 排版、无标题低位引用、正例与多 DOI 歧义。可靠本地题名冲突阻止自动远端覆盖，手动候选保留。
- **npm run check：通过；npm test：217/217 通过；npm run build：通过；npm run test:library：17 项通过；npm run test:desktop：32 项通过，两套桌面 errors = []。** renderer 983.19 kB、PDF worker 1,271.92 kB；现存混合导入/大分块提示保留。main CJS 构建对未执行的 import.meta 分支有提示，实际走 __filename 分支，最终 Electron 离线导入验证通过。桌面用临时 userData 与生成的 PDF，不接触用户真实库；仅在线验收替换 main fetch 传输，实际 IPC、查询解析、候选采用、SQLite 写入与文件操作均为产品实现。
- 回归记录：[日常库验收 JSON](<../reports/library-smoke.json>)、[日常库截图](<../reports/library-workflow.png>)、[右键菜单](<../reports/library-context-menu.png>)；既有阅读/备份/迁移验收见 [桌面 JSON](<../reports/desktop-smoke.json>)。

### 保留边界

- 不修改原型/档案，不引入 AI、OCR、云同步或新依赖；本轮不扩展阅读器能力。P1.2 外部 PDF 拖入、导入批处理取消及 P1.3 真实论文持续使用仍待完成，不宣称整个 P1 完成。
- 本地解析输入上限 200 MB、异步等待软超时 15 秒；PDF.js Node fake-worker 仍在主进程执行 CPU 解析，定时器不等于 CPU/内存隔离，也不能强行抢占坏文件。导入按文献顺序识别，大批量会等待；后续需要按真实样本评估 worker 隔离、批次取消和性能。
- Crossref 固定 HTTPS GET、8 秒超时、1 MB 响应上限、拒绝重定向，DOI 查询验证返回身份。Node PDF.js 保持外置依赖，发布时需完整保留 worker、cmaps、standard_fonts 等资源；当前仍为开发运行版。

### 真实论文补全诊断（2026-11-13）

- 用户提供的 ICML 2020 线性注意力论文可正常读取：PDF Info Title 与首页文字均为 “Transformers are RNNs: Fast Autoregressive Transformers with Linear Attention”。现有提取器识别四位作者、2020 年及 10 页，无警告；并非该文件无法提取正式题名。
- 在临时 userData 启动当前已构建 Electron，通过真实 IPC 离线导入，列表及详情正确显示正式题名。仅在隔离库模拟文件名占位旧记录后再次导入，结果为 imported=0、duplicates=1、recognized=0，旧题名不变：现有导入只识别新记录，重复导入不是重识别操作。没有访问或修改用户真实数据库，源 PDF SHA-256 前后一致。见 [诊断结果](<../reports/real-paper-diagnosis.json>)、[桌面截图](<../reports/real-paper-import.png>)、[隔离复现脚本](<../reports/diagnose-real-desktop.mjs>)。
- 将正确完整题名提交到现有 Crossref 查询后，本次返回的前 5 个候选仍无本文，不能据此断言数据库永久不收录。PMLR [正式论文页面](https://proceedings.mlr.press/v119/katharopoulos20a.html) 可核对作者、ICML 2020、PMLR 119:5156–5165。人工候选展示目前没有过滤不相关结果；查询来源覆盖与题名来源是两个独立问题。
- 本次仅诊断，未修改产品逻辑；隔离桌面复现退出码 0。后续修复方向：提供旧记录本地重新识别与采用入口、区分文件名占位、过滤不可信候选，并设计明确的第二检索来源或正式出版页导入。截图中的真实旧记录状态未直接检查，不能把隔离复现等同于已确认其历史。

### 书目来源与可靠引用调研（2026-11-13）

- 按用户要求调研不依赖文件名的识别与引用入库。OpenAlex 题名专用检索实测唯一命中样本，但返回预印本 DOI/type 与 volume=1；PMLR 正式记录为会议论文、卷119、页5156–5165，必须核验版本，不能直接混合。Crossref top5 未命中；Semantic Scholar 429、DBLP 202挑战是来源暂不可用而非无记录。
- 建议 OpenAlex 题名主候选 + DOI注册机构定向查 + 正式出版记录核验，已有文献本地重识别与差异确认、结构化作者和完整出版字段、按类型导出。当前统一 @article/JOUR 与单字符串作者不足以保证会议引用正确。未更换实际来源、未修改产品代码或用户库、未创建账号/申请密钥。
- 官方限制、隐私、费用、单样本局限、设计优先级及实测证据见 [书目识别与引用入库调研](<BIBLIOGRAPHIC-IDENTIFICATION-RESEARCH.md>)。

### 书目识别与引用优化（2026-11-13，交互已由下节自动流程替代）

- 本轮按用户授权实现：既有托管 PDF 的只读重识别入口，采用候选仅更新草稿，保存才入 SQLite；保留标签、专题和阅读状态，不通过删库/重导修复旧记录。题名增加可选来源；文件名与无来源旧题名先本地提取，不能直接用于网络检索。有意义的手工题名或明确确认可用于查询，装饰性空白/大小写/标点编辑不能升级文件名来源。
- DOI 查询仍通过 Crossref，题名候选改为 OpenAlex search.title（最多5条）；题名规范化后严格一致才展示，不把相关排序分数当作身份证明。OpenAlex 的 conference-paper 与兼容 proceedings-article 映射为会议论文。仅对允许的 PMLR 正式出版页面再取一次 HTML，核对题名、有序作者、年份和卷；最大一次出版请求、固定 HTTPS、拒绝重定向/凭证、每端点8秒与1MB上限。请求只发 DOI/题名，不上传 PDF、首页文字或本地路径。
- 本地保存结构化有序作者、文献类型、出版版本、卷/期/页码/出版社/链接与来源。正式出版版本和预印本作为一组采用，PMLR 样本记录为会议论文/正式版/119/5156–5165，不附加 arXiv DOI；自动采用还拒绝题名/DOI/年份/作者/版本冲突或警告。候选展示当前→采用后差异，并明确清空不属于该版本的 DOI。
- BibTeX/RIS 根据实际类型导出：会议 inproceedings/CPAPER，期刊 article/JOUR，预印本 misc/UNPB，未知 misc/GEN；兼容原有分号作者，不按逗号猜拆姓名。扩展字段保持可选，既有 schema3 及 schema2/3 备份兼容，旧库打开不批量改写。手工编辑作者/出版信息清除对应提供方溯源，不将手改信息冒充原始来源。
- 新增 [书目桌面验收脚本](<../scripts/smoke-metadata.mjs>)，使用用户提供论文的只读原字节和独立临时 userData；默认仅替换外部网络响应（保留真实 PDF.js、UI、preload、IPC、SQLite 与 PMLR HTML 解析），--live 使用原生联网。原始 PDF 与实际用户库不改动。
- 最终验收：npm run check、268项单元测试、npm run build 全部通过；6项新增书目桌面检查（含在独立临时 SQLite 中移除 titleSource 的旧记录格式性编辑保存）、17项日常库与32项既有桌面检查通过，无渲染器错误。原生联网另通过4项真实样本检查，实际请求仅 OpenAlex 题名查询与 PMLR 正式出版页，保存/重载/引用导出正确，源 PDF SHA-256 前后一致。见 [隔离书目验收](<../reports/metadata-acceptance.json>)、[真实联网验收](<../reports/metadata-live.json>)、[候选截图](<../reports/metadata-candidate.png>)；原有构建 import.meta/大块体积警告仍存在。两项审查 P2（格式性编辑升级文件名来源、OpenAlex conference-paper 类型遗漏）及修复引出的无来源旧记录 undefined 保存失败均已修复并覆盖回归。
- 当前是有界的 OpenAlex/Crossref/PMLR 实现，不是所有论文保证命中的识别服务；扫描件/OCR、DataCite/DBLP/Semantic Scholar、通用出版页面解析与 CSL 样式排版未接入。OpenAlex 无密钥共享 IP 限额可能返回429，不能把限流当作未收录；只缓存原生成功结果32条/5分钟，不缓存失败或未匹配。PDF.js 主进程软超时/CPU隔离局限沿用上节，不新增网络账号/密钥/依赖。

### 自动获取论文信息与个人名称分离（2026-11-16）

- 后续界面精简：按用户要求删除导入按钮下的“自动获取论文信息 · 仅检索 DOI 或正式题名”提示及闲置样式，后台识别与查询范围保持不变。

- 按用户反馈移除常规导入联网勾选、确认题名、候选采用和保存步骤：导入入库即返回，单任务后台队列先读 PDF、保存本地结果，再查出版记录；慢网、429和无唯一匹配均显示状态，不锁住阅读与整理。新记录保持文件名作为个人名称，正式题名单独保存在 bibliographicTitle；BibTeX/RIS 使用正式题名，不把显式未知题名退回为个人名称；Markdown 保留个人名称作为笔记标题，并另列正式题名。
- 详情默认展示只读论文信息、来源和自动识别状态。名称失焦或回车自动保存；管理文献、修正论文信息保持折叠，仅作为例外操作。无识别状态的旧记录选中时自动补充；已有可信正式题名保留，旧记录首次重命名或手动引用修正按原来源分离正式题名，不批量重写旧库。手改正式信息（包含显式留空）始终优先。
- 队列按文献去重，原文不修改；读取/联网后核对书目指纹、删除状态与恢复代次，防止晚到结果覆盖手改或写入已替换数据库。队列状态持久化且不改变文献排序时间；恢复/启动继续等待中任务，并保留显式 offline 策略。原生退出只在 will-quit 停队列/关库，以兼容用户取消未保存确认后继续工作。
- 快照更新按请求顺序门控，保存/库操作作废在途旧请求，轮询避开保存；编辑器保留脏字段与待确认保存值，不用后台刷新重置输入。书目来源、精确匹配与版本限制沿用上一轮，后台只发送 DOI/正式题名，不上传名称、PDF、笔记或本地路径。
- 新增 [自动流程桌面验收](<../scripts/smoke-automatic-metadata.mjs>)：真实样本 PDF、真实 Electron/preload/IPC/SQLite，仅文件对话框和可控外部网络替换；所有数据位于临时 userData。覆盖慢网可读、名称保存、429重试、取消退出、正式出版版本、刷新与引用导出、旧记录自动补充和原文哈希。--live 在故意首轮429之后使用原生来源验证成功重试。
- 最终类型检查、354 项单元测试与生产构建通过；既有桌面 32 项、文献库 17 项回归通过。自动流程 10 项及真实联网 10 项通过（真实联网保留故意首轮429，重试使用实际 OpenAlex/PMLR）；旧记录/空白 PDF 隐私专项 3 项通过，所有专项 errors 为空，原文哈希未变且未访问实际用户数据库。证据：[自动验收](<../reports/automatic-acceptance.json>)、[真实联网](<../reports/automatic-live.json>)、[隐私验收](<../reports/metadata-privacy.json>)、[桌面回归](<../reports/desktop-smoke.json>)、[文献库回归](<../reports/library-smoke.json>)、[单元测试](<../reports/automatic-unit-tests.log>)；构建仍有既有 import.meta CJS、混合导入与大 chunk 警告。本节不表示安装发布或整个 P1 阶段完成。

### 预印本信息保留修正

- 修正“未确认正式发表版本就拒绝整条候选”的自动门控：唯一且身份一致的预印本可自动保存正式题名、作者、年份和预印本 DOI，详情明确显示预印本及正式版未核实状态，个人名称不变，不增加确认/采用步骤。阻断身份冲突的 `warnings` 与非阻断版本/出版源可用性提示 `notices` 分开；未知版本、重复身份候选、作者/年份冲突仍不自动写入。
- 预印本不采用聚合来源的期刊/会议、卷、期、页码和出版者；同版本候选缺字段时保留已有可信信息，失败、无匹配或冲突也不清空已存信息。已发表记录不能降级为预印本；预印本升级为 PMLR 正式版必须核对同题名、完整有序作者和年份，出版字段整组替换并清除旧 arXiv DOI。手动修正和在途编辑仍受原有保护。没有正式题名但已有作者/年份的 PDF 记录也不再被空白重提取清空；仅在无身份冲突时补上后来识别到的题名。历史“已发表 + arXiv DOI”矛盾记录停止自动覆盖，留给人工核对；只有显示作者而无结构化作者的记录也必须核对作者，防止同题名误填。
- 带可靠正式题名的 arXiv DOI 改走 OpenAlex 题名检索，避免重试总落到不登记 arXiv DOI 的 Crossref；其他 DOI 仍走 Crossref。出版源不可用可保留预印本提示，返回身份/内容冲突仍阻断；含 notices 的结果不进入成功缓存，以便下一次重试正式版核验。
- 类型检查、378 项单元测试和生产构建通过；新增 `npm run test:preprint-metadata` 隔离桌面验收，可控 11 项与真实联网正例 11 项均通过（errors 为空），五类重试及五次重启保留书目与用户数据，SQLite/BibTeX/RIS/PDF 哈希核对通过；既有自动流程 10 项、隐私 3 项、桌面 32 项及文献库 17 项回归全部通过。当前样本目录未发现用户截图对应的原始 PDF，可控专项使用明确标记的 Attention 题名生成 fixture。真实题名检索返回 2017 年预印本及 2025 年同名章节，只有题名时严格拒绝是预期保护，不以热度或结果顺序强选；该负例单独留证。`--live` 正例使用另一个正文明确带 arXiv DOI 的生成 fixture，由实际 PDF 提取后按 DOI 确认身份；首轮真实 OpenAlex 查询与后续网络缺失/429/冲突注入分开，不访问实际用户库、不改写源 PDF。证据：[专项验收](<../reports/preprint-acceptance.json>)、[真实 DOI 正例](<../reports/preprint-live-acceptance.json>)、[真实同名负例](<../reports/preprint-live-title-only-ambiguity.json>)、[独立 PDF 提取](<../reports/preprint-extract-check.json>)、[验收说明](<../reports/preprint-summary.md>)、[378 项单测](<../reports/preprint-unit-tests.log>)。构建仍有既有 import.meta CJS、混合导入和大 chunk 警告；不表示原始用户 PDF、全部出版源或 P1 整阶段验收完成。

### 实际 Attention PDF 的 arXiv 身份与旧记录重试修复

- 后续使用用户提供的 [1706.03762v7.pdf](<E:/1/Downloads/1706.03762v7.pdf>) 只读复现：15 页，Info 题名/作者为空，无 XMP；正式题名能从首页排版读取，arXiv 身份却位于左侧竖排水印，旧提取器漏读，导致仅用题名检索时遇到同名 2025 年章节而拒绝填写。水印为 `arXiv:1706.03762v7 [cs.CL] 2 Aug 2023`，其日期是修订日期，不能充当发表年份。源文件 SHA256 为 `bdfaa68d8984f0dc02beaca527b76f207d99b666d31d1da728ee0728182df697`。
- 提取仅接受首页正文前明确的 arXiv 字段或满足位置/方向/完整格式条件的边缘水印，将编号规范化为 DOI `10.48550/arxiv.1706.03762`；不从文件名、个人名称、正文或参考文献猜身份。旋转水印不参与标题/作者排版推断；多个不同编号或与已有 DOI 冲突时显式阻断该轮自动写入和题名回退查询，保留旧信息。
- 重试会补读旧 PDF 来源、未知版本记录缺失的身份信息，在联网前保存；仅同题名且作者/年份/已有 DOI 等无冲突时补缺，不覆盖个人名称、手动修正、可信旧字段或已知版本，不向旧出版字段拼入 arXiv DOI。无需删除或重新导入，离线仍能保存新识别的编号。
- 验收使用实际原文件与独立临时数据库；新增 `npm run test:arxiv-metadata`。类型检查、396 项单元测试和生产构建均通过，独立审查无未解决 P1/P2；实际原文件可控桌面 12 项、`--live` 专项 12 项均通过，errors 为空。首轮真实 OpenAlex HTTP200 仍返回 2017 预印本和 2025 同名章节，按 PDF 提取的 DOI 选择正确身份，自动保存并在列表/详情显示 8 位作者、2017、预印本和 DOI。后续旧记录、离线/限流/稀疏/作者冲突重试使用可控网络，同一记录无需重导入即可恢复编号并补全，阅读第2页、笔记、标注、标签、专题与全文索引均保留；BibTeX/RIS、SQLite 与源文件/托管副本哈希核对通过，未访问实际用户数据库。首轮旧记录截图早于 UI 重绘，已补 DOM 完成断言并重新跑完两种专项，最终截图确认用户可见字段已更新。
- 既有自动流程 10 项、隐私 3 项、桌面 32 项及文献库 17 项回归均通过。证据：[实际文件专项](<../reports/arxiv-acceptance.json>)、[真实联网专项](<../reports/arxiv-live-acceptance.json>)、[联网界面](<../reports/arxiv-live-automatically-saved.png>)、[旧记录重试界面](<../reports/arxiv-live-legacy-retry-completed.png>)、[验收说明](<../reports/arxiv-summary.md>)、[396 项单测](<../reports/attention-original-unit-tests.log>)。正式发表版本仍未核实，不混入会议卷页；构建仍有既有 import.meta CJS、混合导入与大 chunk 警告。本节完成该原文件识别修复，不代表安装发布或 P1 全阶段完成。

### 扩展 P1：外部拖入、导入取消、学术搜索与期刊信息

- 外部 PDF 可拖到文献列表或指定专题；preload 仅使用 Electron webUtils 从真实 File 提取原生路径，拒绝字符串、伪 File 和无磁盘来源的内存 File。主进程验证 1–10000 个绝对路径、PDF 扩展名和普通文件；不提供任意路径读取 API。库内专题归类仍独立处理，阅读器、设置或其他对话框中的外部拖放不会导航或误导入。
- 导入逐篇提交并在文件间让出主进程，按 UUID 查询进度及取消；取消等待当前篇完成，保留已提交文献、原文及其后台识别任务。批次内保持文件操作互斥，备份、恢复和其他写入不能穿插；取消请求及进度查询不被互斥锁挡住。原生选文件窗口尚未关闭时用系统取消，应用进度仅在本批真正开始后显示。单篇大 PDF 的同步读取/哈希无法在中间打断。
- 学术搜索是显式系统浏览器导航，与库内搜索分开；Google Scholar、Semantic Scholar、PubMed、arXiv、知网由固定白名单构造 URL，检索词校验并编码。不批量抓取搜索结果，不读取或上传文献原文、笔记和磁盘路径。
- 版本展示复用结构化书目：arXiv 身份或已知预印本优先标为预印本，会议和未知版本不查询期刊分区；只有正式发表的期刊记录提供查询。查询结果独立于论文和引用字段，不使用分区推断论文质量或自动改写出版类型。
- easyScholar 使用个人密钥和期刊名查询，只解析公开集成出现的官方字段白名单，SCI、SSCI、中科院升级版/小类/基础版、CCF 分开；不混入 customRank，也不猜测版年。返回结果统一声明“按名称查询、未独立核验 ISSN”和“年版未提供”；查询时间不是分区年版。来源字段可变、未返回项目不等于未收录。
- 密钥由主进程使用 Electron 异步 safeStorage 加密，界面只返回配置状态；Linux basic_text 或安全存储不可用时拒绝明文降级。独立 research.sqlite 保存机器绑定密钥及可重建查询缓存，不进入便携文献备份。选择文献只读本地缓存；用户显式查询才联网，单请求、3 秒间隔、10 秒超时、512 KiB 响应上限、不跟随重定向；异常不返回含密钥 URL。清除密钥取消在途查询，晚到结果和变化的期刊/版本不写回。
- 通过新版凭据检查的缓存长期保留以便离线使用，明确展示上次查询时间且不称当前年版；错误和无结果保留安全旧缓存。升级到科研缓存版本 1 时，事务清空前版未标记的分区缓存，避免旧编码凭据回显绕过检查；保留加密密钥，不解密、不自动联网、不影响文献库或原文。LetPub 仅打开经官网表单核实的期刊名查询页面，没有采集受限结果或将内部接口当开放 API。
- 来源核实：easyScholar [开放接口说明](https://www.easyscholar.cc/blogs/10007)、[使用说明](https://www.easyscholar.cc/blogs/10010)、[基础版/升级版说明](https://www.easyscholar.cc/blogs/10009)；[来源目录](https://www.easyscholar.cc/document/detail)不代表单次 API 响应年版。请求/JSON 结构参考[历史公开响应](https://github.com/MuiseDestiny/zotero-style/issues/454)与[公开集成](https://github.com/redleafnew/zotero-updateifsE/issues/38)，未登录查看完整当前字段表、未使用用户密钥调用真实接口。[LetPub 查询表单](https://www.letpub.com.cn/index.php?page=journalapp)仅提供浏览器导航。
- 覆盖导入主进程、导入界面、科研服务、科研界面及完整桥接回归。最终类型检查、462 项单元测试（0 失败）及生产构建通过；扩展 P1 的 14 组隔离原生桌面检查通过。构建保留既有 import.meta CJS、混合导入与大 chunk 警告。

### 2026-11-16：扩展 P1 续作与原生桌面验收

- 修复凭据回显的 URI 编码边界：逐字符匹配原文或 `%HH` 编码，不因结果中无关的孤立 `%` 中止检测；包含字面 `%41`、`%2F` 等片段的密钥也可匹配部分编码回显。增加 3 项回归，验证错误不把密钥带到 IPC 或持久化缓存，并在重新打开科研数据库后复核。最终复核另发现旧缓存可绕过新检查，补 2 项升级回归：已配置密钥、安全存储不可用、无密钥三种旧污染缓存均在启动前失效，密文字节保留且无解密/联网；安全新缓存跨重启及删除密钥保持可用。
- 原生验收发现学术搜索展开后超出固定 66px 顶栏，收起入口移出窗口。顶栏改为自适应高度并允许换行；验证 1440、1024、800px 窗口中学术搜索控件及收起入口位于视口内且无横向溢出，800px 下实际关闭成功；更全面的工具组合和遮挡命中矩阵仍待后续补齐。
- 导入不改变当前编辑目标，不需要丢弃笔记确认；验收明确检查“拒绝切换文献后草稿保留”和“允许导入重复 PDF 后草稿保留”。库内文本拖放保留原生默认行为；设置弹窗和阅读场景中的外部拖放不误导入。取消在真实首篇提交后注入文件间等待，验证已提交项保留、错误批次 token 无效、备份/恢复互斥及下一批正常执行。
- 原生覆盖：CDP 磁盘 File → 实际 webUtils → 窄桥接 → IPC；Windows safeStorage 实际加解密及安全存储不可用故障；五个学术入口的编码与白名单；六个分区体系、来源/缺失年版、预印本不查询；缓存读取不联网、错误/空结果/HTTP 429/凭据反射保留安全旧缓存；原生重启对预置版本 0 编码凭据缓存进行失效，验证密文字节不变且无解密/联网；真实 Attention PDF 文本/画布/坐标标注，合成 24 页末页阅读、无文本 PDF 和损坏 PDF 的离线索引区分。
- 重启保留书目、笔记、主题关系、标注与阅读页码；BibTeX 使用正式题名而不写入期刊分区。备份在当前库恢复后离线重建派生索引，再恢复到第二个空配置目录，验证全部书目字段和数据关系，确认不携带机器绑定的科研密钥。实际原文及托管副本 SHA256 均为 `bdfaa68d8984f0dc02beaca527b76f207d99b666d31d1da728ee0728182df697`，未修改原文或用户库。
- 证据：[原生验收报告](<../reports/p1-research-acceptance.json>)、[类型检查](<../reports/p1-continuation-check.log>)、[462 项单元测试](<../reports/p1-continuation-tests.log>)、[旧缓存升级](<../reports/p1-research-legacy-cache-upgraded.png>)、[生产构建](<../reports/p1-continuation-build.log>)、[学术搜索布局](<../reports/p1-research-academic-search.png>)、[真实 PDF 阅读](<../reports/p1-research-actual-pdf-reading.png>)、[恢复后重建索引](<../reports/p1-research-restored-integrity.png>)、[第二空库恢复](<../reports/p1-research-second-empty-profile-restored.png>)。报告记录本次 runId、构建/脚本哈希、实际隔离目录及原生加解密计数，按 runId 归档报告和截图并保存截图哈希；固定文件名仅为最新结果入口，准备阶段先写未完成状态防止旧通过结果残留。Electron 已关闭。
- 既有六套桌面脚本串行通过：[完整桌面 32 组](<../reports/p1-continuation-desktop.log>)、[日常文献库 17 组](<../reports/p1-continuation-library.log>)、[元数据隐私 3 组](<../reports/p1-continuation-metadata.log>)、[自动书目 10 组](<../reports/p1-continuation-automatic-metadata.log>)、[合成预印本 11 组](<../reports/p1-continuation-preprint-metadata.log>)、[真实 arXiv 12 组](<../reports/p1-continuation-arxiv-metadata.log>)。元数据隐私脚本另先执行一次自动书目验收，不重复计数。旧完整桌面脚本的重复导入断言改为具名进度区域，避免进度与反馈两处 status 产生严格定位歧义；不改变业务期望。完整桌面仍覆盖注入保存失败、草稿保留及窄窗阅读器回归。
- 证据范围：外部网络响应、系统浏览器调用和原生选文件结果由验收注入；实际 PDF 解析、SQLite、IPC、File 桥接和 Windows 安全存储使用生产实现。未调用真实 easyScholar 或使用用户密钥；网络记录仅覆盖注入后的主进程 fetch，不是系统级网络审计。本轮是有界桌面检查，合成长/无文本/损坏样本不替代多样真实论文持续使用。P1.3 的大库响应、保存故障与长期数据可靠性仍需后续日常验收。

### 2026-11-16：中文期刊首页识别与独立学术搜索

- 实际中文论文暴露出两个本地识别错误：PDF 内嵌的 `CNKI` 被当作作者，网站页脚 `©2016—2024` 的起始年份被当作发表年；首页作者后的机构上标打断作者识别，页脚自引 DOI 未被读取。现在排除平台作者，处理作者行的独立上标，从题名前完整刊头提取期刊、年份、卷期页码。仅在自引题名、期刊、年份、期页均与首页一致时接受 DOI；英文续行还须与首页英文题名一致，不把正文参考文献当作本文身份。
- 用户样本《机理和智能融合下压裂泵压预测及应用》本地识别为：李格轩、陈志明、胡连博、廖新维、张来斌；《石油科学通报》2024 年第 9 卷第 4 期，586–603 页；DOI `10.3969/j.issn.2096-1693.2024.04.044`。18 页 PDF 的 SHA256 为 `746e9a93e81d29a4e20b159f5bd47c5e3b56fef013991c9a0b2ef71ed69b3085`。
- 旧记录重试使用提取器给出的精确旧值证据修复 `CNKI`/2016，仅用于题名和已有身份一致、无手工或已确认版本书目保护的旧 PDF 记录。不同作者/年份、结构化作者、手工记录或 DOI/题名冲突不会被覆盖。先保存可信本地字段，再尝试在线补全，因此离线或 HTTP 503 不会丢掉本地识别结果；个人名称、标签和阅读进度保留。
- 学术搜索移到左侧独立入口，提供 Google Scholar、Semantic Scholar、PubMed、arXiv、知网五个来源，仍在系统浏览器查看结果。文献库编辑子树在切换时保持挂载且隐藏/inert，保留筛选、选择和草稿；保存中禁止切换，隐藏草稿仍受关闭保护，搜索场景拒绝外部 PDF 拖入并引导返回文献库。
- 类型检查、476 项单元测试（启用实际中文 PDF 检查，0 失败/跳过）和生产构建通过：[检查](<../reports/cnki-sidebar-check.log>)、[测试](<../reports/cnki-sidebar-tests.log>)、[构建](<../reports/cnki-sidebar-build.log>)。构建保留既有 import.meta CJS、混合导入与大 chunk 警告。
- 既有六套桌面回归串行通过：[完整桌面 32 组](<../reports/cnki-sidebar-desktop.log>)、[日常文献库 17 组](<../reports/cnki-sidebar-library.log>)、[元数据隐私 3 组](<../reports/cnki-sidebar-metadata.log>)、[自动书目 10 组](<../reports/cnki-sidebar-automatic-metadata.log>)、[预印本 11 组](<../reports/cnki-sidebar-preprint-metadata.log>)、[真实 arXiv 12 组](<../reports/cnki-sidebar-arxiv-metadata.log>)。元数据隐私脚本的自动书目前置检查不重复计数。
- 扩展 P1/侧栏 15 组原生桌面检查通过：[归档报告](<../reports/p1-20261116095904916/acceptance.json>)。验证五个来源的编码与白名单、1440/1024/800px 下入口/输入/提交的视口和实际命中、草稿与检索词往返保留、保存中禁用切换、拖放拒绝，以及原有凭据缓存、真实 PDF、重启与第二空库恢复。外部服务响应、系统浏览器调用和文件对话框由验收注入；不是在线搜索结果或 easyScholar 实时服务核验。
- 实际中文 PDF 专项 8 组原生验收通过：[归档报告](<../reports/cnki-2026-11-16T10-10-53-096Z-4548/acceptance.json>)、[侧栏界面](<../reports/cnki-sidebar-search.png>)。覆盖新导入完整字段、实际正文渲染及第二页、旧 CNKI/2016 记录在 HTTP 503 下通过界面重试修复、离线重启、BibTeX/RIS 导出、手工来源保护、关闭后 SQLite 与原文/托管副本哈希核对；使用独立临时库，未修改用户现有数据库。
- 最终复核补齐“摘 要”“引 言”等分字正文标题边界，阻止正文独立 DOI 行被误认作本文身份；回归先复现失败再通过。补丁后重新通过全部 476 项测试、检查与构建，并通过[元数据桌面回归](<../reports/cnki-final-metadata.log>)及[自动书目回归](<../reports/cnki-final-automatic-metadata.log>)；独立审查无剩余 P1/P2。专项原生报告为该边界补丁前的已通过记录。

### 2026-11-16：导入反馈自动收起与分列中文刊头

- 导入正常完成后，报告和提示在约 5 秒后收起；取消、失败或含警告时延长至 12 秒，具体错误提示保留。进行中不启动收起计时；新批次和组件卸载取消旧计时器，并使已排队的旧回调失效，避免误清新批次或其他操作的提示。
- 用户样本《数据-机理权重动态调节驱动的压裂砂堵风险预警模型》的刊头将卷期和刊名分列，自引页码跨行，DOI 含排版空格。识别器现在交叉核对题名前刊头与标有“引用格式”的当前论文自引，提取完整期刊信息；仅接纳紧邻自引的独立 DOI 字段并修复标点两侧空格。题名、刊名或卷期不符、正文引用、远离自引的 DOI 和尾部其他字段均不作为本文身份。中文题名去除排版空格，保留英文和中英文边界空格。
- 真实 10 页样本识别为：李雨峰、盛茂、庄晓莹、谷丽宏、田守嶒；《钻采工艺》2026 年第 49 卷第 1 期，229–238 页；DOI `10.3969/j.issn.1006-768x.2026.01.25`。源文件 SHA256 为 `f6531a4e3c47d12a3671912bc2d3dd4ee3e1973bee191eb5ab7050cec57221e9`。旧版已识别作者但缺少发表字段的记录，可通过“重试识别”补全，沿用个人名称、标签、笔记和阅读位置；手动来源保护继续有效。
- 类型检查、492 项测试（同时启用两份真实中文 PDF，0 失败/跳过）和生产构建通过：[检查](<../reports/sand-risk-check.log>)、[测试](<../reports/sand-risk-tests.log>)、[构建](<../reports/sand-risk-build.log>)。保留既有 import.meta CJS、混合导入和大 chunk 警告。独立只读审查未发现可确认的 P1/P2 缺陷。
- 实际砂堵论文专项 10 组原生验收通过：[归档报告](<../reports/sand-risk-2026-11-16T11-04-22-162Z-47428/acceptance.json>)、[旧记录修复截图](<../reports/sand-risk-2026-11-16T11-04-22-162Z-47428/legacy-repaired.png>)。成功报告/提示约 5014 ms 收起，失败报告约 12010 ms 收起且错误仍可见；新导入与旧记录重试在 HTTP 503 下均保存全部书目字段，实际正文前两页渲染、个人数据保留、重启离线、BibTeX/RIS 导出和手工来源保护通过。209 个构建产物前后哈希一致，源 PDF 与托管副本哈希不变，errors/cleanupErrors 均为空。
- 专项使用隔离临时资料库，未修改用户现有库；文件对话框和在线失败响应由验收注入，实际 PDF 解析、渲染、IPC、SQLite 与导出走产品实现。
- 相关桌面回归最终通过：[完整桌面 32 组](<../reports/sand-risk-desktop.log>)、[元数据隐私 3 组及自动书目前置 10 组](<../reports/sand-risk-metadata.log>)、[上一份中文 PDF 8 组](<../reports/cnki-2026-11-16T11-07-31-394Z-52824/acceptance.json>)、[扩展 P1 15 组](<../reports/p1-20261116110913950/acceptance.json>)。上一份 PDF 首轮窗口提前关闭、P1 首轮检索输入末尾引号缺失，均在不改产品及脚本的单独重跑中通过；未确认这两次偶发失败的原因，保留原始失败记录，不把重跑通过表述为已修复其原因。

### 2026-11-16：Crossref 应用内检索与离线书目

- 学术搜索新增 Crossref 应用内结果、详情与分页，每页最多 20 条、最多浏览前 1000 条；“已保存书目”读取本地 SQLite，保留可用摘要、来源获取时间和保存时间，离线仍可查看。Google Scholar、Semantic Scholar、PubMed、arXiv、知网五个外部入口移到“网页搜索”标签。切换继续保留文献库筛选和草稿，保存期间禁止场景切换。
- 保存书目独立于 PDF 文献，不创建伪 PDF 或占位 Paper。全文由用户另行获取并选择本地 PDF，AcademicSearchWorkflow 核对 DOI 或可靠正式题名及出版版本后导入已核验字节；重复 PDF 返回已有文献，回收站重复项需先恢复。已有 Paper 通过字段差异对照与显式确认补全，身份/版本冲突拒绝写入，来源缺字段保留旧值；个人名称、专题、标签、收藏、阅读状态、笔记、批注和原文保留。
- main 的 AcademicSearchService 使用固定 Crossref HTTPS 主机匿名 GET，不要求密钥、不携带凭据；单请求并发、500 ms 最小间隔、10 秒超时、2 MiB 响应上限，拒绝重定向并校验响应。摘要转换为有界纯文本；内存缓存与 SQLite 已保存书目分离。IPC 按结果 ID 加来源 retrievedAt 解析主进程持有的结果，显式补全同时校验期望 Paper.updatedAt，拒绝陈旧对照覆盖后续编辑。
- 主文献库 schema 4 新增 saved_references，事务迁移并校验保存数据；备份 schemaVersion 4 纳入 savedReferences，formatVersion 仍为 1，兼容恢复 schema 2/3（缺失书目恢复为空）。research.sqlite 的机器绑定加密密钥与期刊查询缓存仍独立，不进入文献备份。
- 已完成验证：类型检查、582 项单元测试与生产构建通过；测试 0 失败、0 跳过，两份真实中文 PDF fixture 已启用。证据：[类型检查](<../reports/internal-search-check.log>)、[582 项单元测试](<../reports/internal-search-tests.log>)、[生产构建](<../reports/internal-search-build.log>)。构建保留既有 import.meta CJS、PDF 文本模块混合导入及大 chunk 警告。
- 隔离原生桌面验收 8 组通过，覆盖检索/详情/分页、空结果与限流重试、书目保存去重/移除、PDF 关联取消/身份拒绝/成功/重复、差异确认与陈旧 Paper/来源快照拒绝、个人字段保留、离线重启与原生 PDF 阅读、书目备份恢复及关闭后的 SQLite 审计；1440/1024/800 窗宽控件命中检查通过。恢复后书目列表现随库版本刷新，并使旧读取失效。证据：[原生报告](<../reports/internal-search-2026-11-16T11-55-25-631Z-48320/acceptance.json>)。使用隔离临时库与合成 PDF，主进程网络、系统文件选择和浏览器打开由验收注入，真实 IPC/SQLite/PDF 渲染正常运行；schema 2/3 兼容与版本冲突另由单元测试覆盖。
- 验收过程修正了恢复备份后书目列表未立即重载的问题；首轮原生脚本的进程句柄读取时序也已修正。原有桌面 32 项与扩展科研入口 15 组回归通过，证据：[桌面回归](<../reports/internal-search-desktop.log>)、[科研入口回归](<../reports/internal-search-p1-final.log>)；网页搜索页增加标签栏后允许正常纵向滚动，旧验收改为滚动至各控件再检查点击命中，并先关闭该测试主动制造的拖入拒绝提示。一次旧脚本新建专题表单超时未稳定重现，原始失败日志保留。
- 生产 AcademicSearchService 另以公开题名进行匿名 Crossref 真实查询，成功解析 20 条结果：[联网记录](<../reports/internal-search-live-probe.json>)。该查询证明接口连通，不代表目标精确匹配或文献覆盖完整。
- Crossref 覆盖、字段与限额以来源实际返回为准；当前无需密钥不代表长期免费或永久可用。应用不自动抓取或下载 PDF，也未接入扫描 OCR；全文需另行获取并关联本地 PDF。P1 整体仍进行中，真实专题持续使用按 P1.3 验收。

### 2026-11-16：完整题名检索与宽泛结果数修正

- 用户输入完整中文题名却看到 43729 条结果：原实现直接展示 Crossref 宽泛 query 的相关总数，未核对完整题名。生产来源 query.title 实查《数据-机理权重动态调节驱动的压裂砂堵风险预警模型》的前 100 个候选，无题名一致记录；不据此断言全文库未收录。见 [真实候选记录](<../reports/title-search-live-diagnosis.json>)。
- UI 默认按完整题名，使用 query.title 的前 100 个候选，忽略空格、标点和大小写核对完整题名，只展示一致的书目，显示本次匹配数和实际核对范围。零匹配明确说明是本次候选未找到，可转网页搜索/知网；不显示来源宽泛总数、不提供假精确分页。关键词探索单独选择，保留分页并将总数标为来源估算相关结果。
- 请求模式经过 main 校验，题名模式只接受第 1 页，缓存按模式隔离；切换模式清除旧结果并使未完成响应失效，重试和分页保持原请求模式。保存书目、关联 PDF 和显式采用流程保持既有契约。
- 最终 `npm run check`、`npm test`、`npm run build` 全部通过；启用两份实际中文 PDF 样本后共 589 项测试通过，0 失败、0 跳过。见 [check](<../reports/title-search-check.log>)、[测试](<../reports/title-search-tests.log>)、[构建](<../reports/title-search-build.log>)。构建仍有既存 import.meta/CJS、pdf-text 混合导入和大分块警告。
- 原生桌面 9 组验收全部通过：来源返回宽泛总数 43729 时，题名零/单匹配分别只显示 0/1，隐藏无关候选和分页；关键词分页、保存书目、PDF 关联、采用保护、离线与备份恢复通过。报告见 [验收结果](<../reports/internal-search-2026-11-16T12-23-10-392Z-33392/acceptance.json>)；来源响应为固定样例，使用真实 Electron/IPC/SQLite，两次应用启动均关闭，构建哈希未变。
- 最终生产服务另外真实请求用户题名，核对 Crossref 前 100 个候选，返回 `mode=title,total=0,checkedCandidates=100,items=[]`。见 [实际查询](<../reports/title-search-final-live.json>)。此结果只表明本次候选未匹配，应用未找到该篇书目，不声称该论文不存在或全库未收录。

### 2026-11-16：内置学术浏览器与 PDF 下载导入

- “网页搜索”由系统浏览器跳转改为应用内 WebContentsView，保留 Google Scholar、Semantic Scholar、PubMed、arXiv、知网来源和独立 Crossref 书目检索。工具栏支持地址/检索词、后退/前进/刷新/关闭；受支持的弹出链接在当前网页视图打开。
- 远程内容运行于独立临时 session，无 preload、Node 或 QiduAPI，拒绝网站权限，限定 HTTPS 来源域名。下载记录只向 renderer 提供 ID 和状态；PDF 下载至临时目录，通过大小及文件头检查后，由用户显式导入，复用导入锁与 SHA-256 去重。普通网页不会获得文献库或笔记内容。
- 原生网页区域跟随布局、窗口大小和下载面板更新；切换文献库/阅读器、弹窗、菜单及保存忙状态时隐藏。文献库继续保持挂载，来源选择与地址编辑草稿不会被网页/下载状态事件覆盖。
- 最终类型检查通过；启用两份真实中文 PDF 样本的全量测试 616 项通过，0 失败、0 跳过，见 [check](<../reports/embedded-browser-check.log>) 与 [tests](<../reports/embedded-browser-tests.log>)。最终构建通过，包含来源选择草稿修正；既有 import.meta/CJS、pdf-text 混合导入与大分块警告仍存在。
- 最终隔离 Electron 验收报告 [acceptance.json](<../reports/embedded-browser-2026-11-16T12-55-30-635Z-51288/acceptance.json>) 的 12 组检查全部通过：五来源导航、合法弹窗路由、远程视图隔离、隐藏/恢复、PDF 下载生命周期、显式导入、重复导入、伪 PDF 拒绝、草稿保留和关闭重开均通过。导入后的 `native-fixture.pdf` 保留可读文件名，库内原文 SHA-256 与下载原文均为 `4783a8d861f0b43a8b6df7259219d943d8d98ef50d64a936df2309ca22cddf8f`；Electron、临时用户目录和下载目录均已清理。
- 真实联网观察另见 [首次原生报告](<../reports/embedded-browser-2026-11-16T12-50-07-925Z-49936/acceptance.json>)：arXiv 已显示真实检索结果，但 15 秒观察结束时仍有资源加载；知网进入滑块安全验证页。12 组自动验收使用本地模拟 HTTPS 内容与真实 WebContentsView/DownloadItem，不代表五站全部真实网络可用或付费全文可下载。
- 当前网页登录状态不跨应用重启保留，临时下载请先导入；只支持列明来源域名，网站验证码、登录与外部出版商链接的覆盖需依实际站点继续验证。

### 2026-11-16：浏览器输入框与真实网络错误诊断

- 用户反馈知网只显示背景、出现导航拦截，谷歌学术白屏；原混合输入框会把检索词替换成页面 URL，且全局 focus-visible 与容器 focus-within 叠加。现分离“检索词 / 搜索”和“网址 / 前往”，来源与题名草稿不再被网页状态覆盖，地址只保留容器焦点环。
- 主进程 loadURL rejection 不再用通用失败覆盖 did-fail-load 的具体错误；正常 ERR_ABORTED 不报失败。DNS、代理、断网、超时和证书错误提供对应原因及代码；导航拦截显示目标 origin，不包含用户名、查询参数或令牌。未放宽来源导航策略或改系统网络设置。
- 真实诊断见 [最终记录](<../reports/browser-repair-live-1794844150169/report.json>)：Google Scholar 在当前 DIRECT 会话稳定返回 ERR_NAME_NOT_RESOLVED (-105)，修复后界面保留 DNS 原因，网络访问仍未恢复。知网用用户完整题名可显示验证框及滑块，位于 1200×760 视口内，未记录导航拦截；未自动通过验证码，未证明检索结果页可用，也未复现用户原始被拦跳转。后续[关闭验证框诊断](<../reports/browser-repair-live-1794844429687/report.json>) 确认网页自带关闭控件会隐藏验证框、仅留下背景，不触发导航；界面新增“重新显示验证”按钮，通过正常刷新重新显示网站验证。不能把此次结果称作两站访问已修好。用户随后确认同机普通浏览器也无法直连 Google Scholar，必须启用代理；这与 DIRECT / DNS 失败的诊断一致。源码未调用 setProxy 或设置强制直连参数；按 [Electron ProxyConfig 文档](https://www.electronjs.org/docs/latest/api/structures/proxy-config)，无应用/命令行覆盖时使用系统代理设置。使用说明已补充先启用系统代理或 TUN、确认普通浏览器可达后重启栖读。当时尚未在用户启用代理后验证谷歌学术实际连通性；后续代理开启后的复现与修复见下一节。
- check/test/build 通过，619 项测试零失败、零跳过（启用两份真实 PDF）；证据：[检查](<../reports/browser-repair-check.log>)、[测试](<../reports/browser-repair-tests.log>)、[构建](<../reports/browser-repair-build.log>)。保留既有 import.meta/CJS、混合导入和大分块警告。
- [隔离桌面验收](<../reports/embedded-browser-2026-11-16T15-45-41-432Z-47900/acceptance.json>) 12 组通过，新增检索词不受页面导航覆盖及单层焦点样式断言，原下载入库/哈希/草稿/隔离回归通过，应用和临时文件已清理。联网部分 arXiv 显示结果、知网显示验证文本，shell 截图超时已如实记录；专项诊断另取得知网原生截图。模拟站点流程通过不代表实际网络可达。新增验证恢复按钮后再次完成 check/test/build（619 项通过）及[最终 12 组原生回归](<../reports/embedded-browser-2026-11-16T15-55-53-771Z-42660/acceptance.json>)，包括验证恢复按钮触发真实 reload。

### 2026-11-17：代理开启后的真实跳转修复

- 用户开启系统代理后，[诊断](<../reports/browser-repair-live-1794846075766/report.json>) 确认独立浏览会话解析为 PROXY 127.0.0.1:2080，无需修改代理初始化。早期一次诊断在清理阶段失败、未落盘，不能用旧 DIRECT 报告代表当前状态；诊断脚本现逐步保存结果并限制等待时间。
- 实际 Google Scholar 跳转到 www.google.com/sorry/index 被原白名单拒绝。现在仅支持 www.google.com 的 /sorry/、/sorry/index 主页面；www.google.com 与 www.recaptcha.net 的 /recaptcha/api2/、/recaptcha/enterprise/ 下 anchor/bframe 仅作为子框架放行。其他 Google 页面及不安全地址仍被拒绝。
- [中间真实复现](<../reports/browser-repair-live-1794846680084/report.json>) 捕获知网跳转至 http://kns.cnki.net 被拦。精确 kns.cnki.net 域名的页面 HTTP 导航现升级为 HTTPS，保留路径和查询，不发送明文请求；其他主机、凭据或非默认端口不使用该升级规则。
- [最终真实复测](<../reports/browser-repair-live-1794846817880/report.json>) 中两站均走系统代理：Google 显示异常流量/人机验证页，验证码 enterprise 框架已导航；知网显示“请完成安全验证 / 向右滑动完成验证”，两站 state.error 均为空。没有自动完成验证码，未声称真实搜索结果页已通过验收。
- check/test/build 全通过，622 项测试零失败、零跳过（两份实际 PDF 样本开启）；[检查](<../reports/google-verification-check.log>)、[测试](<../reports/google-verification-tests.log>)、[构建](<../reports/google-verification-build.log>)。[最终原生回归](<../reports/embedded-browser-2026-11-16T16-34-03-175Z-62188/acceptance.json>) 14 组通过，新增 Google 验证跳转/框架/返回与知网 HTTP 链接及重定向升级；既有下载、重复入库、哈希、草稿和视图隔离继续通过。原生回归使用模拟 HTTPS 内容；真实站点证据单独记录。测试实例和临时数据已清理。



