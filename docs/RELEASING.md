# Windows 离线发布、安装与升级

## 交付物与边界

当前方案面向 **Windows x64**：复制本地完整 Electron 运行时、编译后的应用及生产依赖，输出独立程序目录、同内容 ZIP、逐文件 SHA-256 manifest 和外部校验清单。不安装打包依赖，不调用 Electron npm 下载器，不构建、不启动应用、不读取用户文献库。终端用户运行 Qidu.exe 不需要 Node/npm、开发服务器或联网下载。

程序目录带 Windows PowerShell 5.1 的校验、显式目标安装/替换/卸载脚本；这是离线脚本安装包，**不是 NSIS/MSI/已签名 Setup.exe，也不注册系统卸载项、快捷方式或自动更新器**。保留完整目录，不能只复制 Qidu.exe。ASAR 尚未启用，避免原生 canvas 与 PDF.js 动态导入的解包解析问题。

运行时应用名固定 qidu，展示名可为栖读，不能添加改变默认 userData 的 productName。默认库继续使用 Electron userData 下的 library；安装位置不等于库位置。QIDU_DATA_DIR 仅供明确指定的隔离验收/开发，发布脚本不读取、复制、迁移或删除真实库。更改身份/数据路径必须另行设计显式迁移。

本地已核实 Electron 45.3.1（Windows x64，ABI 150），Node 22.17.1，npm 11.19.0；没有本地 electron-builder、@electron/asar、NSIS。该方案不依赖它们。Windows SDK 的 signtool 可用于后续签名工作，但存在工具不等于拥有签名凭证、已签名或已验证发布者。

## 维护者组装

1. 协调并冻结所有源文件/依赖；保存原有未提交改动，不执行 reset/clean。完成版本号决策、许可决策与对应源码义务。
2. 由主集成者在冻结点执行 check/test/build，并另行执行新发布 helper 测试：

~~~bash
npm run check
npm test
npm run build
node --test tests/release-helpers.test.mjs
~~~

npm test 先运行 TypeScript 单元测试（含 library/reader/search），再串行调用 npm run test:release；发布 .test.mjs 使用独立 Node runner，已纳入统一 test 门禁。上面的单独命令可用于定向重跑发布测试。--confirm-build 是维护者确认，**不是脚本替你证明上述检查已执行**。打包脚本逐文件比较 PDF 资产与依赖版本，但无法判断任意源代码是否比 dist 更新。

3. 在同一冻结点组装，只接受全新且唯一的 label（小写字母/数字/连字符，最长 48 字符）：

~~~bash
node scripts/package-windows.mjs --label p2-20261122-r1 --confirm-build
~~~

输出在工作区 release/qidu-<version>-win32-x64-<label>/；该目录必须不存在，脚本不会覆盖旧版本。可使用 --electron-dist 指定另一本地完整运行时目录，但版本/PE 架构必须与已安装 Electron 及 lock 一致。失败留下新建 staging 供检查，不自动删除。

输出包含：同名完整程序目录、同名 .zip、SHA256SUMS.txt、package-result.json。manifest 记录应用/运行时版本、源 commit 与 dirty 状态、lock SHA、生产闭包、逐文件大小与 SHA。源 dirty 状态不会隐藏或误报为干净可重复发行。

4. 使用独立可信渠道公布的 SHA-256 校验目录与 ZIP（下面 hash、目录名须替换为实际回执）：

~~~bash
node scripts/verify-release.mjs --directory release/<release>/<bundle> --manifest-sha256 <trusted-manifest-sha256> --zip release/<release>/<bundle>.zip --zip-sha256 <trusted-zip-sha256>
~~~

SHA256SUMS.txt 与文件一起被替换时，单独的本地哈希一致不能鉴别发布者。它提供完整性，不替代 Authenticode/可信发布渠道。静态校验不会把 nativeApplicationTested 或 publisherAuthenticated 设为 true。

## 必须随包保留的离线资产

