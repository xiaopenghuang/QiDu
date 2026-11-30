; Qidu (栖读) Windows x64 Inno Setup 6 Installer Script
; Invoked via scripts/package-setup-inno.mjs with /DAppVersion, /DSourceDir, /DIconPath, /DOutputDir, /DOutputBaseFilename

#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif

[Setup]
AppId={{A7E4C9D2-5B1F-4C8E-9E3A-1D8F7B2E6A91}
AppName=栖读 (Qidu)
AppVersion={#AppVersion}
AppVerName=栖读 (Qidu) {#AppVersion}
AppPublisher=Qidu
DefaultDirName={autopf}\Qidu
DefaultGroupName=栖读 (Qidu)
UsePreviousAppDir=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename={#OutputBaseFilename}
SetupIconFile={#IconPath}
UninstallDisplayIcon={app}\resources\app\dist\assets\icons\qidu-icon.ico
UninstallDisplayName=栖读 (Qidu)
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
DisableWelcomePage=no
CloseApplications=yes
RestartApplications=no
AllowNoIcons=yes

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Default.isl"

[Messages]
SetupWindowTitle=安装 - %1
SetupAppTitle=安装 - 栖读
UninstallAppTitle=卸载 - 栖读
UninstallAppFullTitle=卸载 栖读 (Qidu)
ButtonNext=下一步(&N) >
ButtonBack=< 上一步(&B)
ButtonInstall=立即安装(&I)
ButtonFinish=完成(&F)
ButtonCancel=取消
ButtonBrowse=浏览(&R)...
ButtonYes=是(&Y)
ButtonNo=否(&N)
ButtonOK=确定
WelcomeLabel1=欢迎使用 [name] 安装向导
WelcomeLabel2=即将把 [name/ver] 安装到你的电脑中。%n%n安装目录可自由选择任意非系统盘；文献库与笔记数据可在安装后于「设置 → 存储与备份」自由指定位置。%n%n建议先关闭正在运行的栖读，然后点击「下一步」继续。
WizardSelectDir=选择安装目录
SelectDirDesc=你想将 [name] 安装到哪个文件夹？
SelectDirLabel3=安装程序将把 [name] 安装到以下文件夹中。
SelectDirBrowseLabel=点击「下一步」继续；如需更换到 D/E/G 等其他磁盘，请点击「浏览」。
DiskSpaceGBLabel=至少需要 [gb] GB 可用磁盘空间。
DiskSpaceMBLabel=至少需要 [mb] MB 可用磁盘空间。
WizardSelectTasks=选择附加任务
SelectTasksDesc=需要执行哪些附加操作？
SelectTasksLabel2=勾选你希望在安装 [name] 时执行的附加任务，然后点击「下一步」。
WizardReady=准备安装
ReadyLabel1=安装程序已准备好将 [name] 安装到你的电脑中。
ReadyLabel2a=点击「立即安装」开始安装，或点击「上一步」修改安装设置。
WizardInstalling=正在安装
InstallingLabel=正在解压并安装 [name] 到你的电脑，请稍候…
FinishedHeadingLabel=已完成 [name] 安装
FinishedLabelNoIcons=安装程序已成功将 [name] 安装到你的电脑中。
FinishedLabel=安装程序已成功将 [name] 安装到你的电脑中。你可以通过桌面或开始菜单快捷方式启动它。
ClickFinish=点击「完成」退出安装向导。
ConfirmUninstall=确定要彻底卸载 %1 吗？%n%n提示：仅移除程序文件与快捷方式，绝对不会删除你的本地文献库、PDF 原文与批注数据。
UninstalledAll=%1 已成功从你的电脑中卸载（本地文献库已完整保留）。

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式（栖读）"; GroupDescription: "快捷方式："

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\栖读\栖读"; Filename: "{app}\Qidu.exe"; WorkingDir: "{app}"; IconFilename: "{app}\resources\app\dist\assets\icons\qidu-icon.ico"
Name: "{autoprograms}\栖读\卸载栖读"; Filename: "{uninstallexe}"; IconFilename: "{app}\resources\app\dist\assets\icons\qidu-icon.ico"
Name: "{autodesktop}\栖读"; Filename: "{app}\Qidu.exe"; WorkingDir: "{app}"; IconFilename: "{app}\resources\app\dist\assets\icons\qidu-icon.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\Qidu.exe"; Description: "立即启动 栖读 (Qidu)"; Flags: nowait postinstall skipifsilent
