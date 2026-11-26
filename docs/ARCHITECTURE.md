# 栖读（Qidu）工程架构与目录规范

本文档说明栖读桌面端的分层架构与目录约定。整个工程严格遵循 **Electron 四层物理前后端分离** 与 **按业务域内聚** 原则。

## 一、顶层目录总览

```text
qidu/
├── skills/                     # 「栖研」内置科研技能（标准 SKILL.md，构建时自动打包至 dist/skills/）
│   ├── deep-read/SKILL.md      # 精读拆解
│   ├── compare-matrix/SKILL.md # 方法对比
│   ├── critique/SKILL.md       # 审稿挑刺
│   ├── literature-review/SKILL.md # 综述起草
│   ├── storm-review/SKILL.md   # 深度综述
│   └── sci-polish/SKILL.md     # SCI 润色
├── src/
│   ├── shared/                 # 【契约层】前后端共享类型、纯算法与预设（零 Node / 零 DOM 依赖）
│   ├── preload/                # 【桥接层】Electron contextBridge 窄接口（唯一跨进程通道）
│   ├── main/                   # 【后端层】Node/Electron 主进程（SQLite、文件系统、联网、PDF 解析、栖研内核）
│   └── renderer/               # 【前端层】纯 React 19 UI（sandbox 开启，无 Node/磁盘/SQL 权限）
├── scripts/                    # 构建（esbuild + Vite）、冒烟与 Windows 发行校验脚本
├── tests/                      # 单元与集成测试（node:test + tsx）
├── assets/                     # 应用图标与静态资源
└── docs/                       # 路线图、开发记录、架构文档与第三方许可证
```

## 二、后端主进程领域分层（`src/main/`）

```text
src/main/
├── index.ts                    # 应用生命周期、服务装配与 IPC 入口
├── library/                    # 文献库 SQLite 真源、批量导入、监听文件夹、存储目录指针、全文索引队列、旧版迁移
├── metadata/                   # PDF 题录解析（期刊/学位论文/CNKI）、在线元数据补全与缓存策略
├── academic/                   # OpenAlex/Crossref 学术搜索、easyScholar 期刊分区、双向引文网络、CSL 导出
├── translation/                # 划词/全文版面翻译引擎、双语 PDF 导出与速览助手
├── browser/                    # 受控内嵌学术浏览器与下载策略
└── agent/                      # 「栖研」科研智能体内核
    ├── harness.ts              # 调度循环、流式状态机与 agent.sqlite 持久化
    ├── prompts.ts              # System Prompt、置顶记忆与 SCI 风格卡组装
    ├── skills-loader.ts        # 读取 skills/*/SKILL.md 与内置技能解析
    ├── protocols.ts            # OpenAI Chat / OpenAI Responses / Anthropic Messages 三协议适配
    ├── knowledge.ts            # 个人科研知识库统一检索引擎（批注/笔记/对比矩阵/长期记忆）
    ├── workspace.ts            # 非 C 盘实验工作区安全沙箱与产物采集
    ├── web.ts                  # SSRF 防护公网搜索、网页/GitHub 读取、arXiv 与开放 PDF 下载
    ├── pdf-pages.ts            # 主进程 PDF 文本、版面块与精确高亮坐标定位
    └── tools/                  # 24 项内置工具按业务域解耦
        ├── index.ts            # 工具注册表与统一分发器
        ├── types.ts            # 端口接口、参数校验与撤回载荷定义
        ├── library-tools.ts    # 文献库/全文/原文页/批注/笔记工具
        ├── knowledge-tools.ts  # 个人知识库/对比矩阵/长期记忆工具
        ├── online-tools.ts     # 学术库/网页/网页抓取/开放 PDF 入库工具
        ├── translate-tools.ts  # 版面级全文翻译工具
        └── workspace-tools.ts  # 工作区文件读写/Grep/命令复现工具
```

## 三、前后端契约与前端界面（`src/shared/` & `src/renderer/`）

- **`src/shared/`**：
  - `agent/`：`types.ts`、`skills.ts`、`style-presets.ts`、`citations.ts`（经 `src/shared/agent.ts` 统一聚合导出）。
  - 其余契约：`contracts.ts`、`pdf-layout.ts`、`manuscript-export.ts`、`doc-translation.ts`、`translation.ts`、`academic-search.ts` 等。
- **`src/renderer/`**：
  - `components/`：跨模块复用基础组件（如 `HelpTip`）。
  - `services/desktop-api.ts`：前端对 `window.qidu` 窄桥接的强类型封装。
  - `features/`：按业务页面拆分为 `agent/`（含 `components/` 子组件与 `styles/` 5 个分域样式表）、`library/`、`reader/`、`research/`、`search/`。
