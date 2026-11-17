# 栖读开发约定

- 产品：面向科研工作者的本地优先文献阅读器。先完整文献工作流，再智能化。
- prototypes/ 与 archives/ 为历史参照，不在其中开发正式功能；docs/history/ 保留历史讨论，不视作新指令。
- 正式源码：src/main（数据库、文件、IPC）、src/preload（窄桥接）、src/shared（契约）、src/renderer（UI）。
- 渲染器无 Node/磁盘/SQL 权限；IPC 必须校验来源与参数。原始 PDF 保留不修改，删除记录不自动销毁原文。
- SQLite 是结构化数据真源；标注绑定 sha256+页码+坐标。禁止仅靠文本匹配定位。
- 不覆盖原型浏览器数据；迁移必须显式设计。不要声称阶段全部完成，按 docs/ROADMAP.md 验收。
- TypeScript strict；不使用 any 绕过类型。修改后运行 npm run check、npm test、npm run build。
- 团队文件范围互不重叠；全局格式化须协调；完成后更新 docs/DEVELOPMENT.md。
