import { QIDU_VERSION_PATTERN, REQUIRED_FILES } from './package-release-lib.mjs';

// ASCII-only PowerShell sources work in Windows PowerShell 5.1 without a UTF-8 BOM.
export const powershellScripts = {
'Qidu.Release.ps1': String.raw`Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
function ConvertTo-QiduSemVer([string]$Value) {
  if ($Value -cnotmatch '${QIDU_VERSION_PATTERN.source}') { throw ('Unsupported Qidu version: ' + $Value) }
  $separator = $Value.IndexOf('-'); $core = $Value; $prerelease = @()
  if ($separator -ge 0) { $core = $Value.Substring(0, $separator); $prerelease = @($Value.Substring($separator + 1).Split('.')) }
  return [PSCustomObject]@{ Core = @($core.Split('.')); Prerelease = $prerelease }
}
function Compare-QiduNumericIdentifier([string]$Left, [string]$Right) {
  # Decimal string comparison avoids Int32/[version] limits and precision loss.
  if ($Left.Length -lt $Right.Length) { return -1 }; if ($Left.Length -gt $Right.Length) { return 1 }
  return [Math]::Sign([string]::CompareOrdinal($Left, $Right))
}
function Compare-QiduSemVer([string]$Left, [string]$Right) {
  $a = ConvertTo-QiduSemVer $Left; $b = ConvertTo-QiduSemVer $Right
  for ($index = 0; $index -lt 3; $index++) {
    $order = Compare-QiduNumericIdentifier $a.Core[$index] $b.Core[$index]
    if ($order -ne 0) { return $order }
  }
  if ($a.Prerelease.Count -eq 0 -and $b.Prerelease.Count -eq 0) { return 0 }
  if ($a.Prerelease.Count -eq 0) { return 1 }; if ($b.Prerelease.Count -eq 0) { return -1 }
  for ($index = 0; $index -lt [Math]::Min($a.Prerelease.Count, $b.Prerelease.Count); $index++) {
    $leftPart = $a.Prerelease[$index]; $rightPart = $b.Prerelease[$index]
    $leftNumeric = $leftPart -cmatch '^[0-9]+$'; $rightNumeric = $rightPart -cmatch '^[0-9]+$'
    if ($leftNumeric -and $rightNumeric) { $order = Compare-QiduNumericIdentifier $leftPart $rightPart }
    elseif ($leftNumeric) { $order = -1 }
    elseif ($rightNumeric) { $order = 1 }
    else { $order = [Math]::Sign([string]::CompareOrdinal($leftPart, $rightPart)) }
    if ($order -ne 0) { return $order }
  }
  return [Math]::Sign($a.Prerelease.Count - $b.Prerelease.Count)
}
function Get-QiduFullPath([string]$Value) {
  if (-not $Value -or $Value -notmatch '^[A-Za-z]:[\\/]') { throw 'An explicit absolute local drive path is required.' }
  return [IO.Path]::GetFullPath($Value).TrimEnd([char]'\', [char]'/')
}
function Test-QiduInside([string]$Child, [string]$Parent) {
  return $Child.Equals($Parent, [StringComparison]::OrdinalIgnoreCase) -or $Child.StartsWith($Parent + '\', [StringComparison]::OrdinalIgnoreCase)
}
function Assert-QiduNoLinks([string]$Path) {
  $current = [IO.Path]::GetFullPath($Path)
  while ($current) {
    if (Test-Path -LiteralPath $current) {
      $item = Get-Item -LiteralPath $current -Force
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw ('Links/junctions are forbidden: ' + $current) }
    }
    $parent = [IO.Path]::GetDirectoryName($current)
    if ($parent -eq $current) { break }; $current = $parent
  }
}
function Get-QiduFiles([string]$Root) {
  Assert-QiduNoLinks $Root
  $stack = New-Object 'System.Collections.Generic.Stack[string]'; $stack.Push($Root)
  while ($stack.Count -gt 0) {
    $folder = $stack.Pop()
    foreach ($item in Get-ChildItem -LiteralPath $folder -Force) {
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw ('Links/junctions are forbidden: ' + $item.FullName) }
      if ($item.PSIsContainer) { $stack.Push($item.FullName) } else { $item }
    }
  }
}
function Assert-QiduRelative([string]$Path) {
  if (-not $Path -or $Path.Length -gt 240 -or $Path.Contains('\') -or [IO.Path]::IsPathRooted($Path)) { throw 'Unsafe manifest path.' }
  foreach ($part in $Path.Split('/')) {
    if (-not $part -or $part -eq '.' -or $part -eq '..' -or $part -match '[\x00-\x1f<>:"|?*]' -or $part -match '[. ]$' -or $part -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$') { throw ('Unsafe manifest path: ' + $Path) }
  }
}
function Get-QiduSha256([string]$Path) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $stream = [IO.File]::OpenRead($Path)
    try { return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
    finally { $stream.Dispose() }
  } finally { $sha.Dispose() }
}
function Read-QiduRelease([string]$Root, [string]$ExpectedHash = '') {
  $Root = Get-QiduFullPath $Root; Assert-QiduNoLinks $Root
  $manifestPath = Join-Path $Root 'release-manifest.json'
  if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw 'Qidu release manifest is missing; refusing non-Qidu directory.' }
  $hash = Get-QiduSha256 $manifestPath
  if ($ExpectedHash -and $hash -ne $ExpectedHash.ToLowerInvariant()) { throw 'Release manifest SHA-256 mismatch.' }
  $m = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($m.format -ne 'qidu-release' -or $m.formatVersion -ne 1 -or $m.application.name -ne 'qidu' -or $m.application.executable -ne 'Qidu.exe' -or $m.application.entry -ne 'resources/app/dist/main/index.cjs' -or $m.application.dataIdentity -ne 'qidu' -or $m.runtime.platform -ne 'win32' -or $m.runtime.arch -ne 'x64' -or $m.application.version -cnotmatch '${QIDU_VERSION_PATTERN.source}') { throw 'Not a supported Qidu Windows release.' }
  $expected = @{}
  foreach ($file in $m.files) {
    Assert-QiduRelative $file.path
    if ($expected.ContainsKey($file.path) -or $file.path -eq 'release-manifest.json' -or $file.sha256 -notmatch '^[a-f0-9]{64}$' -or $file.size -lt 0 -or $file.path -match '(^|/)(\.env(\..*)?|\.npmrc|[^/]*\.(sqlite(-[^/]*)?|db|pem|key))$') { throw 'Malformed release manifest entry.' }
    $expected[$file.path] = $file
  }
  if ($expected.Count -lt 1 -or $expected.Count -gt 20000) { throw 'Invalid release inventory size.' }
  foreach ($required in @(${REQUIRED_FILES.map(path => "'" + path + "'").join(', ')})) {
    if (-not $expected.ContainsKey($required) -or $expected[$required].size -le 0) { throw ('Missing or empty required file: ' + $required) }
  }
  $actual = @(Get-QiduFiles $Root | Where-Object { $_.FullName -ne $manifestPath })
  if ($actual.Count -ne $expected.Count) { throw 'Unexpected or missing files; refusing modified application directory.' }
  foreach ($file in $actual) {
    $key = $file.FullName.Substring($Root.Length + 1).Replace('\', '/')
    if (-not $expected.ContainsKey($key)) { throw ('Unexpected file: ' + $key) }
    $entry = $expected[$key]
    if ($key -cne $entry.path -or $file.Length -ne $entry.size -or (Get-QiduSha256 $file.FullName) -ne $entry.sha256) { throw ('Release file integrity mismatch: ' + $key) }
  }
  $app = Get-Content -LiteralPath (Join-Path $Root 'resources/app/package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($app.name -ne 'qidu' -or $app.version -ne $m.application.version -or $app.main -ne 'dist/main/index.cjs' -or $app.PSObject.Properties.Name -contains 'productName') { throw 'Runtime application identity mismatch.' }
  return [PSCustomObject]@{ Root = $Root; Manifest = $m; ManifestSha256 = $hash; FileCount = $actual.Count }
}
function Assert-QiduTarget([string]$Destination, [string]$Source = '') {
  $target = Get-QiduFullPath $Destination; Assert-QiduNoLinks $target
  if ($target.Length -lt 6) { throw 'Drive root is not an application target.' }
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run this user-level installer without elevation.' }
  foreach ($systemRoot in @($env:WINDIR, $env:ProgramFiles, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'), $env:APPDATA)) {
    if ($systemRoot -and (Test-QiduInside $target (Get-QiduFullPath $systemRoot))) { throw 'System and roaming data directories are not installation targets.' }
  }
  foreach ($dataRoot in @($env:USERPROFILE, $env:LOCALAPPDATA, $env:QIDU_DATA_DIR)) {
    if ($dataRoot) {
      $full = Get-QiduFullPath $dataRoot
      if ($target.Equals($full, [StringComparison]::OrdinalIgnoreCase) -or (Test-QiduInside $full $target)) { throw 'An installation must not contain a user profile/data root.' }
    }
  }
  if ($env:QIDU_DATA_DIR -and (Test-QiduInside $target (Get-QiduFullPath $env:QIDU_DATA_DIR))) { throw 'Do not install inside QIDU_DATA_DIR.' }
  if ($Source -and ((Test-QiduInside $target $Source) -or (Test-QiduInside $Source $target))) { throw 'Source and destination must be separate, non-nested directories.' }
  return $target
}
function Assert-QiduStopped([string]$Root) {
  foreach ($process in @(Get-CimInstance Win32_Process -Filter "Name = 'Qidu.exe' OR Name = 'electron.exe'")) {
    if (-not $process.ExecutablePath -and $process.Name -eq 'Qidu.exe') { throw 'Cannot inspect a running Qidu process; close it first.' }
    if ($process.ExecutablePath -and (Test-QiduInside ([IO.Path]::GetFullPath($process.ExecutablePath)) $Root)) { throw 'Qidu is running from the destination; close it first.' }
  }
  $exe = Join-Path $Root 'Qidu.exe'
  if (Test-Path -LiteralPath $exe) {
    $handle = [IO.File]::Open($exe, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None); $handle.Dispose()
  }
}
`,
'Verify-Qidu.ps1': String.raw`[CmdletBinding()]
param([string]$Directory = $PSScriptRoot, [string]$ExpectedManifestSha256 = '')
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Qidu.Release.ps1')
$result = Read-QiduRelease $Directory $ExpectedManifestSha256
[PSCustomObject]@{ Passed = $true; Directory = $result.Root; Version = $result.Manifest.application.version; Files = $result.FileCount; ManifestSha256 = $result.ManifestSha256 } | ConvertTo-Json
`,
'Install-Qidu.ps1': String.raw`[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$Destination, [Parameter(Mandatory = $true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedManifestSha256, [switch]$Replace, [switch]$CreateShortcut, [switch]$Apply)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Qidu.Release.ps1')
$source = Read-QiduRelease $PSScriptRoot $ExpectedManifestSha256
$target = Assert-QiduTarget $Destination $source.Root
$old = $null; $empty = $false
if (Test-Path -LiteralPath $target) {
  if (-not (Test-Path -LiteralPath $target -PathType Container)) { throw 'Destination must be a directory.' }
  if (@(Get-ChildItem -LiteralPath $target -Force).Count -gt 0) {
    $old = Read-QiduRelease $target
    if (-not $Replace) { throw 'Existing Qidu installation requires explicit -Replace.' }
    if ((Compare-QiduSemVer $source.Manifest.application.version $old.Manifest.application.version) -lt 0) { throw 'Application downgrade refused; restore data using a compatible version.' }
  } else { $empty = $true }
  Assert-QiduStopped $target
}
if (-not $Apply) { [PSCustomObject]@{ Preview = $true; Source = $source.Root; Destination = $target; Replace = [bool]$old; CreateShortcut = [bool]$CreateShortcut; Version = $source.Manifest.application.version; UserData = 'unchanged' } | ConvertTo-Json; return }
$parent = [IO.Path]::GetDirectoryName($target); [IO.Directory]::CreateDirectory($parent) | Out-Null
$id = [Guid]::NewGuid().ToString('N'); $stage = Join-Path $parent ('.qidu-stage-' + $id); $rollback = Join-Path $parent ('.qidu-previous-' + $id)
[IO.Directory]::CreateDirectory($stage) | Out-Null
foreach ($entry in $source.Manifest.files) {
  $from = Join-Path $source.Root $entry.path; $to = Join-Path $stage $entry.path
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to)) | Out-Null
  [IO.File]::Copy($from, $to, $false)
}
[IO.File]::Copy((Join-Path $source.Root 'release-manifest.json'), (Join-Path $stage 'release-manifest.json'), $false)
Read-QiduRelease $stage $source.ManifestSha256 | Out-Null
Assert-QiduNoLinks $target; Assert-QiduStopped $target
if ($old) { Read-QiduRelease $target $old.ManifestSha256 | Out-Null; [IO.Directory]::Move($target, $rollback) }
elseif ($empty) { [IO.Directory]::Delete($target, $false) }
elseif (Test-Path -LiteralPath $target) { throw 'Destination appeared during installation; refusing overwrite.' }
try { [IO.Directory]::Move($stage, $target) }
catch { if ($old -and -not (Test-Path -LiteralPath $target)) { [IO.Directory]::Move($rollback, $target) }; throw }
$result = Read-QiduRelease $target $source.ManifestSha256
$shortcutPath = $null
if ($CreateShortcut -and $env:APPDATA) {
  $programsDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
  if (Test-Path -LiteralPath $programsDir -PathType Container) {
    $lnk = Join-Path $programsDir 'Qidu.lnk'
    $icon = Join-Path $target 'resources\app\dist\assets\icons\qidu-icon.ico'
    $shell = New-Object -ComObject WScript.Shell
    $sc = $shell.CreateShortcut($lnk)
    $sc.TargetPath = Join-Path $target 'Qidu.exe'
    $sc.WorkingDirectory = $target
    if (Test-Path -LiteralPath $icon -PathType Leaf) { $sc.IconLocation = $icon + ',0' }
    $sc.Description = 'Qidu Local Academic PDF Reader'
    $sc.Save()
    $shortcutPath = $lnk
  }
}
[PSCustomObject]@{ Installed = $true; Destination = $target; Version = $result.Manifest.application.version; PreviousProgram = $(if ($old) { $rollback } else { $null }); Shortcut = $shortcutPath; UserData = 'unchanged'; Signed = $false; AutoUpdate = $false } | ConvertTo-Json
`,
'Uninstall-Qidu.ps1': String.raw`[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$Destination, [Parameter(Mandatory = $true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedManifestSha256, [switch]$RemoveShortcut, [switch]$Apply)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Qidu.Release.ps1')
$target = Assert-QiduTarget $Destination
$release = Read-QiduRelease $target $ExpectedManifestSha256
Assert-QiduStopped $target
if (-not $Apply) { [PSCustomObject]@{ Preview = $true; Destination = $target; Files = $release.FileCount; RemoveShortcut = [bool]$RemoveShortcut; UserData = 'unchanged' } | ConvertTo-Json; return }
# Remove only hash-verified program files; never recurse into a library/profile.
Read-QiduRelease $target $release.ManifestSha256 | Out-Null
foreach ($entry in $release.Manifest.files) { Assert-QiduNoLinks (Join-Path $target $entry.path); [IO.File]::Delete((Join-Path $target $entry.path)) }
[IO.File]::Delete((Join-Path $target 'release-manifest.json'))
$directories = New-Object 'System.Collections.Generic.List[string]'; $stack = New-Object 'System.Collections.Generic.Stack[string]'; $stack.Push($target)
while ($stack.Count -gt 0) {
  $folder = $stack.Pop(); $directories.Add($folder)
  foreach ($item in Get-ChildItem -LiteralPath $folder -Force) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint -or -not $item.PSIsContainer) { throw 'Destination changed during uninstall; refusing recursive deletion.' }
    $stack.Push($item.FullName)
  }
}
foreach ($folder in ($directories | Sort-Object Length -Descending)) { [IO.Directory]::Delete($folder, $false) }
$shortcutRemoved = $false
if ($RemoveShortcut -and $env:APPDATA) {
  $lnk = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Qidu.lnk'
  if (Test-Path -LiteralPath $lnk -PathType Leaf) {
    $shell = New-Object -ComObject WScript.Shell
    $sc = $shell.CreateShortcut($lnk)
    if ($sc.TargetPath -and $sc.TargetPath.Equals((Join-Path $target 'Qidu.exe'), [StringComparison]::OrdinalIgnoreCase)) {
      [IO.File]::Delete($lnk)
      $shortcutRemoved = $true
    }
  }
}
[PSCustomObject]@{ Uninstalled = $true; Destination = $target; ShortcutRemoved = $shortcutRemoved; UserData = 'unchanged' } | ConvertTo-Json
`
};