- Electron 全套 DLL、ICU、资源与 locale、Electron LICENSE 和 Chromium LICENSES.chromium.html。只在新建程序目录中删除 default_app.asar 并将 electron.exe 改名 Qidu.exe，不修改 node_modules。
- dist/main/index.cjs、preload/index.cjs 与 renderer 全目录（不发布 source map）；PDF renderer worker 及 cmaps、standard_fonts、wasm 完整集，组装时与依赖逐文件 hash 对比。
- main PDF 元数据路径仍动态导入 pdfjs-dist/legacy/build/pdf.mjs 及 worker；仅复制 dist 不够。
- 生产闭包从 package-lock v3 和已安装 manifests 核实，包含 pdfjs-dist、@napi-rs/canvas、canvas-win32-x64-msvc 的 skia 原生模块与 icudtl.dat、citeproc，以及所需传递/peer/optional 依赖。排除 Electron npm 下载器和开发工具，不把平台不匹配的可选包当作遗漏。
- CSL APA7、IEEE、GB/T 7714—2015 与 en-US/zh-CN XML 在 main bundle 中，无运行时 fetch/样式磁盘读；仍要保留 citeproc 和 THIRD-PARTY-LICENSES.md。该文档含 CPAL/AGPL 许可与 XML CC-BY-SA 归属，不代表整个产品已完成最终许可选择及源码发布义务。公开发行前完成这项门禁，不能宣称所有组件为 MIT。

## 用户级安装、替换与卸载

普通、**非管理员** PowerShell 操作；脚本要求明确的本地绝对程序目标、外部可信 manifest hash，默认仅预览。不要把程序装入文献库、APPDATA、Windows/Program Files、profile 根目录或源包的子目录。建议目标为 $env:LOCALAPPDATA\Programs\Qidu。

先由独立可信渠道核对 ZIP；解压后，使用包内脚本校验。脚本本身也必须来自已核对的包，不执行不可信 ZIP 内脚本。

~~~powershell
$bundle = 'D:\Downloads\qidu-<version>-win32-x64-<label>'
$target = Join-Path $env:LOCALAPPDATA 'Programs\Qidu'
$hash = '<trusted-manifest-sha256>'
& (Join-Path $bundle 'Verify-Qidu.ps1') -Directory $bundle -ExpectedManifestSha256 $hash
& (Join-Path $bundle 'Install-Qidu.ps1') -Destination $target -ExpectedManifestSha256 $hash
& (Join-Path $bundle 'Install-Qidu.ps1') -Destination $target -ExpectedManifestSha256 $hash -Apply
& (Join-Path $target 'Qidu.exe')
~~~

系统策略阻止未签名脚本时，不修改机器/用户永久 ExecutionPolicy。维护者 fixture 仅使用单进程 -ExecutionPolicy Bypass；正式用户执行应遵守所在单位策略。该脚本方案不能伪称已通过 SmartScreen/企业安全策略。

升级：先在旧应用中把文献库备份到独立目录，再退出所有相关 Qidu/Electron 进程；用新解压包的可信 hash 预览并添加 -Replace -Apply。安装器校验原程序目录、拒绝非栖读/被修改目录、拒绝版本降级，先复制校验到同卷 sibling staging，再重命名替换；保留 .qidu-previous-<GUID> 旧程序目录供诊断，不删库。失败不会为了“修复”而清空库或强制关闭进程。

~~~powershell
& (Join-Path $bundle 'Install-Qidu.ps1') -Destination $target -ExpectedManifestSha256 $hash -Replace
& (Join-Path $bundle 'Install-Qidu.ps1') -Destination $target -ExpectedManifestSha256 $hash -Replace -Apply
& (Join-Path $bundle 'Uninstall-Qidu.ps1') -Destination $target -ExpectedManifestSha256 $hash
& (Join-Path $bundle 'Uninstall-Qidu.ps1') -Destination $target -ExpectedManifestSha256 $hash -Apply
~~~

卸载只删除当前目标 manifest 中逐文件 hash 校验过的程序文件，再删除空目录。发现额外文件/链接/改动即拒绝，不递归删除用户库。hash 必须匹配当前目标版本；不要使用新版本 hash 卸载旧目标。执行卸载用保留的解压包脚本，便于删除程序目录本身。

