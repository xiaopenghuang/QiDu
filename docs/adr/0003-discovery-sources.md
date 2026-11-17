# ADR 0003：有证据的关键词筛选与可切换来源

## 决策

保留应用内结果列表，接入 OpenAlex 与 Crossref 两个独立来源，默认选 OpenAlex。一次只请求用户所选来源，不静默跨源扩展、翻译或合并书目字段。

服务分两层：AcademicSearchService 负责固定端点、限流、响应上限、解析和候选缓存；AcademicDiscoveryService 负责 IPC 输入校验、匹配、排序、分页和可操作结果缓存。后续来源须通过同一有界解析与证据筛选，并扩展来源契约/备份校验，不能直接在 UI 中请求网络。

关键词模式最多核对来源前 100 条候选。共享拆词器先作 NFKC 规范化，空格/标点显式分词优先；连续中文由 Intl.Segmenter 拆分，未知单字连续段按相邻双字合并（末尾奇数字并入最后一组）。界面展示匹配词，用户可用空格纠正。剔除少量连接词，不做同义词、词干或跨语言扩展。每个词都必须出现在题名或摘要；作者、期刊名称不算主题证据。题名匹配词数较多者优先，同分保留来源次序。此规则能排除“只命中风险预警”的无关领域候选，但不保证语义相关性或完整召回。

页面 total 仅为本次筛选后的记录数，sourceTotal 为来源候选估算，checkedCandidates 为实际检查范围。关键词分页在本次匹配集合内执行（每页 20 条），不翻遍来源的宽泛结果来凑数。完整题名模式保留规范化一致性核对。当前只展示有 DOI 的候选，以继续复用保存去重和 PDF 身份核对；无 DOI 的 OpenAlex 记录不生成假 DOI。

OpenAlex 逆索引摘要按位置恢复为纯文本，有条目/位置/字符上限；来源通知和任意 URL 不作为执行指令。来源 ID/链接、版本和作者仍由主进程校验。只在 OpenAlex primary_location 明确 publishedVersion 时标记正式发表；预印本继续清空不属于该版本的期刊卷页。失败时显示当前来源错误，可显式切换来源。

## 数据迁移

主库 schema 4 → 5 在现有启动事务中提升 PRAGMA user_version，不重写已有表或用户记录。原因是 saved_references 的来源联合类型新增 openalex；旧版代码不能解析该记录，应通过版本检查拒绝打开。formatVersion 仍为 1，备份 schemaVersion 为 5，继续读取 schema 2/3/4 旧备份；schema 2/3 无书目集合，schema 4 保留 Crossref 书目。

搜索结果仍按规范化 DOI 标识及去重，保存时保留首次快照，不自动用另一来源覆盖。操作仍携带 retrievedAt，补全还携带 Paper.updatedAt；采用来源、标题、作者和出版字段时保持实际 source，不冒充 Crossref。机器绑定密钥/期刊缓存和浏览器登录状态不进入文献备份。

## 来源与限制

2026-11-17 实查 OpenAlex 匿名调用可用；官方文档说明匿名日额度由同一网络 IP 共享，额度和接口政策可能变化。本轮不注册账号、申请密钥或启用付费额度。

- [OpenAlex 认证与额度](https://docs.openalex.org/how-to-use-the-api/rate-limits-and-authentication)
- [OpenAlex 文本检索](https://docs.openalex.org/api-entities/works/search-works)
- Crossref 原始误匹配与新版筛选的真实证据见 DEVELOPMENT.md。
