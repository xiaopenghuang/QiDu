# 栖读书目识别与引用入库调研

核验日期：2026-11-13。范围：官方资料、当前源码审查与一篇真实 ICML 论文的匿名接口对比；这是设计建议，不代表产品功能已实现，也不代表跨学科覆盖率评测。

## 结论

文件名只能是文件属性，不能作为自动检索的正式题名。应建立“PDF 本地证据 → 标识符/题名定位 → 出版版本核验 → 完整书目入库 → 本地引用导出”的流程。

推荐首版：DOI 等明确标识符定向查注册机构；无标识符时以 **OpenAlex 题名检索**作为主候选来源，保留 Crossref 的 DOI 查询能力；计算机领域用正式会议出版页与 DBLP 补充核验；Semantic Scholar 在有可用额度时作为增强。不是向用户堆出多个库的相关结果，而是后台有序回退，展示本文的可信记录。所有候选源都不是身份真值。

## 1. 同一篇论文实测

样本：Transformers are RNNs: Fast Autoregressive Transformers with Linear Attention，Katharopoulos、Vyas、Pappas、Fleuret，2020。

| 路径 | 本次实际结果 | 决策意义 |
|---|---|---|
| PDF 本地提取与隔离 Electron 导入 | 正确题名、四位作者、2020、10 页 | 本例不缺题名，不能把问题归结为 PDF 不可识别 |
| Crossref 完整题名 query.bibliographic，前 5 条 | 未出现本文 | 不适合继续作为唯一题名检索源；不等于全库没有本文 |
| OpenAlex 普通 search | 第一条为本文，但也召回大量相关论文 | 不能直接展示原始搜索列表作为可信补全 |
| OpenAlex search.title | HTTP 200，count=1，唯一返回本文 W3034573343 | 题名专用检索在此样本有效，仍须本地核验 |
| Semantic Scholar /paper/search/match | HTTP 429 | 本次受限流，未验证匹配能力；不是“无匹配” |
| DBLP publication search | HTTP 202、HTML 反机器人挑战 | 当前直连不可用，不应绕过挑战或当作空结果 |
| PMLR 正式论文页 | 完整作者、会议、卷、页码、出版社、BibTeX | 最终引用的出版版本核验来源 |

特别注意：OpenAlex 返回 type=preprint、主 DOI=10.48550/arxiv.2006.16236、biblio.volume=1；PMLR 正式出版记录为会议论文，PMLR 卷 **119**，页 **5156–5165**。其 locations 同时存在 arXiv 与 PMLR 链接。不能把这些不同版本字段拼成一条伪“完整记录”，也不能把 arXiv DOI 冒充正式会议 DOI。PMLR 页面本次读取的引用元数据及 BibTeX 未提供 DOI，留空是合法的。

PMLR HTML citation_publication_date 与 BibTeX month 还存在日期表达差异；本例已核实年份 2020，不擅自选一个具体月份覆盖。

证据：[首轮接口结果](<../reports/bibliographic-source-probe.json>)、[OpenAlex 版本与字段](<../reports/openalex-paper-probe.json>)、[题名专用检索与 PMLR 引用](<../reports/bibliographic-source-verification.json>)、[隔离桌面结果](<../reports/real-paper-diagnosis.json>)。首次 OpenAlex 大响应被工具截断，缩减 select 后重新请求并得到完整 JSON；不能把截断结果解释成服务失败。

## 2. 来源定位与现实限制

### OpenAlex：推荐题名候选主源

- 当前 search.title 可限制在题名中查找；仍是检索，不是字符串绝对相等或身份保证。
- work 可能聚合预印本、正式版本和仓储副本。必须保留 locations 与版本证据，主条目字段不必然等于本地 PDF 版本。
- 元数据 CC0。无 key 每日共享 IP 额度 $0.10、10 RPS；免费已验证 key 每日 $1、30 RPS。普通搜索 $1/1000 次，约为无 key 100 次/日、免费 key 1000 次/日，前提是额度全部用于该类请求。单条 ID/DOI 获取免费，仍受速率限制。
- 新免费账号第一美元按每 5 分钟 $0.10 节奏释放；限流应遵守 Retry-After。费用与限制可能变化，产品应显示额度状态而非承诺无限免费。
- 不在桌面包硬编码共享密钥；本次未注册账号、申请 key 或传送用户邮箱。

