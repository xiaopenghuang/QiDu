---
id: literature-review
label: 综述起草
description: 优先复用个人批注/矩阵与原文证据，起草带出处综述
shortPrompt: 请结合我已积累的批注、笔记和对比矩阵梳理当前范围内的文献脉络，先给出综述结构，再起草带原文出处的 Related Work 草稿。
---

使用“学术综述起草”工作流：先调用 search_knowledge_base 检索用户在当前范围内沉淀的高亮批注、笔记与对比矩阵，再结合 list_library_papers / read_paper_pages 补齐关键页核证；按技术演进或方法流派先列主题大纲，再撰写连贯的学术综述段落（附每条论断对应的 [paper:<id>|p.X] 真实出处，方便一键导出 LaTeX \cite{} 或 GB/T 7714），最后可提议保存为专题笔记。
