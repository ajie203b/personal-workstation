# Kairos 工作区安全清理脚本
# 用法（仓库根目录，PowerShell 7）：
#   pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\clean-workspace.ps1
#   pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\clean-workspace.ps1 -Deep
#   pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\clean-workspace.ps1 -DryRun
#
# 安全红线（绝不删除）：
#   - android/app/workstation.keystore、android/keystore.properties、android/local.properties
#   - extensions/private-tools/（独立私有工具扩展子模块）
#   - Kairos/（本机已安装桌面应用）、node_modules/、任何受 git 跟踪的源码文件
[CmdletBinding()]
param(
    [ValidateRange(1, 20)][int]$KeepVersions = 2,
    [ValidateRange(1, 50)][int]$KeepLogs = 10,
    [switch]$Deep,
    [switch]$DryRun,
    [switch]$Json
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Get-PathBytes([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return 0L }
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer) {
        $sum = (Get-ChildItem -LiteralPath $Path -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
        return [long]($sum ?? 0)
    }
    return [long]$item.Length
}

function Remove-SafeTarget([string]$FullPath, [string]$Label) {
    if (-not (Test-Path -LiteralPath $FullPath)) { return }
    $bytes = Get-PathBytes $FullPath
    if (-not $DryRun) {
        Remove-Item -LiteralPath $FullPath -Recurse -Force
    }
    $script:freedBytes += $bytes
    $script:removedCount++
    $script:details.Add([ordered]@{ path = $Label; mb = [math]::Round($bytes / 1MB, 2) })
}

$script:freedBytes = 0L
$script:removedCount = 0
$script:details = [Collections.Generic.List[object]]::new()

# 1. 清理 apk/ 中超过保留数量的旧版本产物与旧日志（保留最近 KeepVersions 个版本）
$apkDir = Join-Path $Root 'apk'
if (Test-Path -LiteralPath $apkDir) {
    $currentVersion = $null
    $pkgPath = Join-Path $Root 'package.json'
    if (Test-Path -LiteralPath $pkgPath) {
        try { $currentVersion = (Get-Content -LiteralPath $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch {}
    }

    $versionRegex = '^(?:personal-workstation-v|Kairos_|release-v|updater-v)(\d+\.\d+\.\d+)(?:\.apk|_x64-setup(?:-private|-public)?\.exe|\.json)?$'
    $items = @(Get-ChildItem -LiteralPath $apkDir -Force | Where-Object {
        $_.Name -notin @('logs', '.release.lock') -and $_.Name -notlike 'release-tests-*'
    })
    $versions = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    if ($currentVersion -and $currentVersion -match '^\d+\.\d+\.\d+$') { [void]$versions.Add($currentVersion) }
    foreach ($item in $items) {
        $m = [regex]::Match($item.Name, $versionRegex)
        if ($m.Success) { [void]$versions.Add($m.Groups[1].Value) }
    }
    $keepSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $sortedVersions = @($versions | Sort-Object { [version]$_ } -Descending | Select-Object -First $KeepVersions)
    foreach ($v in $sortedVersions) { [void]$keepSet.Add($v) }
    if ($currentVersion) { [void]$keepSet.Add($currentVersion) }

    foreach ($item in $items) {
        $m = [regex]::Match($item.Name, $versionRegex)
        if ($m.Success -and -not $keepSet.Contains($m.Groups[1].Value)) {
            Remove-SafeTarget $item.FullName "apk/$($item.Name)"
        }
    }

    $logsDir = Join-Path $apkDir 'logs'
    if (Test-Path -LiteralPath $logsDir) {
        $oldLogs = @(Get-ChildItem -LiteralPath $logsDir -Filter '*.log' -File |
            Sort-Object LastWriteTime -Descending | Select-Object -Skip $KeepLogs)
        foreach ($log in $oldLogs) {
            Remove-SafeTarget $log.FullName "apk/logs/$($log.Name)"
        }
    }
}

# 2. 清理可重建的构建缓存与已知临时废文件（严格白名单）
$standardTargets = @(
    'android/app/build',
    'android/.gradle',
    'android/build',
    'android/gradle-build.log',
    'gradle-build.log',
    '.codex-remote-attachments',
    '.site-deploy',
    'dev-dist',
    'testdata-sample.mobile',
    'testdata-sample.docs',
    'testdata-sample.publish.mjs',
    'test-e2e.mjs',
    'nlp-test.cjs'
)
foreach ($rel in $standardTargets) {
    Remove-SafeTarget (Join-Path $Root $rel) $rel
}

# 3. 深度模式：额外清理 dist/、Capacitor 同步副本、src-tauri/target/ 并压缩 .git
if ($Deep) {
    foreach ($rel in @('dist', 'android/app/src/main/assets/public', 'src-tauri/target')) {
        Remove-SafeTarget (Join-Path $Root $rel) $rel
    }
    if (-not $DryRun -and (Get-Command git -ErrorAction SilentlyContinue)) {
        $gitBefore = Get-PathBytes (Join-Path $Root '.git')
        & git gc --prune=now --quiet 2>$null
        $gitAfter = Get-PathBytes (Join-Path $Root '.git')
        if ($gitBefore -gt $gitAfter) {
            $saved = $gitBefore - $gitAfter
            $script:freedBytes += $saved
            $script:details.Add([ordered]@{ path = '.git (gc)'; mb = [math]::Round($saved / 1MB, 2) })
        }
        $privateGit = Join-Path $Root 'extensions/private-tools/.git'
        if (Test-Path -LiteralPath $privateGit) {
            & git -C (Join-Path $Root 'extensions/private-tools') gc --prune=now --quiet 2>$null
        }
    }
}

$freedMB = [math]::Round($script:freedBytes / 1MB, 2)
if ($Json) {
    [ordered]@{
        ok       = $true
        mode     = 'clean'
        deep     = [bool]$Deep
        dryRun   = [bool]$DryRun
        removed  = $script:removedCount
        freedMB  = $freedMB
        keptApk  = $KeepVersions
        keptLogs = $KeepLogs
    } | ConvertTo-Json -Compress
} else {
    $prefix = if ($DryRun) { '[DryRun] 预计清理' } else { '清理完成' }
    Write-Host "$prefix：共处理 $($script:removedCount) 项，释放 $freedMB MB（apk 保留最近 $KeepVersions 个版本，日志保留最近 $KeepLogs 份）。" -ForegroundColor Green
    if ($script:details.Count -gt 0) {
        $script:details | Where-Object { $_.mb -ge 0.1 } | ForEach-Object {
            Write-Host ("  - {0}: {1:N2} MB" -f $_.path, $_.mb)
        }
    }
}
