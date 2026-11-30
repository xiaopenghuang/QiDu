<div align="center">

<img src="assets/icons/qidu-icon-256.png" alt="栖读 Qidu" width="112" height="112" />

# 栖读 · Qidu

**面向科研工作者的本地优先文献阅读器**

[![Release](https://img.shields.io/github/v/release/xiaopenghuang/QiDu?label=Windows%20安装包&color=2563eb)](https://github.com/xiaopenghuang/QiDu/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0ea5e9)](#下载安装)
[![Stack](https://img.shields.io/badge/Electron%2045%20%7C%20React%2019%20%7C%20TypeScript-1e293b)](#快速开发)

[下载安装包](https://github.com/xiaopenghuang/QiDu/releases/latest) · [架构说明](docs/ARCHITECTURE.md) · [开发路线](docs/ROADMAP.md)

</div>

---

## 核心能力

- **本地优先文献库**：SQLite 为结构化数据真源，PDF 按 SHA-256 托管去重且永不改写原文；支持专题分类、标签、收藏、回收站、全文检索与便携目录备份。
- **自动书目与学术检索**：导入 PDF 自动识别题名/作者/DOI/arXiv 编号，补全 Crossref / OpenAlex 出版信息；内置学术浏览器与一键 PDF 抓取、BibTeX / RIS / Markdown 引用导出、期刊分区查询。
- **专业多标签 PDF 阅读器**：同窗多文档标签、划词坐标级精准批注（绑定 `sha256 + 页码 + 坐标`）、目录大纲、文内搜索、双语翻译对照与论文笔记。
- **<img src="assets/icons/qidu-agent-icon-128.png" alt="栖研" width="20" height="20" align="absmiddle" /> 原生科研助手「栖研」**：支持跨文献综述对比矩阵、自主 PDF 坐标高亮标注、联网文献检索与开放获取 PDF 下载、SCI 润色写作风格记忆，以及 **GitHub `SKILL.md` 技能文件夹热加载**。

---

## 下载安装

前往 [GitHub Releases](https://github.com/xiaopenghuang/QiDu/releases/latest) 下载 **`Qidu-Setup-0.1.0-win32-x64.exe`**，双击按中文向导安装即可：

- 支持自由选择任意磁盘目录（不强制 C 盘）
- 可选创建桌面与开始菜单快捷方式
- 在 Windows「设置 → 应用」卸载仅移除程序，**不会删除本地文献库与批注数据**
- 首次运行若弹出 Windows SmartScreen 提示（本地未签名构建），点击 **「更多信息」→「仍要运行」**

---

## 目录结构

| 目录 | 说明 |
| --- | --- |
| [`src/main/`](src/main/) | Electron 主进程：文献库 SQLite、元数据、学术检索、翻译、内置浏览器与栖研 Agent |
| [`src/preload/`](src/preload/) | 窄 IPC 桥接层 |
| [`src/shared/`](src/shared/) | 前后端共享契约与类型定义 |
| [`src/renderer/`](src/renderer/) | React 19 前端界面（文献库、PDF 阅读器、学术搜索、栖研对话工作区） |
| [`skills/`](skills/) | 内置科研技能包（标准 `SKILL.md` 格式，支持用户目录热加载扩展） |
| [`assets/icons/`](assets/icons/) | 栖读应用与栖研助手图标资源 |
| [`scripts/`](scripts/) / [`tests/`](tests/) | 构建、离线打包、Inno Setup 安装包编译脚本与自动化测试 |
| [`docs/`](docs/) | 产品边界、架构说明与发布文档 |

---

## 快速开发

需要 **Node.js 22.13+**（推荐 22 LTS）：

```bash
npm install
npm run check      # TypeScript 严格类型检查
npm test           # 单元测试与发布链路校验
npm run dev        # 构建并启动桌面端
```

打包 Windows 单文件安装包（需本机安装 Inno Setup 6）：

```bash
npm run build
node scripts/package-windows.mjs --label r1 --confirm-build
npm run package:setup -- --release release/qidu-0.1.0-win32-x64-r1
```