来源：[搜索](https://help.openalex.org/api/searching.md)、[版本与 locations](https://help.openalex.org/data/locations.md)、[认证](https://help.openalex.org/api/authentication.md)、[费用](https://help.openalex.org/access/example-costs/)、[价格/许可](https://help.openalex.org/access/pricing/)。

### Crossref / DOI 注册机构：标识符精确查与出版数据

Crossref /works/{doi} 只覆盖其注册 DOI。Crossref 无记录不能推断 DOI 不存在；DataCite 等注册机构也提供元数据。可通过注册机构适配或 DOI 内容协商获取 CSL JSON，再映射内部结构。DOI 的出现位置和题名必须核验，排除参考文献 DOI。

[DOI 官方内容协商](https://citation.doi.org/docs.html)支持 application/vnd.citationstyles.csl+json，以及因注册机构而异的 BibTeX/RIS 等格式；元数据可能缺失、格式可能不支持。若新增 DOI 重定向处理，应设计受限目的域、响应类型/大小/超时验证，不能直接放开任意 URL。

[Crossref 文档](https://github.com/crossref/rest-api-doc)的 query.bibliographic 是相关性查询，排名不是本文身份。

### Semantic Scholar：可选匹配和标识符桥接

有专门 title match 接口，返回 closest candidate 和 matchScore，仍需核验。多数接口可匿名，但官方匿名 1000 RPS 是所有调用者共享，不是每软件额度；key 起始 1 RPS。本次匿名请求实际 429。不以此作为无密钥首版的唯一依赖。

API 与数据许可需分别遵守，数据并非全部 CC0；有来源署名及第三方许可条件。没有核实到公开固定付费套餐，不编造价格。

来源：[Graph API](https://api.semanticscholar.org/api-docs/graph)、[产品/配额](https://www.semanticscholar.org/product/api)、[许可](https://www.semanticscholar.org/product/api/license)。

### DBLP 与出版页：计算机领域核验

DBLP 元数据 CC0，支持出版物持久 key 的 XML/BibTeX/RIS 导出。适合核对会议/期刊书目，不适合作唯一跨学科搜索源。本次 FAQ、搜索端点受挑战，未验证当前固定限额，亦未证明样本在其 API 的查询结果。

出版页适配器应采用受控域名和结构化 citation 标签/官方导出，核对题名作者后使用。PMLR 本例可行，但不意味着任意出版社都有相同结构或可无限抓取。

来源：[DBLP 导出](https://blog.dblp.org/2020/08/18/new-dblp-url-scheme-and-api-changes/)、[CC0](https://blog.dblp.org/2019/11/24/licence-change-to-cc-0/)、[限流说明](https://blog.dblp.org/2024/09/09/introducing-our-public-sparql-query-service/)、[本例 PMLR](https://proceedings.mlr.press/v119/katharopoulos20a.html)。

### Google Scholar / MCP

本次 Google Scholar 官方帮助页面网络失败，不能声称已重新核验其 API 声明原文。第三方所谓 Scholar API/MCP 不等于 Google 官方服务；[Zotero 添加条目文档](https://www.zotero.org/support/adding_items_to_zotero)说明短时大量抓取 Scholar 等站点会被限制。建议作为用户人工发现、核对与导出入口，不作为栖读自动抓取主后端。

MCP 仅是调用封装，不增加数据覆盖、授权额度或匹配准确性。当前确定性桌面工作流直接用受控 API 即可，后续 Agent 能力可再包 MCP。

## 3. 成熟工具可借鉴什么

[Zotero PDF 元数据识别](https://www.zotero.org/support/retrieve_pdf_metadata)从 PDF 前几页文字识别，结合 DOI/ISBN 与 Crossref，而不是把文件名当题名；成功建立书目父条目，PDF 作为附件。失败可人工创建父条目、输入标识符或从出版页保存正确条目，识别可撤销。

其识别服务会接收前几页文本；[隐私政策](https://www.zotero.org/support/privacy)不记录该请求内容，但不能等同于不传输任何文本或没有一般请求日志。这是其产品服务，不是已承诺给第三方的公共识别 API。

栖读保持本地优先：先本地提取；联网只发送用户允许的 DOI/题名（以后若发送作者/年份辅助匹配须更新提示）。不上传 PDF、笔记、本地路径，识别与同步分开。扫描件明确未识别；OCR 应为后续独立选项，不静默启用云识别。

## 4. 为后续引用保存什么

当前 [数据契约](<../src/shared/contracts.ts#L27-L28>)只有 title、authors 字符串、year、venue、doi；不足以支持完整引用。

当前 [导出实现](<../src/main/library.ts#L506-L516>)统一写 BibTeX @article、RIS JOUR，并把 venue 当 journal；ICML 会议论文应按类型导出 @inproceedings / 对应会议类型。作者仅按分号切分，而本例 PDF 元数据为逗号分隔的整串作者；不可简单按逗号再次拆分，因为姓/名写法也可能包含逗号。应从可信结构化来源或人工得到有序作者数组。

建议内部与 CSL JSON 可无损映射的书目模型：

- 身份：本地 ID、type、正式题名、DOI、arXiv/OpenAlex/DBLP 等来源标识符；PDF 哈希独立保留。
- 贡献者：有序作者/编辑数组，个人 family/given、机构 literal，保留原始姓名。
- 出版：期刊/会议论文集、年份/日期精度、卷/期、页码/文章号、出版社、丛书、版本；不同日期用途不混淆。
- 访问：正式 URL、语言、需要时访问日期；ISBN/ISSN 等类型专属字段。
- 证据：来源 URL/record ID、获取时间、原始响应（按许可与存储策略）、字段来源、人工确认与锁定、版本冲突。
- 样式与正文引文定位作为另一个层次：引用页码、文中序号不是论文基础字段。

正式书目存 SQLite，本地引用处理器按所选 CSL 样式输出；另支持 BibTeX/RIS/CSL JSON 导出和往返验证。不把一段已排版引用文字作为唯一真源，也不为“字段完整”补造 DOI/卷期。

完成这些后，已确认的论文无需每次引用再联网查书目。期刊具体样式、文内引用/参考文献联动或 Word/LaTeX 集成是下一层功能，不能仅凭导出能力声称已经支持。

## 5. 建议实施顺序与验收（尚未实施）

1. **修正身份来源**：filename 与真实 title 语义分开，旧记录文件名占位可显示但禁止自动用于联网；不可因两者相等就一律拒绝（有人本就用正式题名命名），要结合识别/用户确认来源。
2. **已有文献重识别**：读取已托管 PDF → 本地候选 → 显示差异 → 用户采用/保存。保留 ID、哈希、笔记、标注、专题与人工字段，支持撤销；不要要求删除再导入。
3. **检索与核验分离**：标识符定向查询、OpenAlex 题名召回，保留 Crossref。规范化题名（断行/连字/标点，不翻译或丢弃实词）、作者、年份、出版版本交叉核验；绝不自动相信第一名。共享上游的多个库不算独立投票。
4. **简洁呈现状态**：已确认 / 待确认 / 未识别 / 来源暂不可用。无可信结果不展示一堆相关论文；网络429/挑战不能缓存为未收录。版本冲突时让用户选择正式版/预印本，保留关联。
5. **完整书目与导出升级**：版本化数据库迁移、完整备份、旧作者字符串保留，按类型导出正确字段；先测试再迁移真实库。支持出版页 URL、官方 BibTeX/RIS 导入作为人工兜底。
6. **本地缓存和礼貌访问**：按来源+规范化查询缓存，保存有效记录，错误按类型短期退避；低并发、超时、Retry-After、取消与限额提示。任何来源失败不阻止导入/阅读。
7. **用真实集验证**：覆盖正式会议、期刊、预印本、中文论文、无 DOI、短题名、扫描件、错误 Info Title、引用 DOI、旧记录、不同版本与服务限流。本篇只作为一条回归样例，不推断所有中文/英文论文都能正确识别。

本次没有改动产品代码、没有新增 API 账户或密钥、没有上传 PDF，未修改用户文献库。仅研究文档和匿名公开题名查询证据新增；无需把原先 217 项测试当作这些未实现功能的验收。
