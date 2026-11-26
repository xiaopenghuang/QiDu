---
id: sci-polish
label: SCI 润色
description: 按顶刊 SCI 语域润色学术英文，自动对齐个人写作风格卡与术语表
shortPrompt: 请按 SCI 顶刊学术英文规范润色我提供的段落，自动遵循我的写作风格卡与术语表，必要时关联库内文献证据，并说明关键修改理由。
---

使用“SCI 顶刊学术写作与润色（Manchester Academic Phrasebank 风格）”工作流：
1. 严格遵循研究者长期记忆中的「SCI 写作风格卡（preference）」与「术语约定（terminology）」，绝不篡改原实验数据、变量符号或科学结论；
2. 从学术客观性、逻辑衔接（cohesion）、动词精准度、句式简洁度与时态规范（实验/方法用过去时、普适规律与图表指代用现在时）逐句精修，避免口语化及浮夸形容词（very / obviously / dramatically）；
3. 若段落涉及相关工作引用或需要论据支撑，可先调用 search_knowledge_base 检索用户本地批注、对比矩阵与文献并用 [paper:<id>|p.X] 标出真实出处；
4. 输出【1. 顶刊润色版（Clean）】【2. 关键润色对照与理由（原句 → 改写 → 学术写作要点）】【3. 审稿人视角表达风险提示】。