当前应用数据库有 schema 版本门禁和事务迁移；不能把保留旧程序当作数据降级保证。**自动 pre-restore 备份不等于自动 pre-upgrade 备份**。程序升级前由用户显式完成备份；更高 schema 经新应用打开后，旧程序可能拒绝降级。没有在线自动更新。

## 分层验收与证据

| 门禁 | 可证明的内容 | 不可替代的后续检查 |
| --- | --- | --- |
| Node helper + Windows PS fixture | 路径/链接/秘密拒绝、生产闭包、逐文件哈希、ZIP 解压字节；隔离程序目标预览→安装→替换→降级拒绝→卸载，隔离 library.sqlite 哨兵不变 | 不是安装真实 EXE、真实库或原生 UI |
| 独立新目录组装 + ZIP 解压后校验 | 已消费冻结 build，完整离线依赖与工件未缺失/被改动 | 不证明程序能启动、签名、SmartScreen |
| 显式原生发布 smoke | 未改原始安装脚本安装真实包 → 已安装 EXE 离线 PDF/CSL/笔记标注/备份恢复 → 正常退出 → 同一实际版本替换 → 同库重启 → 卸载并逐文件核对保库；关键依赖解析落在包内 | 不等于 OS 断网、所有 PDF 兼容性、不同实际版本升级、Windows 干净机或真实用户安装 |
| 干净 Windows VM/实体机安装 | 真正从 ZIP 安装、替换旧版本、用户数据保持、卸载与重启；无开发 Node/npm/PATH 的离线运行 | 必须人工/CI 留证并记录系统版本 |
| 许可 + 签名 | 所选许可及源码/归属义务；发布者证书、时间戳与签名验证 | 缺任一项不得宣称已签名正式发行 |

显式原生 smoke 入口（仅经主集成者允许，正常 helper 测试不会执行）：

~~~bash
node scripts/verify-release-app.mjs --directory release/<release>/<bundle> --manifest-sha256 <trusted-manifest-sha256> --run-native-app
~~~

该入口在系统临时目录下创建全新 `qidu-release-smoke-*/source`、`program`、`profile`、`reports`；先校验真实包副本，再直接调用其中未修改的 Verify/Install/Uninstall PowerShell 原始文件。不绕过目标/哈希/停进程防护，不传开发项目路径，不读取真实库，清空 NODE_PATH/NODE_OPTIONS。流程是实际包安装 → 启动已安装 EXE → 正常退出 → 同一真实版本显式 -Replace → 同一目标与 profile 重启验证 → 正常退出 → 卸载。替换前后、卸载前后比较关闭的隔离库全文件 SHA；另核对备份和原文，保留 previous program 供回滚。需要非提权 Windows PowerShell 会话；目标始终在本次全新隔离临时目录（避免工作区低完整性 ACL 干扰 Chromium 沙箱）。

它覆盖三页自生成 PDF、main 本地元数据和原生 canvas、renderer 文本层、原文 SHA 与字节、笔记/坐标标注/页码、三种本地 CSL、BibTeX、备份恢复、退出重启、程序文件不变。main fetch 和 Chromium HTTP(S) 在测试中拒绝，并记录零请求；这属于可控离线，不伪称操作系统防火墙/物理断网验收。复杂字体/扫描件/密码/大型 PDF 需追加独立样本。

测试保留 fixture、两次启动截图、各个安装命令的退出码/stdout/stderr、库 SHA 清单与 result.json 供复核，不自动删隔离库。完整成功后才报告 nativeApplicationTested/installerTested/sameVersionReplacementTested/uninstallTested:true；断言或退出码失败保存失败回执，脚本存在不是通过。同版本替换不是不同版本升级，不伪造 version/manifest；differentVersionUpgradeTested、cleanMachineTested、signed、publisherAuthenticated 保持 false。不同实际版本升级、签名、干净机/SmartScreen 和用户安装验证仍需另行执行；helper fixture 不能代替实际包验收。发布工作不代表 ROADMAP 全部 P2 完成。
