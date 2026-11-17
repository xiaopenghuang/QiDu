'use strict';
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const icon = name => '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const id = () => globalThis.crypto?.randomUUID?.() || String(Date.now()) + '-' + Math.random().toString(16).slice(2);
const initialFolders = [
  {id:'llm',name:'大语言模型',color:'#779681',tag:'#e8efe6',ink:'#4c6d4a'},
  {id:'vision',name:'计算机视觉',color:'#88a3b4',tag:'#e7eef2',ink:'#516c7e'},
  {id:'generation',name:'生成式模型',color:'#b6a075',tag:'#f3ecdf',ink:'#84714c'}
];
const initialPapers = [
  {id:'attention',title:'Attention Is All You Need',author:'Vaswani et al.',year:2017,venue:'NeurIPS 2017',folder:'llm',status:'reading',progress:36,starred:true,color:'#dfe9df',rotate:'-6deg',added:6,arxiv:'1706.03762'},
  {id:'lora',title:'LoRA: Low-Rank Adaptation of Large Language Models',author:'Hu et al.',year:2022,venue:'ICLR 2022',folder:'llm',status:'unread',progress:0,starred:false,color:'#e9e5d8',rotate:'5deg',added:5,arxiv:'2106.09685'},
  {id:'rag',title:'Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks',author:'Lewis et al.',year:2020,venue:'NeurIPS 2020',folder:'llm',status:'reading',progress:18,starred:true,color:'#dee8ec',rotate:'-4deg',added:4,arxiv:'2005.11401'},
  {id:'vit',title:'An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale',author:'Dosovitskiy et al.',year:2021,venue:'ICLR 2021',folder:'vision',status:'unread',progress:0,starred:false,color:'#e5e3ec',rotate:'5deg',added:3,arxiv:'2010.11929'},
  {id:'diffusion',title:'Denoising Diffusion Probabilistic Models',author:'Ho et al.',year:2020,venue:'NeurIPS 2020',folder:'generation',status:'unread',progress:0,starred:false,color:'#e8e2d5',rotate:'-5deg',added:2,arxiv:'2006.11239'},
  {id:'bert',title:'BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding',author:'Devlin et al.',year:2019,venue:'NAACL 2019',folder:'llm',status:'read',progress:100,starred:false,color:'#dce6e0',rotate:'4deg',added:1,arxiv:'1810.04805'}
];
const initialNotes = [
  {id:'demo-note-1',paper:'attention',text:'注意力机制让每个词都能直接看见其他词。重要的不只是信息本身，还有信息之间的关系。',created:'2026-11-12T09:30:00+08:00',page:2,demo:true},
  {id:'demo-note-2',paper:'rag',text:'把“记住知识”和“使用知识”分开：先找到可信的资料，再组织回答。这也很像我们写论文的过程。',created:'2026-11-11T15:20:00+08:00',page:1,demo:true}
];
const STORAGE_KEY = 'qidu.reader.v1';
let stored = null;
try { stored = JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch { /* fresh local state */ }
const validStored = stored?.version === 1 && Array.isArray(stored.papers) && Array.isArray(stored.folders) && Array.isArray(stored.notes);
let state = validStored ? stored : {version:1,papers:initialPapers,folders:initialFolders,notes:initialNotes,theme:'light',layout:'grid',lastPaper:'attention',pages:{},highlights:{}};
state.pages ||= {}; state.highlights ||= {};
let view = 'home', filter = 'all', activePaper = null, activePage = 1, fontSize = 17, selectedRange = null, toastTimer;
const files = new Map();
function toast(text) { $('#toast').textContent = text; $('#toast').classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.remove('visible'), 3200); }
function save() { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); return true; } catch { toast('浏览器存储不可用，更改仅在本次打开期间保留；请导出备份。'); return false; } }
function folderFor(paper) { return state.folders.find(f => f.id === paper.folder) || state.folders[0] || initialFolders[0]; }
function applyTheme() { document.body.classList.toggle('dark', state.theme === 'dark'); $$('.theme-toggle').forEach(b => { const dark = state.theme === 'dark'; b.innerHTML = icon(dark ? 'sun' : 'moon'); b.setAttribute('aria-label',dark ? '切换日间主题' : '切换夜间主题'); b.title = dark ? '切换日间主题' : '切换夜间主题'; }); }
function renderFolders() {
  $('#folders').innerHTML = state.folders.map(f => '<button class="folder-item'+ (view === f.id ? ' active' : '') +'" data-view="'+escapeHtml(f.id)+'" style="--folder-color:'+f.color+'"><span class="folder-dot"></span>'+escapeHtml(f.name)+'<span>'+state.papers.filter(p => p.folder === f.id).length+'</span></button>').join('');
  $('#import-folder').innerHTML = state.folders.map(f => '<option value="'+escapeHtml(f.id)+'">'+escapeHtml(f.name)+'</option>').join('');
}
function card(p) {
  const f = folderFor(p);
  const status = p.status === 'read' ? icon('check')+'已读完' : p.status === 'reading' ? '<span class="status-dot"></span>'+p.progress+'%' : icon('clock')+'待阅读';
  return '<article class="paper-card" style="--cover-bg:'+p.color+';--cover-rotate:'+p.rotate+';--tag-bg:'+f.tag+';--tag-ink:'+f.ink+'">'+
    '<button class="paper-cover" data-open="'+escapeHtml(p.id)+'" aria-label="阅读 '+escapeHtml(p.title)+'"><span class="cover-shape"></span><div class="thumbnail" aria-hidden="true"><div class="thumb-venue">'+escapeHtml(p.venue || 'My paper collection')+'</div><h3>'+escapeHtml(p.title)+'</h3><div class="thumb-author">'+escapeHtml(p.author)+'</div><div class="thumb-rule"></div><div class="thumb-text"></div><div class="thumb-figure"><i></i><i></i><i></i></div><div class="thumb-text"></div></div><span class="cover-label">'+(p.local ? '本地 PDF' : escapeHtml(p.venue))+'</span></button>'+
    '<button class="star-button'+(p.starred?' starred':'')+'" data-star="'+escapeHtml(p.id)+'" aria-label="'+(p.starred?'取消星标':'添加星标')+'：'+escapeHtml(p.title)+'" aria-pressed="'+Boolean(p.starred)+'">'+icon('star')+'</button>'+
    '<div class="card-body"><button class="card-title" data-open="'+escapeHtml(p.id)+'" title="'+escapeHtml(p.title)+'">'+escapeHtml(p.title)+'</button><p class="card-author">'+escapeHtml(p.author || '作者未填写')+' · '+escapeHtml(p.year || '年份未填写')+'</p><div class="card-bottom"><button class="topic-tag" data-view="'+escapeHtml(f.id)+'">'+escapeHtml(f.name)+'</button><span class="card-state">'+status+'</span></div><div class="card-progress" aria-label="阅读进度 '+p.progress+'%"><i style="width:'+p.progress+'%"></i></div></div></article>';
}
function matchingPapers() {
  const term = $('#search').value.trim().toLocaleLowerCase();
  let papers = state.papers.filter(p => (view !== 'starred' || p.starred) && (!state.folders.some(f => f.id === view) || p.folder === view) && (filter === 'all' || p.status === filter) && (!term || [p.title,p.author,p.year,p.venue,folderFor(p).name].join(' ').toLocaleLowerCase().includes(term)));
  const sort = $('#sort').value;
  return papers.sort((a,b) => sort === 'year' ? (b.year || 0) - (a.year || 0) : sort === 'title' ? a.title.localeCompare(b.title) : b.added - a.added);
}
function renderPapers() {
  const papers = matchingPapers();
  $('#paper-grid').innerHTML = papers.length ? papers.map(card).join('') : '<div class="empty-state">'+icon('book')+'<h3>给新的发现，留一点位置</h3><p>'+($('#search').value ? '没有匹配的文献，试试其他标题或关键词。' : '这里还没有文献。收藏一篇，或换个阅读状态看看。')+'</p><button class="primary" data-action="'+($('#search').value?'clear-search':'import')+'">'+($('#search').value?'清除搜索':'收藏一篇文献')+'</button></div>';
  $('#result-count').textContent = papers.length+' 篇文献';
  $('#library-total').textContent = state.papers.length+' 篇文献，等待新的发现';
  $('#all-count').textContent = state.papers.length;
  $('#star-count').textContent = state.papers.filter(p => p.starred).length;
  $('#paper-grid').classList.toggle('list-mode', state.layout === 'list');
  ['grid','list'].forEach(mode => { $('#'+mode+'-view').classList.toggle('selected',state.layout === mode); $('#'+mode+'-view').setAttribute('aria-pressed',state.layout === mode); });
}
function noteCard(n, options = {}) {
  const paper = state.papers.find(p => p.id === n.paper);
  let date = '';
  try { date = new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric'}).format(new Date(n.created)); } catch { date = ''; }
  const content = '<blockquote>'+escapeHtml(n.text)+'</blockquote><p class="note-source">'+escapeHtml(paper?.title || '文献笔记')+'</p><div class="note-meta"><span>'+(n.demo?'示例笔记 · ':'')+date+' · 第 '+n.page+' 节</span>'+icon('note')+'</div>';
  return options.editable ? '<div class="note-card">'+content+'<button class="delete-note" data-delete-note="'+escapeHtml(n.id)+'" aria-label="删除此条笔记">删除笔记</button></div>' : '<button class="note-card" data-note-open="'+escapeHtml(n.id)+'" aria-label="阅读笔记：'+escapeHtml(n.text.slice(0,35))+'">'+content+'</button>';
}
function renderNotes() {
  const notes = [...state.notes].sort((a,b) => b.created.localeCompare(a.created));
  $('#recent-notes').innerHTML = notes.slice(0,2).map(n => noteCard(n)).join('') || '<p class="muted note-hint">读到心动的句子时，记下第一条笔记吧。</p>';
  const term = $('#search').value.trim().toLowerCase();
  const filtered = notes.filter(n => !term || (n.text+' '+state.papers.find(p=>p.id === n.paper)?.title).toLowerCase().includes(term));
  $('#all-notes').innerHTML = filtered.length ? filtered.map(n=>noteCard(n)).join('') : '<div class="empty-state">'+icon('note')+'<h3>让想法留下来</h3><p>'+(term?'没有匹配的笔记。':'打开文献，在页边写下你的第一条笔记。')+'</p></div>';
  if (activePaper) $('#reader-note-list').innerHTML = notes.filter(n => n.paper === activePaper.id).map(n=>noteCard(n,{editable:true})).join('');
}
function renderHero() {
  const p = state.papers.find(p => p.id === state.lastPaper) || state.papers[0];
  if (!p) { $('#continue-reading').hidden = true; return; }
  $('#continue-reading .hero-copy h2').textContent = p.title;
  $('#continue-reading .hero-subtitle').textContent = p.id === 'attention' ? '关于注意力，也关于专注。' : '把上次的思绪，接着读下去。';
  $('#continue-reading .last-position').innerHTML = escapeHtml(p.author || '本地文献')+'<span>'+escapeHtml(p.year || '未填写年份')+'</span><span>'+(p.local?'本地 PDF':'阅读导读')+'</span>';
  $('#hero-percent').textContent = p.progress+'%';
  $('#hero-progress-bar').style.width = p.progress+'%';
  $('#continue-reading .floating-paper h3').textContent = p.title;
  $('#continue-reading .paper-kicker').textContent = p.venue || '本地 PDF';
  $('#continue-reading .paper-authors').textContent = p.author || '我的文献收藏';
}
function render() { renderFolders(); renderPapers(); renderNotes(); renderHero(); }
const mobileNavigation = matchMedia('(max-width:760px)');
function syncNavigation() { $('#sidebar').inert = mobileNavigation.matches && !$('#sidebar').classList.contains('open'); }
mobileNavigation.addEventListener('change',syncNavigation);
function closeNavigation() { const returnFocus = $('#sidebar').contains(document.activeElement) && mobileNavigation.matches; $('#sidebar').classList.remove('open'); $('#menu-toggle').setAttribute('aria-expanded','false'); syncNavigation(); if(returnFocus)$('#menu-toggle').focus(); }
function setView(next) {
  view = next; filter = 'all';
  const names = {home:'我的书房',all:'全部文献',starred:'星标文献',notes:'我的笔记'};
  const title = names[next] || state.folders.find(f => f.id === next)?.name || '我的书房';
  $('#page-title').innerHTML = escapeHtml(title)+'<span class="heading-leaf">'+icon('leaf')+'</span>';
  $('#breadcrumb-current').textContent = title;
  $('#greeting').textContent = next === 'notes' ? '读过的文字，留下的想法。' : next === 'starred' ? '值得重读的，留在手边。' : '留一点时间，给新的想法。';
  $('#continue-reading').hidden = next !== 'home';
  $('.library-layout').hidden = next === 'notes';
  $('#notes-view').hidden = next !== 'notes';
  $('#library-heading').firstChild.textContent = next === 'home' ? '书架上的灵感' : '我的文献收藏';
  $$('.main-nav .nav-item').forEach(b=> { const selected = b.dataset.view === next; b.classList.toggle('active',selected); selected ? b.setAttribute('aria-current','page') : b.removeAttribute('aria-current'); });
  $$('.filter-tabs button').forEach(b=> { b.classList.toggle('active',b.dataset.filter === 'all'); b.setAttribute('aria-pressed',b.dataset.filter === 'all'); });
  closeNavigation();
  render();
}
const guides = {
  attention: ['让信息直接相遇','注意力关注的是位置之间的关联。与按时间步依次传递状态不同，Transformer 为不同位置之间建立直接的信息通路。阅读时可以先问：模型在处理一个词时，能够从哪些位置获取信息？','多头注意力与位置','模型以查询、键和值组织信息，多头机制让不同表示空间同时参与建模。没有递归，并不意味着没有顺序；位置编码为序列补回位置信息。试着把信息关联与位置信息分开理解。','从架构回到问题','进一步精读时，可以对照原文的编码器和解码器结构图，分别追踪残差连接、归一化和前馈层。思考训练的并行性与生成时的自回归过程为什么不是同一件事。'],
  lora: ['少量参数，也能适应新任务','低秩适配将注意力放在权重的更新上：不直接训练整个预训练权重，而是以两个较小矩阵表示增量。阅读时值得先区分基础模型参数与任务相关的适配参数。','理解低秩分解','低秩的核心不是把模型变小，而是约束可训练的更新空间。比较不同秩设置时，需要一起观察可训练参数、内存开销与任务效果，避免只以参数量判断好坏。','把问题带进实验','哪些层需要适配？秩与缩放因子怎样选择？效果如何随任务变化？带着这些问题去读原文的实验和消融，比只记住方法名字更有帮助。'],
  rag: ['先找到，再回答','检索增强生成将外部资料引入生成过程。问题不再只依赖模型参数中存储的知识，还能利用检索获得的文档。读这篇论文，可以先画出检索器与生成器之间的信息流。','参数知识与外部知识','检索并不会自动保证回答可信。文档覆盖、相关性和生成器的使用方式都影响最终输出。阅读模型设计时，需要留意怎样组合不同检索结果，以及训练目标如何连接两个模块。','从检索结果到证据','把检索增强视作证据链会引出新问题：回答中的陈述能否对应到具体资料？资料过时会怎样？这些问题适合作为你的页边笔记，之后与新方法比较。'],
  vit: ['把图像读成序列','将图像划分为固定尺寸的块，再把块映射到向量，视觉输入便能被组织成序列。阅读时不妨将图像块与文本词元对照，但不要把二者的语义等同。','表示与空间关系','图像块嵌入、位置嵌入和分类标记共同构成输入。注意模型如何保持空间信息，以及这些设计与卷积网络的归纳偏置有哪些区别。','数据规模很重要','架构之外，预训练数据与迁移设置同样值得关注。比较性能之前，需要先比较数据规模、训练成本和下游任务设置。'],
  diffusion: ['从噪声回到图像','扩散模型以逐步加噪的过程连接数据与噪声，并学习反向去噪的过程。理解这篇论文，可以先把固定的正向过程和学习得到的反向过程分开。','学习每一步的去噪','时间步、噪声预测和训练目标是阅读中的关键线索。不要只记住“生成过程是去噪”，还要追踪网络具体预测什么，以及它如何被用于更新样本。','质量与采样成本','逐步生成意味着采样开销值得单独评估。阅读后可以列出生成质量、采样步数和可控性三个维度，为后续比较其他扩散方法准备问题。'],
  bert: ['同时理解上下文','BERT 通过预训练获得双向语言表示。阅读时先把预训练任务与下游任务区分开，再关注双向上下文怎样进入词元表示。','预训练与任务适配','掩码语言建模使模型利用上下文恢复被遮盖的词元。原文也使用下一句预测任务。理解输入表示、任务设计与微调接口，是连接方法和应用的关键。','读方法，也读边界','预训练目标与真实使用场景并不完全一致。可以在笔记中记录：哪些任务直接使用编码器表示？哪些任务需要额外的输出层？与生成式模型相比，能力与成本有何不同？']
};
function renderOutline() {
  const sections = activePaper.local ? ['本地 PDF'] : ['导读与问题','理解核心思路','继续探索'];
  $('#outline-items').innerHTML = sections.map((s,i)=>'<button class="outline-button'+(i+1===activePage?' active':'')+'" data-page="'+(i+1)+'">'+(i+1)+'. '+s+'</button>').join('');
}
function renderDocument() {
  selectedRange = null;
  const p = activePaper;
  const total = p.local ? 1 : 3;
  activePage = Math.max(1, Math.min(total,activePage));
  $('#page-number').value = activePage; $('#page-number').max = total;
  $('#page-total').textContent = '/ '+total+(p.local?' 个文件':' 节');
  $('#previous-page').disabled = activePage <= 1; $('#next-page').disabled = activePage >= total;
  $('#highlight').disabled = Boolean(p.local); $('#font-smaller').disabled = Boolean(p.local); $('#font-larger').disabled = Boolean(p.local);
  $('#reader-kind').textContent = p.local ? '本地 PDF · 文件不上传' : '中文导读示例 · 非论文全文';
  $('#mark-read').innerHTML = p.status === 'read' ? '已读完'+icon('check') : '标记已读'+icon('check');
  const documentPage = $('#document-page');
  documentPage.classList.toggle('pdf-page',Boolean(p.local));
  if (p.local) {
    const url = files.get(p.id);
    documentPage.innerHTML = url ? '<iframe class="pdf-frame" src="'+url+'" title="'+escapeHtml(p.title)+' PDF 阅读器"></iframe><p class="doc-caption">浏览器无法内嵌预览时，<a href="'+url+'" target="_blank" rel="noopener">在新标签页打开 PDF</a>。</p>' : '<div class="pdf-reselect">'+icon('book')+'<h2>重新打开你的 PDF</h2><p>书目与笔记都在。原文件未上传或缓存，<br>请选择本机的原始 PDF 继续阅读。</p><label><input type="file" id="reselect-pdf" accept="application/pdf,.pdf" aria-label="重新选择原始 PDF"></label></div>';
  } else {
    const g = guides[p.id] || guides.attention;
    const heading = g[(activePage-1)*2], text = g[(activePage-1)*2+1];
    documentPage.innerHTML = '<div class="doc-venue">'+escapeHtml(p.venue)+'</div><h1>'+escapeHtml(p.title)+'</h1><p class="doc-authors">'+escapeHtml(p.author)+'<br>'+p.year+'</p><p class="demo-notice">以下是为界面演示撰写的中文导读，不是论文原文。正式全文请查看 <a href="https://arxiv.org/abs/'+p.arxiv+'" target="_blank" rel="noopener">论文来源</a>。</p><h2>'+activePage+'. '+escapeHtml(heading)+'</h2><p>'+escapeHtml(text)+'</p><p>读到这里，先停下来想一想：作者试图解决的具体问题是什么？方法中最重要的假设是什么？如果换一种数据或使用场景，这个假设仍然成立吗？</p>'+(activePage === 2?'<div class="doc-diagram" aria-label="理解方法的阅读框架"><span>输入与假设</span>'+icon('arrow')+'<span>核心机制</span>'+icon('arrow')+'<span>输出与评估</span></div><p class="doc-caption">阅读思路示意，非原论文模型结构图</p>':'')+'<h2>留一个问题给自己</h2><p>把这段导读与你已有的知识联系起来。在右侧记下一个具体疑问、一处可以复现的实验，或者一个值得继续查找的关键词。好的阅读笔记不必很长，但应当留下你自己的判断。</p><blockquote>“理解一篇论文，不只是在文字里找答案，也是在答案里发现新的问题。”</blockquote><p class="doc-abstract">这是一页可以实际选择、划线和写笔记的排版示例。选中某个段落内的文字，再点击工具栏的“划线”，你的标记会保留在这间书房里。</p>';
    restoreHighlights();
  }
  renderOutline(); $('#document-scroll').scrollTop = 0;
}
function openPaper(paperId, page) {
  const p = state.papers.find(p => p.id === paperId); if (!p) return;
  activePaper = p; activePage = page || state.pages[p.id] || 1; state.lastPaper = p.id;
  if (p.status === 'unread') {p.status='reading'; p.progress=p.local?0:1;}
  $('#reader-title').textContent = p.title;
  $('#note-input').value = '';
  renderDocument(); renderNotes(); save();
  const d = $('#reader-dialog'); if (!d.open) d.showModal();
}
function turnPage(page) {
  const total = activePaper.local?1:3;
  if (!Number.isInteger(page) || page < 1 || page > total) {$('#page-number').value=activePage;return;}
  activePage = page; state.pages[activePaper.id] = activePage;
  if (activePaper.status !== 'read') activePaper.progress = Math.max(activePaper.progress,Math.round((activePage-1)/total*100));
  renderDocument(); save();
}
function restoreHighlights() {
  const key = activePaper.id+':'+activePage;
  for (const text of state.highlights[key] || []) {
    const walker = document.createTreeWalker($('#document-page'),NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement.closest('mark,.demo-notice')) continue;
      const index = node.textContent.indexOf(text); if (index < 0) continue;
      const range = document.createRange(); range.setStart(node,index); range.setEnd(node,index+text.length);
      const mark = document.createElement('mark'); range.surroundContents(mark); break;
    }
  }
}
function download(filename, content, type='text/plain;charset=utf-8') {
  const blob = new Blob([content],{type}); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href=url; a.download=filename; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function bibtex(p) {
  const key = p.local ? 'qidu'+p.added : p.id+p.year;
  const fields = ['title = {'+p.title.replace(/[{}]/g,'')+'}', 'author = {'+(p.author || 'Unknown').replace(/[{}]/g,'')+'}', 'year = {'+(p.year || '')+'}'];
  if (p.arxiv) fields.push('eprint = {'+p.arxiv+'}', 'archivePrefix = {arXiv}');
  return '@misc{'+key+',\n  '+fields.join(',\n  ')+'\n}';
}
function acceptPdf(file) {
  if (!file || !/\.pdf$/i.test(file.name)) { $('#pdf-file').value=''; $('#file-label').textContent='选择或拖入 PDF 文件'; $('#import-error').textContent='请选择 PDF 格式的文件。'; return false; }
  $('#import-error').textContent=''; $('#file-label').textContent=file.name;
  if (!$('#import-title').value.trim()) $('#import-title').value=file.name.replace(/\.pdf$/i,'').replace(/[_-]+/g,' ');
  return true;
}
function showImport() { $('#import-form').reset(); $('#file-label').textContent='选择或拖入 PDF 文件'; $('#import-error').textContent=''; $('#import-dialog').showModal(); }
document.addEventListener('click',event=> {
  const b = event.target.closest('button,a.brand'); if(!b) return;
  if(b.classList.contains('brand')) { event.preventDefault(); setView('home'); }
  if(b.dataset.view) setView(b.dataset.view);
  if(b.dataset.action === 'import') showImport();
  if(b.dataset.action === 'clear-search') {$('#search').value='';render();}
  if(b.dataset.open) openPaper(b.dataset.open);
  if(b.dataset.star) { const p=state.papers.find(p=>p.id===b.dataset.star); p.starred=!p.starred; const saved=save(); renderPapers(); if(saved)toast(p.starred?'已加入星标文献':'已取消星标'); }
  if(b.dataset.noteOpen) { const n=state.notes.find(n=>n.id===b.dataset.noteOpen); openPaper(n.paper,n.page); $('#note-input').focus(); }
  if(b.dataset.page) turnPage(Number(b.dataset.page));
  if(b.dataset.deleteNote) { state.notes=state.notes.filter(n=>n.id!==b.dataset.deleteNote);const saved=save();renderNotes();if(saved)toast('笔记已删除'); }
  if(b.classList.contains('theme-toggle')) {state.theme=state.theme==='dark'?'light':'dark';applyTheme();save();}
  if(b.classList.contains('close-dialog')) b.closest('dialog').close();
});
$('#search').addEventListener('input',()=>{renderPapers();renderNotes();});
$('#sort').addEventListener('change',renderPapers);
$$('.filter-tabs button').forEach(b=>b.addEventListener('click',()=>{filter=b.dataset.filter;$$('.filter-tabs button').forEach(t=>{t.classList.toggle('active',t===b);t.setAttribute('aria-pressed',t===b);});renderPapers();}));
['grid','list'].forEach(mode=>$('#'+mode+'-view').addEventListener('click',()=>{state.layout=mode;save();renderPapers();}));
$('#resume-reading').addEventListener('click',()=>openPaper(state.lastPaper || 'attention'));
$('#close-reader').addEventListener('click',()=>$('#reader-dialog').close());
$('#reader-dialog').addEventListener('close',()=>{activePaper=null;selectedRange=null;render();});
$('#previous-page').addEventListener('click',()=>turnPage(activePage-1));
$('#next-page').addEventListener('click',()=>turnPage(activePage+1));
$('#page-number').addEventListener('change',event=>turnPage(Number(event.target.value)));
$('#focus-reader').addEventListener('click',()=>{const mode=$('#reader-dialog').classList.toggle('focus-mode');$('#focus-reader').setAttribute('aria-pressed',mode);});
$('#font-smaller').addEventListener('click',()=>{fontSize=Math.max(13,fontSize-1);document.documentElement.style.setProperty('--reader-font',fontSize+'px');});
$('#font-larger').addEventListener('click',()=>{fontSize=Math.min(25,fontSize+1);document.documentElement.style.setProperty('--reader-font',fontSize+'px');});
$('#mark-read').addEventListener('click',()=>{activePaper.status='read';activePaper.progress=100;const saved=save();renderDocument();if(saved)toast('已标记读完，新的想法留下了。');});
document.addEventListener('selectionchange',()=>{const s=window.getSelection();if(s?.rangeCount && !s.isCollapsed && $('#document-page').contains(s.anchorNode) && $('#document-page').contains(s.focusNode)){selectedRange=s.getRangeAt(0).cloneRange();}});
$('#highlight').addEventListener('pointerdown',e=>e.preventDefault());
$('#highlight').addEventListener('click',()=>{
  if(!selectedRange || selectedRange.collapsed || !$('#document-page').contains(selectedRange.commonAncestorContainer)) {toast('先选中示例正文中的一段文字，再点划线。');return;}
  const range=selectedRange.cloneRange(); const text=range.toString().trim();
  const start=range.startContainer.parentElement?.closest('p,blockquote');const end=range.endContainer.parentElement?.closest('p,blockquote');
  if(!text || !start || start!==end || start.closest('mark,.demo-notice') || range.startContainer.parentElement?.closest('mark') || range.endContainer.parentElement?.closest('mark')) {toast('请选择同一段落内、尚未划线的正文文字。');return;}
  try {const mark=document.createElement('mark');range.surroundContents(mark);const key=activePaper.id+':'+activePage;state.highlights[key]||=[];if(!state.highlights[key].includes(text))state.highlights[key].push(text);const saved=save();window.getSelection().removeAllRanges();selectedRange=null;if(saved)toast('划线已保存');} catch {toast('请选择同一段落中的完整文字。');}
});
$('#note-form').addEventListener('submit',event=>{event.preventDefault();const text=$('#note-input').value.trim();if(!text){$('#note-input').focus();return;}state.notes.push({id:id(),paper:activePaper.id,text,created:new Date().toISOString(),page:activePage});if(!save()){state.notes.pop();return;}renderNotes();$('#note-input').value='';toast('笔记已保存，让这个想法留下来。');});
$('#new-folder').addEventListener('click',()=>$('#folder-dialog').showModal());
$('#folder-form').addEventListener('submit',event=>{event.preventDefault();const name=$('#folder-name').value.trim();if(!name)return;if(state.folders.some(f=>f.name===name)){toast('这个专题已经存在。');return;}const newId=id();state.folders.push({id:newId,name,color:'#8d9b86',tag:'#e9eee5',ink:'#586b4f'});if(!save()){state.folders.pop();return;}$('#folder-dialog').close();$('#folder-form').reset();setView(newId);toast('研究专题已创建');});
$('#menu-toggle').addEventListener('click',()=>{const open=$('#sidebar').classList.toggle('open');$('#menu-toggle').setAttribute('aria-expanded',open);syncNavigation();if(open)$('#sidebar .brand').focus();});
document.addEventListener('pointerdown',e=>{if($('#sidebar').classList.contains('open') && !e.target.closest('#sidebar,#menu-toggle')){closeNavigation();}});
$('#about-button').addEventListener('click',()=>$('#about-dialog').showModal());
$('#pdf-file').addEventListener('change',event=>acceptPdf(event.target.files[0]));
const zone=$('#upload-zone');
['dragenter','dragover'].forEach(name=>zone.addEventListener(name,e=>{e.preventDefault();zone.classList.add('dragging');}));
['dragleave','drop'].forEach(name=>zone.addEventListener(name,e=>{e.preventDefault();zone.classList.remove('dragging');}));
zone.addEventListener('drop',e=>{const file=e.dataTransfer.files[0];if(acceptPdf(file)){const transfer=new DataTransfer();transfer.items.add(file);$('#pdf-file').files=transfer.files;}});
$('#import-form').addEventListener('submit',event=>{
  event.preventDefault();const file=$('#pdf-file').files[0];if(!acceptPdf(file))return;
  const title=$('#import-title').value.trim();if(!title){$('#import-title').focus();return;}
  const p={id:id(),title,author:$('#import-author').value.trim(),year:Number($('#import-year').value)||null,folder:$('#import-folder').value,status:'unread',progress:0,starred:false,color:'#e0e8dd',rotate:'-4deg',local:true,added:Date.now(),filename:file.name};
  state.papers.unshift(p);if(!save()){state.papers.shift();return;}files.set(p.id,URL.createObjectURL(file));$('#import-dialog').close();setView('all');$('#search').value='';render();toast('文献已加入书架');
});
document.addEventListener('change',e=>{if(e.target.id==='reselect-pdf'){const file=e.target.files[0];if(!file || !/\.pdf$/i.test(file.name)){toast('请选择 PDF 文件。');return;}if(files.has(activePaper.id))URL.revokeObjectURL(files.get(activePaper.id));files.set(activePaper.id,URL.createObjectURL(file));renderDocument();toast('PDF 已在本机打开');}});
$('#export-library').addEventListener('click',()=>{download('栖读-文献库.bib',state.papers.map(bibtex).join('\n\n'),'application/x-bibtex;charset=utf-8');toast('已导出 BibTeX 书目（作者缩写请按原文补全）');});
$('#reader-cite').addEventListener('click',()=>{download('栖读-'+activePaper.id+'.bib',bibtex(activePaper),'application/x-bibtex;charset=utf-8');toast('已导出此篇书目，正式引用请核对作者与字段。');});
$('#export-notes').addEventListener('click',()=>{const notes=[...state.notes].sort((a,b)=>a.paper.localeCompare(b.paper));download('栖读-阅读笔记.md','# 栖读 · 我的阅读笔记\n\n'+notes.map(n=>'## '+(state.papers.find(p=>p.id===n.paper)?.title || '文献笔记')+'\n\n'+n.text+'\n\n'+(n.demo?'示例笔记 · ':'')+'第 '+n.page+' 节 · '+n.created.slice(0,10)).join('\n\n---\n\n'));toast('阅读笔记已导出');});
document.addEventListener('keydown',e=>{if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='k'){if(!$$('dialog[open]').length){e.preventDefault();$('#search').focus();}}if(e.key==='Escape'){closeNavigation();}});
window.addEventListener('beforeunload',()=>files.forEach(url=>URL.revokeObjectURL(url)));
applyTheme(); render(); syncNavigation();