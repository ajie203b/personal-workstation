# Offline integration tests: execute the real release script, replacing external tools/network only.
$ErrorActionPreference = 'Stop'
$source = Get-Content (Join-Path $PSScriptRoot 'release.ps1') -Raw
$originalLocation = Get-Location
$previousTestState = Get-Variable -Name ReleaseTest -Scope Global -ErrorAction SilentlyContinue
$savedEnv = @{}
foreach ($name in @('LOCALAPPDATA', 'JAVA_HOME', 'ANDROID_HOME', 'TEMP', 'Path', 'CARGO_TARGET_DIR', 'TAURI_SIGNING_PRIVATE_KEY_PATH', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD')) {
    $savedEnv[$name] = [Environment]::GetEnvironmentVariable($name)
}
$suiteId = [guid]::NewGuid().ToString('N')
$testRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../apk'))
New-Item -ItemType Directory -Force $testRoot | Out-Null
$suiteRoot = Join-Path $testRoot "release-tests-$suiteId 中文 user's path"
New-Item -ItemType Directory $suiteRoot | Out-Null
Set-Content (Join-Path $suiteRoot '.test-owner') $suiteId
$remotes = @{}
$mainPush = "git push origin $('a' * 40):refs/heads/main"

function script:git {
    $global:LASTEXITCODE = 0
    $command = $args -join ' '
    $global:ReleaseTest.events.Add("git $command")
    if ($global:ReleaseTest.options.GitTlsEof -and
        ($command -like 'ls-remote --tags *' -or "git $command" -eq $mainPush) -and
        @($global:ReleaseTest.events -eq "git $command").Count -eq 1) {
        'fatal: TLS connect error: error:0A000126:SSL routines::unexpected eof while reading'
        $global:LASTEXITCODE = 128
        return
    }
    switch -Wildcard ($command) {
        'status --porcelain' { return }
        'checkout main' { return }
        'pull*' {
            if ($global:ReleaseTest.options.Diverged) { 'fatal: Not possible to fast-forward, aborting.'; $global:LASTEXITCODE = 128 }
            return
        }
        'rebase FETCH_HEAD' {
            if (-not $global:ReleaseTest.options.RebaseSucceeds) { 'CONFLICT (content): Merge conflict'; $global:LASTEXITCODE = 1 }
            return
        }
        'rebase --abort' { return }
        'ls-files -- *' {
            if ($global:ReleaseTest.options.TrackedPrivateLeak) { 'src-tauri/capabilities/archive.json' }
            return
        }
        '--exec-path' { Join-Path $global:ReleaseTest.root 'git/mingw64/libexec/git-core'; return }
        'fetch origin refs/tags/*' { return }
        'fetch --tags*' {
            if ($global:ReleaseTest.options.HistoricalTagConflict) { $global:LASTEXITCODE = 1 }
            return
        }
        'tag --list *' { if ($global:ReleaseTest.remote.LocalTag) { 'v9.9.9' }; return }
        'ls-remote --tags origin refs/tags/*' {
            if ($global:ReleaseTest.options.RemoteTagMismatch) { "$('b' * 40) refs/tags/v9.9.9" }
            elseif ($global:ReleaseTest.options.AutoBump -and $command -like '*refs/tags/v9.9.8*') { 'abc123 refs/tags/v9.9.8' }
            elseif ($global:ReleaseTest.options.RemoteTagExists -and $command -like '*refs/tags/v9.9.9*') { 'abc123 refs/tags/v9.9.9' }
            elseif ($global:ReleaseTest.remote.RemoteTag) { "$($global:ReleaseTest.remote.RemoteTag) refs/tags/v9.9.9" }
            return
        }
        'log --no-merges --format=%s v9.9.8..HEAD' { 'fix: improve search'; return }
        'log --no-merges --format=%s v9.9.9..HEAD' { return }
        'add package.json package-lock.json android/app/build.gradle CHANGELOG.md' { return }
        'commit -m chore: prepare v9.9.9 release' { 'mock version commit'; return }
        'rev-parse HEAD' { if ($global:ReleaseTest.options.DifferentCommit) { 'b' * 40 } else { 'a' * 40 }; return }
        'rev-parse refs/tags/v9.9.9^{commit}' { $global:ReleaseTest.remote.LocalTag; return }
        'tag v9.9.9' { $global:ReleaseTest.remote.LocalTag = 'a' * 40; return }
        'push origin v9.9.9' { $global:ReleaseTest.remote.RemoteTag = 'a' * 40; return }
        "push origin $('a' * 40):refs/heads/main" {
            if ($global:ReleaseTest.options.MainPushFails) { $global:LASTEXITCODE = 7; 'main push rejected' }
            return
        }
        'rev-parse --abbrev-ref HEAD' { 'main'; return }
        'remote get-url origin' { 'https://github.com/ajie203b/personal-workstation.git'; return }
        default { throw "Unexpected git command: $command" }
    }
}
function script:npm {
    $global:LASTEXITCODE = 0
    $global:ReleaseTest.events.Add("npm $($args -join ' ')")
    'npm log marker'
    if ($global:ReleaseTest.options.OversizeAsset -and $args[0] -eq 'run') {
        "  - assets/plot.worker.js is 5.92 MB, and won't be precached."
        1..15 | ForEach-Object { "    at stack frame $_" }
        $global:LASTEXITCODE = 1
    }
    if ($global:ReleaseTest.options.AuditWarning) { '6 high severity vulnerabilities' }
}
function script:npx {
    $global:LASTEXITCODE = 0
    $command = $args -join ' '
    $global:ReleaseTest.events.Add("npx $command")
    if ($args.Count -ge 2 -and $args[0] -eq 'tauri' -and $args[1] -eq 'build') {
        if ($global:ReleaseTest.options.LocalTauriBuildFails) {
            'tauri build failed'
            $global:LASTEXITCODE = 1
            return
        }
        $nsisDir = Join-Path $env:CARGO_TARGET_DIR 'release/bundle/nsis'
        New-Item -ItemType Directory -Force $nsisDir | Out-Null
        $exeName = if ($global:ReleaseTest.options.WrongExeVersion) { 'Kairos_9.9.8_x64-setup.exe' } else { 'Kairos_9.9.9_x64-setup.exe' }
        Set-Content (Join-Path $nsisDir $exeName) 'local built exe'
    }
}
function script:cargo {
    $global:LASTEXITCODE = 0
    $global:ReleaseTest.events.Add("cargo $($args -join ' ')")
    if ($global:ReleaseTest.options.CargoTestFails) {
        'cargo test failed'
        $global:LASTEXITCODE = 1
    }
}
function script:node {
    if ($args[0] -like '*updater-signer.cjs') {
        $global:ReleaseTest.events.Add('local updater sign')
        if ($global:ReleaseTest.options.LocalSignFails) { $global:LASTEXITCODE = 1; return }
        Set-Content "$($args[2]).sig" 'local signature fixture'
        $global:LASTEXITCODE = 0
        return
    }
    if ($args[0] -ne 'scripts/verify-updater.mjs') { throw "Unexpected node command: $($args -join ' ')" }
    $global:ReleaseTest.events.Add('verify updater signature')
    $global:LASTEXITCODE = $(if ($global:ReleaseTest.options.InvalidUpdater) { 1 } else { 0 })
}
function script:Invoke-ReleaseTestGradle { $global:LASTEXITCODE = 0 }
function script:Invoke-ReleaseTestSigner {
    $global:LASTEXITCODE = 0
    'Signer #1 certificate SHA-256 digest: d32df3ec5a94487db404a700a8338fac6ca2edeae4a47dde4fee7728d038838f9'
}
function script:keytool {
    $global:LASTEXITCODE = 0
    'SHA256: D3:2D:F3:EC:5A:94:48:7D:B4:04:A7:00:A8:33:8F:AC:6C:A2:ED:AE:A4:7D:DE:4F:EE:77:28:9D:03:88:38:F9'
}
function script:Invoke-ReleaseTestBash {
    if (($args -join ' ') -ne './scripts/deploy-gh-pages.sh --fast') { throw 'Unexpected Pages invocation' }
    $global:ReleaseTest.events.Add('deploy pages')
    $global:LASTEXITCODE = $(if ($global:ReleaseTest.options.DeployFails) { 7 } else { 0 })
}
function script:Get-Command {
    [CmdletBinding()]
    param([string]$Name, [object]$CommandType)
    if ($Name -eq 'git' -and $CommandType -eq 'Application') {
        if ($global:ReleaseTest.options.GitShim) { return [pscustomobject]@{ Source = (Join-Path $global:ReleaseTest.root 'shims/cmd/git.exe') } }
        return [pscustomobject]@{ Source = (Join-Path $global:ReleaseTest.root 'git/cmd/git.exe') }
    }
    Microsoft.PowerShell.Core\Get-Command @PSBoundParameters
}
function Get-TestAssets {
    $assets = @('personal-workstation-v9.9.9.apk', 'Kairos_9.9.9_x64-setup.exe')
    if ($global:ReleaseTest.options.UpdaterEnabled) {
        if (-not $global:ReleaseTest.options.MissingUpdaterManifest) { $assets += 'latest.json' }
        if (-not $global:ReleaseTest.options.MissingUpdaterSignature) { $assets += 'Kairos_9.9.9_x64-setup.exe.sig' }
    }
    if ($global:ReleaseTest.options.MissingExe -or $global:ReleaseTest.remote.RunFailed) { $assets = @($assets | Where-Object { $_ -notlike '*.exe' }) }
    if ($global:ReleaseTest.options.MissingApk -and -not $global:ReleaseTest.remote.ApkRepaired) { $assets = @($assets | Where-Object { $_ -notlike '*.apk' }) }
    if ($global:ReleaseTest.options.WrongExeVersion) { $assets = @($assets | ForEach-Object { $_.Replace('Kairos_9.9.9', 'Kairos_9.9.8') }) }
    return $assets
}
function script:gh {
    $global:LASTEXITCODE = 0
    $argv = @($args)
    $command = $argv -join ' '
    $global:ReleaseTest.events.Add("gh $command")
    if ($global:ReleaseTest.options.AuthDenied -and $command -eq 'auth status') {
        $global:LASTEXITCODE = 1
        'HTTP 401: authentication failed'
        return
    }
    if (($global:ReleaseTest.options.TransientCommand -and $command -like $global:ReleaseTest.options.TransientCommand -and
            -not $global:ReleaseTest.transientFailed) -or
        ($global:ReleaseTest.options.PermanentCommand -and $command -like $global:ReleaseTest.options.PermanentCommand)) {
        if ($command -like 'run download *') {
            $destination = $argv[[array]::IndexOf($argv, '-D') + 1]
            New-Item -ItemType Directory -Force $destination | Out-Null
            Set-Content (Join-Path $destination 'Kairos_9.9.9_x64-setup.exe') 'partial download'
        }
        $global:ReleaseTest.transientFailed = $true
        $global:LASTEXITCODE = 1
        'net/http: TLS handshake timeout'
        return
    }
    switch -Wildcard ($command) {
        'auth status' { return }
        'api repos/{owner}/{repo}/pages --jq .html_url' { 'https://example.github.io/workstation/'; return }
        'api --paginate repos/{owner}/{repo}/releases*' {
            if ($global:ReleaseTest.remote.ReleaseExists) { 'v9.9.9' }; return
        }
        'api repos/{owner}/{repo}/releases/tags/v9.9.9' {
            $apkHash = (Get-FileHash (Join-Path $global:ReleaseTest.root 'apk/personal-workstation-v9.9.9.apk')).Hash.ToLowerInvariant()
            if ($global:ReleaseTest.options.WrongApkDigest) { $apkHash = '0' * 64 }
            @{ tag_name = 'v9.9.9'; draft = [bool]$global:ReleaseTest.options.Draft; html_url = 'https://example.test/release/v9.9.9'; assets = @(Get-TestAssets | ForEach-Object {
                $digest = $apkHash
                $localExe = Join-Path $global:ReleaseTest.root 'apk/Kairos_9.9.9_x64-setup.exe'
                $localSig = Join-Path $global:ReleaseTest.root 'apk/updater-v9.9.9/Kairos_9.9.9_x64-setup.exe.sig'
                $localManifest = Join-Path $global:ReleaseTest.root 'apk/updater-v9.9.9/latest.json'
                if ($_ -like '*.exe' -and (Test-Path $localExe)) { $digest = (Get-FileHash $localExe).Hash.ToLowerInvariant() }
                elseif ($_ -like '*.exe.sig' -and (Test-Path $localSig)) { $digest = (Get-FileHash $localSig).Hash.ToLowerInvariant() }
                elseif ($_ -eq 'latest.json' -and (Test-Path $localManifest)) { $digest = (Get-FileHash $localManifest).Hash.ToLowerInvariant() }
                @{ name = $_; digest = "sha256:$digest" }
            }) } | ConvertTo-Json -Depth 4 -Compress
            return
        }
        'release create *' {
            if ($global:ReleaseTest.options.CreateFails) { $global:LASTEXITCODE = 1; return }
            $global:ReleaseTest.remote.ReleaseExists = $true
            if ($global:ReleaseTest.options.CreateAckLost) { 'Post "https://example.test/?sig=fixture-secret": EOF'; $global:LASTEXITCODE = 1 }
            return
        }
        'release upload *' {
            if (-not $global:ReleaseTest.options.UploadDropped) { $global:ReleaseTest.remote.ApkRepaired = $true }
            if ($global:ReleaseTest.options.UploadDropped -or $global:ReleaseTest.options.UploadAckLost) {
                'wsasend: An existing connection was forcibly closed by the remote host.'; $global:LASTEXITCODE = 1
            }
            return
        }
        'release download *' {
            $destination = $argv[[array]::IndexOf($argv, '--dir') + 1]
            New-Item -ItemType Directory -Force $destination | Out-Null
            if ($command -like '*--pattern Kairos_*_x64-setup.exe*') {
                Set-Content (Join-Path $destination 'Kairos_9.9.9_x64-setup.exe') 'fake exe from release'
            } else {
                Set-Content (Join-Path $destination 'latest.json') '{}'
                Set-Content (Join-Path $destination 'Kairos_9.9.9_x64-setup.exe.sig') 'signature fixture'
            }
            return
        }
        'workflow run *' { return }
        'run list *' {
            $ref = if ($command -like '*workflow_dispatch*') { 'main' } else { 'v9.9.9' }
            $run = @{ databaseId = 123; createdAt = [datetime]::UtcNow.ToString('o'); headSha = ('a' * 40); headBranch = $ref }
            $unrelated = @{ databaseId = 456; createdAt = $run.createdAt; headSha = ('b' * 40); headBranch = $ref }
            ConvertTo-Json -InputObject @($unrelated, $run) -Compress
            return
        }
        'run view *' {
            @{ headSha = $(if ($global:ReleaseTest.options.WrongRunCommit) { 'c' * 40 } else { 'a' * 40 }); headBranch = 'v9.9.9'; attempt = $global:ReleaseTest.remote.Attempt;
                status = 'completed'; conclusion = $(if ($global:ReleaseTest.remote.RunFailed) { 'failure' } else { 'success' }) } |
                ConvertTo-Json -Compress
            return
        }
        'run rerun *' { $global:ReleaseTest.remote.RunFailed = $false; $global:ReleaseTest.remote.Attempt++; return }
        'run watch *' {
            if ($global:ReleaseTest.options.DesktopFails) { $global:ReleaseTest.remote.RunFailed = $true; $global:LASTEXITCODE = 1 }
            return
        }
        'run download *' {
            $destination = $argv[[array]::IndexOf($argv, '-D') + 1]
            New-Item -ItemType Directory -Force $destination | Out-Null
            Set-Content (Join-Path $destination 'Kairos_9.9.9_x64-setup.exe') 'fake exe'
            return
        }
        'release view *' {
            $assets = @(Get-TestAssets)
            if ($command.EndsWith('--jq .assets[].name')) { $assets; return }
            if ($command -like '*--json url --jq .url') { 'https://example.test/release/v9.9.9'; return }
            @{ tagName = 'v9.9.9'; url = 'https://example.test/release/v9.9.9'; assets = @($assets | ForEach-Object { @{ name = $_ } }) } |
                ConvertTo-Json -Depth 4 -Compress
            return
        }
        default { throw "Unexpected gh command: $command" }
    }
}
function script:Start-Sleep { param([int]$Seconds) }
function script:Invoke-RestMethod {
    param([uri]$Uri, [hashtable]$Headers, [int]$TimeoutSec)
    if ($Uri.AbsoluteUri -notlike 'https://example.github.io/workstation/version.json?*') { throw "Unexpected URL: $Uri" }
    if ($Headers['Cache-Control'] -ne 'no-cache' -or $TimeoutSec -le 0) { throw 'Expected uncached, bounded request' }
    $global:ReleaseTest.events.Add('read online version')
    $global:ReleaseTest.reads++
    if ($global:ReleaseTest.options.TransientReads -and $global:ReleaseTest.reads -eq 1) { throw 'Temporary network error' }
    $version = if ($global:ReleaseTest.options.Stale -or
        ($global:ReleaseTest.options.TransientReads -and $global:ReleaseTest.reads -eq 2)) { '9.9.8' } else { '9.9.9' }
    return @{ version = $version }
}

function Invoke-Scenario([string]$Name, [hashtable]$Options = @{}, [string[]]$Flags = @('-Publish', '-SkipPull'), [switch]$Reuse, [string]$CliMode) {
    $fixture = Join-Path $suiteRoot $Name
    if (-not $Reuse) {
    foreach ($directory in @('scripts', 'android/app/build/outputs/apk/release', 'local/jdk-21/bin',
        'sdk/build-tools/35.0.0', 'git/cmd', 'git/bin', 'tmp', 'dist')) {
        New-Item -ItemType Directory -Force (Join-Path $fixture $directory) | Out-Null
    }
    if ($Options.UpdaterEnabled) {
        New-Item -ItemType Directory -Force (Join-Path $fixture 'src-tauri') | Out-Null
        Set-Content (Join-Path $fixture 'src-tauri/tauri.conf.json') '{"plugins":{"updater":{"pubkey":"fixture-key"}}}'
    }
    if ($Options.TrackedPrivateLeak) {
        New-Item -ItemType Directory -Force (Join-Path $fixture 'src-tauri/capabilities') | Out-Null
        Set-Content (Join-Path $fixture 'src-tauri/capabilities/archive.json') '{}'
    }
    if ($Options.SeedOldApkArtifacts) {
        New-Item -ItemType Directory -Force (Join-Path $fixture 'apk/updater-v9.9.6') | Out-Null
        Set-Content (Join-Path $fixture 'apk/personal-workstation-v9.9.6.apk') 'old apk'
        Set-Content (Join-Path $fixture 'apk/Kairos_9.9.6_x64-setup.exe') 'old exe'
        Set-Content (Join-Path $fixture 'apk/release-v9.9.6.json') '{}'
        Set-Content (Join-Path $fixture 'apk/personal-workstation-v9.9.8.apk') 'prev apk'
    }
    Set-Content (Join-Path $fixture 'scripts/release.ps1') $source
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'release-cli.ps1') -Destination (Join-Path $fixture 'scripts')
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'prepare-release.ps1') -Destination (Join-Path $fixture 'scripts')
    Set-Content (Join-Path $fixture 'scripts/deploy-gh-pages.sh') '# mocked at process boundary'
    $version = if ($Options.AutoBump) { '9.9.8' } else { '9.9.9' }
    @{ version = $version } | ConvertTo-Json | Set-Content (Join-Path $fixture 'package.json')
    if (-not $Options.MissingLock) {
        $lockVersion = if ($Options.WrongLockVersion) { '9.9.8' } else { $version }
        $rootVersion = if ($Options.WrongLockRootVersion) { '9.9.8' } else { $version }
        @{ version = $lockVersion; packages = @{ '' = @{ version = $rootVersion } } } | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $fixture 'package-lock.json')
    }
    Set-Content (Join-Path $fixture 'android/app/build.gradle') "versionName `"$version`"`nversionCode 999"
    Set-Content (Join-Path $fixture 'CHANGELOG.md') "# 更新记录`n`n## v$version`n`nTest release."
    foreach ($file in @('local/jdk-21/bin/java.exe', 'sdk/build-tools/35.0.0/apksigner.bat', 'git/cmd/git.exe',
        'git/bin/bash.exe', 'android/app/build/outputs/apk/release/app-release.apk', 'dist/index.html')) {
        Set-Content (Join-Path $fixture $file) 'fixture'
    }
    $remotes[$Name] = @{ LocalTag = $null; RemoteTag = $null; ReleaseExists = $false; RunFailed = $false; Attempt = 1; ApkRepaired = $false }
    }
    $env:LOCALAPPDATA = Join-Path $fixture 'local'
    $env:ANDROID_HOME = Join-Path $fixture 'sdk'
    $env:TEMP = Join-Path $fixture 'tmp'
    $env:CARGO_TARGET_DIR = Join-Path $fixture 'target'
    if ($Options.UpdaterEnabled) {
        $keyDir = Join-Path $fixture 'keys'
        New-Item -ItemType Directory -Force $keyDir | Out-Null
        $keyPath = Join-Path $keyDir 'kairos.key'
        if ($Options.MissingLocalKey) {
            $env:TAURI_SIGNING_PRIVATE_KEY_PATH = Join-Path $keyDir 'missing.key'
            $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = 'fixture-password'
        } else {
            Set-Content $keyPath 'fixture-private-key'
            Set-Content "$keyPath.pub" $(if ($Options.PubkeyMismatch) { 'other-key' } else { 'fixture-key' })
            $env:TAURI_SIGNING_PRIVATE_KEY_PATH = $keyPath
            $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = 'fixture-password'
        }
    } else {
        Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PATH -ErrorAction SilentlyContinue
        Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
    }
    $global:ReleaseTest = @{ root = $fixture; options = $Options; remote = $remotes[$Name]; reads = 0; events = [Collections.Generic.List[string]]::new() }
    Set-Alias -Scope Script -Name '.\gradlew.bat' -Value Invoke-ReleaseTestGradle -Force
    Set-Alias -Scope Script -Name (Join-Path $fixture 'sdk/build-tools/35.0.0/apksigner.bat') -Value Invoke-ReleaseTestSigner -Force
    Set-Alias -Scope Script -Name (Join-Path $fixture 'git/bin/bash.exe') -Value Invoke-ReleaseTestBash -Force
    $messages = [Collections.Generic.List[string]]::new()
    $failure = $null
    try {
        # Switches must be splatted as parameters, rather than string arguments.
        $parameters = @{}
        foreach ($flag in $Flags) { $parameters[$flag.TrimStart('-')] = $true }
        if ($CliMode) {
            $cliArgs = @()
            if ($CliMode -ne 'default') { $cliArgs += $CliMode }
            $messages = @(& (Join-Path $fixture 'scripts/release-cli.ps1') @cliArgs *>&1)
            $code = $LASTEXITCODE
            if ($messages.Count -ne 1) { throw "Expected one JSON line, got $($messages.Count)" }
            $json = $messages[0] | ConvertFrom-Json
        } else {
            & (Join-Path $fixture 'scripts/release.ps1') @parameters 6>&1 |
                ForEach-Object { $messages.Add($_.ToString()) }
        }
    } catch { $failure = "$($_.Exception.Message) at $($_.ScriptStackTrace)" }
    $logFiles = @(Get-ChildItem (Join-Path $fixture 'apk/logs') -Filter '*.log' -ErrorAction SilentlyContinue)
    [pscustomobject]@{ Error = $failure; Json = $json; Code = $code; Events = $global:ReleaseTest.events; Reads = $global:ReleaseTest.reads;
        Completed = ($messages -join "`n") -match '(?m)^完成。\r?$'; Messages = $messages -join "`n";
        Log = ($logFiles | ForEach-Object { Get-Content -LiteralPath $_.FullName -Raw }) -join "`n" }
}
function Assert($Condition, [string]$Message) { if (-not $Condition) { throw $Message } }

$failed = 0
try {
    $cases = [ordered]@{
        'one-command publish returns verified artifacts and URLs in one JSON line' = {
            $result = Invoke-Scenario 'cli-publish' @{ UpdaterEnabled = $true } -CliMode default
            Assert (-not $result.Error -and $result.Code -eq 0 -and $result.Json.ok -and $result.Reads -gt 0) "CLI publish failed: $($result.Messages) $($result.Error)"
            Assert ($result.Json.tag -eq 'v9.9.9' -and (Test-Path -LiteralPath $result.Json.apk) -and (Test-Path -LiteralPath $result.Json.exe)) 'Missing local artifact'
            Assert ($result.Json.pages -eq 'https://example.github.io/workstation/' -and $result.Json.release -eq 'https://example.test/release/v9.9.9') 'Missing release URL'
        }
        'CLI build modes stay within their requested scope' = {
            foreach ($mode in 'apk', 'windows') {
                $result = Invoke-Scenario "cli-$mode" @{ AuditWarning = $true } -CliMode $mode
                Assert ($result.Code -eq 0 -and $result.Json.ok -and $result.Json.apk -and $result.Json.warning -and $result.Reads -eq 0) "$mode mode failed: $($result.Error)"
                Assert (([bool]$result.Json.exe -eq ($mode -eq 'windows')) -and -not ($result.Events -match '^git push|^gh release create|^gh workflow run|deploy pages')) "$mode did extra work"
                if ($mode -eq 'windows') { Assert (($result.Events -match '^npx tauri build') -and ($result.Events -match '^cargo test')) 'Local desktop build or native test did not run' }
            }
        }
        'CLI automatically prepares a patch and reports the new release' = {
            $result = Invoke-Scenario 'cli-bump' @{ AutoBump = $true } -CliMode default
            Assert ($result.Json.ok -and $result.Code -eq 0 -and $result.Json.tag -eq 'v9.9.9' -and $result.Reads -gt 0) "Wrong result after bump: $($result.Messages) $($result.Error)"
            Assert ($result.Events.Contains('git commit -m chore: prepare v9.9.9 release') -and $result.Events.Contains('git push origin v9.9.9')) 'Version not prepared/published'
        }
        'a second CLI invocation cannot overwrite an active build' = {
            $null = Invoke-Scenario 'cli-lock' @{} -CliMode apk
            $guard = [IO.File]::Open((Join-Path $suiteRoot 'cli-lock/apk/.release.lock'), 'Open', 'ReadWrite', 'None')
            try { $result = Invoke-Scenario 'cli-lock' @{} -CliMode default -Reuse } finally { $guard.Dispose() }
            Assert ($result.Code -eq 1 -and $result.Json.error -match 'lock' -and -not $result.Events.Count) 'Concurrent build was allowed'
        }
        'CLI preflight errors give the cause and log before building' = {
            $result = Invoke-Scenario 'cli-preflight' @{ AuthDenied = $true } -CliMode default
            Assert ($result.Code -eq 1 -and $result.Json.ok -eq $false -and $result.Json.error -match '401' -and (Test-Path -LiteralPath $result.Json.log)) 'Missing failure diagnostics'
            Assert (-not $result.Json.retry -and -not $result.Events.Contains('npm install')) 'Preflight cannot resume'
        }
        'CLI emits a working resume command after a Pages timeout' = {
            $first = Invoke-Scenario 'cli-timeout' @{ Stale = $true } -CliMode default
            Assert ($first.Code -eq 1 -and -not $first.Json.ok -and $first.Json.retry -eq 'npm run --silent release -- resume') 'Missing recovery command'
            $result = Invoke-Scenario 'cli-timeout' @{} -CliMode resume -Reuse
            Assert ($result.Code -eq 0 -and $result.Json.ok -and $result.Reads -gt 0 -and -not $result.Events.Contains('deploy pages') -and -not $result.Events.Contains('npm install')) 'CLI resume repeated work or missed verification'
        }
        'ordinary retry resumes a checkpoint created before the tag' = {
            $first = Invoke-Scenario 'cli-main-push' @{ MainPushFails = $true } -CliMode default
            Assert ($first.Code -eq 1 -and $first.Json.retry -and -not $first.Events.Contains('git tag v9.9.9')) 'Expected interruption before tag'
            $result = Invoke-Scenario 'cli-main-push' @{} -CliMode default -Reuse
            Assert ($result.Code -eq 0 -and $result.Json.ok -and -not $result.Events.Contains('npm install')) 'APK unnecessarily rebuilt'
            Assert ($result.Events.Contains($mainPush) -and $result.Events.IndexOf($mainPush) -lt $result.Events.IndexOf('git push origin v9.9.9')) 'Retry skipped main push'
        }
        'v4.1.5 TLS failures recover within one publish invocation' = {
            $result = Invoke-Scenario 'git-openssl-eof' @{ GitTlsEof = $true } -CliMode default
            Assert ($result.Json.ok -and @($result.Events -like 'git ls-remote --tags *').Count -eq 2 -and
                @($result.Events -eq $mainPush).Count -eq 2 -and @($result.Events -eq 'npm install').Count -eq 1) 'Transient Git failure escaped to the agent or rebuilt the APK'
        }
        'wrong release digest blocks the first publish before Pages' = {
            $result = Invoke-Scenario 'cli-digest' @{ WrongApkDigest = $true } -CliMode default
            Assert ($result.Code -eq 1 -and $result.Json.error -match '附件' -and -not $result.Events.Contains('deploy pages')) 'Wrong APK was accepted'
        }
        'transient GitHub API timeout retries safely' = {
            $result = Invoke-Scenario 'github-api-retry' @{ TransientCommand = 'api repos/{owner}/{repo}/pages*' }
            Assert (-not $result.Error -and $result.Completed -and @($result.Events | Where-Object { $_ -like 'gh api repos/{owner}/{repo}/pages*' }).Count -eq 2) "Expected API retry: $($result.Error)"
        }
        'transient artifact download uses a fresh destination' = {
            $result = Invoke-Scenario 'github-download-retry' @{ TransientCommand = 'run download *' } @('-Publish', '-SkipPull', '-CloudDesktop')
            $downloads = @($result.Events | Where-Object { $_ -like 'gh run download *' })
            Assert (-not $result.Error -and $result.Completed -and $downloads.Count -eq 2 -and $downloads[0] -ne $downloads[1]) "Expected isolated download retry: $($result.Error)"
        }
        'repeated GitHub timeout stops after bounded attempts' = {
            $result = Invoke-Scenario 'github-timeout' @{ PermanentCommand = 'api repos/{owner}/{repo}/pages*' }
            Assert ($result.Error -and -not $result.Completed -and @($result.Events | Where-Object { $_ -like 'gh api repos/{owner}/{repo}/pages*' }).Count -eq 3) 'Expected three attempts and a clear failure'
        }
        'authentication errors do not retry' = {
            $result = Invoke-Scenario 'github-auth-denied' @{ AuthDenied = $true }
            Assert ($result.Error -and -not $result.Completed -and @($result.Events | Where-Object { $_ -eq 'gh auth status' }).Count -eq 1) 'Authentication failures must stop immediately'
        }
        'release creation is never automatically repeated after a timeout' = {
            $result = Invoke-Scenario 'github-create-timeout' @{ PermanentCommand = 'release create *' }
            Assert ($result.Error -and -not $result.Completed -and @($result.Events | Where-Object { $_ -like 'gh release create *' }).Count -eq 1) 'Release creation must not be blindly repeated'
        }
        'lost create and upload acknowledgements reconcile the exact remote APK' = {
            $result = Invoke-Scenario 'lost-acks' @{ CreateAckLost = $true; UploadAckLost = $true; MissingApk = $true } -CliMode default
            Assert ($result.Json.ok -and $result.Reads -gt 0 -and $result.Log -notmatch 'fixture-secret') "Did not recover safely: $($result.Messages)"
            Assert (@($result.Events -match '^gh release create').Count -eq 1 -and @($result.Events -match '^gh release upload').Count -eq 1) 'Repeated an accepted write'
        }
        'failed upload retries only while the remote asset is missing' = {
            $result = Invoke-Scenario 'lost-upload' @{ CreateAckLost = $true; UploadDropped = $true; MissingApk = $true } -CliMode default
            Assert ($result.Code -eq 1 -and $result.Json.hint -match '网络' -and $result.Reads -eq 0 -and @($result.Events -match '^gh release upload').Count -eq 2) "Unexpected retry policy: $($result.Messages)"
        }
        'ambiguous create rejects a conflicting asset or a draft' = {
            foreach ($option in 'WrongApkDigest', 'Draft') {
                $settings = @{ CreateAckLost = $true; $option = $true }
                $result = Invoke-Scenario "conflict-$option" $settings -CliMode default
                Assert ($result.Code -eq 1 -and $result.Json.error -match '检查点|草稿' -and -not ($result.Events -match '^gh release upload|deploy pages')) 'Accepted an unsafe remote state'
            }
        }
        'Git shim locates Git Bash through the real git exec path' = {
            $result = Invoke-Scenario 'git-shim' @{ GitShim = $true } -CliMode default
            Assert ($result.Json.ok -and $result.Events.Contains('git --exec-path')) "Git Bash fallback failed: $($result.Messages)"
        }
        'diverged main returns actionable diagnostics before build' = {
            $result = Invoke-Scenario 'diverged' @{ Diverged = $true } -CliMode default
            Assert ($result.Json.hint -match 'main\.\.\.origin/main' -and $result.Code -eq 1 -and @($result.Events -match '^git pull').Count -eq 1 -and $result.Events.Contains('git rebase --abort') -and -not $result.Events.Contains('npm install')) 'Divergence did not stop cleanly'
        }
        'diverged main auto-rebases cleanly when origin has non-conflicting commits' = {
            $result = Invoke-Scenario 'diverged-rebase' @{ Diverged = $true; RebaseSucceeds = $true } -CliMode default
            Assert ($result.Code -eq 0 -and $result.Json.ok -and $result.Events.Contains('git rebase FETCH_HEAD') -and -not $result.Events.Contains('git rebase --abort')) "Auto-rebase failed: $($result.Messages)"
        }
        'persistent run download network failure falls back to release asset' = {
            $result = Invoke-Scenario 'download-release-fallback' @{ PermanentCommand = 'run download *' } @('-Publish', '-SkipPull', '-CloudDesktop')
            Assert (-not $result.Error -and $result.Completed -and ($result.Events -match '^gh release download v9\.9\.9 --pattern Kairos_9\.9\.9_x64-setup\.exe')) "Release download fallback failed: $($result.Error)"
        }
        'successful publish prunes older apk artifacts while keeping recent versions' = {
            $result = Invoke-Scenario 'prune-old-apk' @{ SeedOldApkArtifacts = $true } -CliMode default
            $apkDir = Join-Path $suiteRoot 'prune-old-apk/apk'
            Assert ($result.Code -eq 0 -and $result.Json.ok -and $result.Json.pruned -ge 4) "Expected pruning summary: $($result.Messages)"
            Assert (-not (Test-Path (Join-Path $apkDir 'personal-workstation-v9.9.6.apk')) -and -not (Test-Path (Join-Path $apkDir 'updater-v9.9.6'))) 'Old v9.9.6 artifacts were not pruned'
            Assert ((Test-Path (Join-Path $apkDir 'personal-workstation-v9.9.8.apk')) -and (Test-Path (Join-Path $apkDir 'personal-workstation-v9.9.9.apk'))) 'Recent versions must be preserved'
        }
        'private tools track-leak guard blocks publish if private capability is tracked' = {
            $result = Invoke-Scenario 'private-leak-guard' @{ TrackedPrivateLeak = $true } -CliMode default
            Assert ($result.Code -eq 1 -and $result.Json.error -match '私有扩展文件被公开主仓' -and -not $result.Events.Contains('npm install')) "Leak guard did not block publish: $($result.Messages)"
        }
        'PWA build failure names the oversized asset above the stack trace' = {
            $result = Invoke-Scenario 'oversize' @{ OversizeAsset = $true } -CliMode default
            Assert ($result.Code -eq 1 -and $result.Json.error -match 'plot\.worker\.js is 5.92 MB' -and -not $result.Json.retry) 'Build cause was lost'
        }
        'missing or mismatched lockfile stops before build and tag' = {
            foreach ($option in @('MissingLock', 'WrongLockVersion', 'WrongLockRootVersion')) {
                $result = Invoke-Scenario "lock-$option" @{ $option = $true }
                Assert ($result.Error -match 'package-lock' -and -not $result.Events.Contains('npm install') -and -not ($result.Events -match '^git push')) "Lockfile $option must stop before build and push: $($result.Error)"
            }
        }
        'signed release verifies updater files before Pages deployment' = {
            $result = Invoke-Scenario 'signed-release' @{ UpdaterEnabled = $true }
            Assert (-not $result.Error -and $result.Completed) "Signed release failed: $($result.Error)"
            Assert ($result.Events.Contains('local updater sign')) 'Local updater signer was not invoked'
            Assert ($result.Events.IndexOf('verify updater signature') -ge 0 -and $result.Events.IndexOf('verify updater signature') -lt $result.Events.IndexOf('deploy pages')) 'Updater verification did not gate deployment'
        }
        'missing local updater key blocks publish before build' = {
            $result = Invoke-Scenario 'missing-local-key' @{ UpdaterEnabled = $true; MissingLocalKey = $true }
            Assert ($result.Error -match '私钥|密钥' -and -not $result.Events.Contains('npm install')) "Missing key did not stop preflight: $($result.Error)"
        }
        'mismatched local updater pubkey blocks publish before build' = {
            $result = Invoke-Scenario 'mismatch-local-key' @{ UpdaterEnabled = $true; PubkeyMismatch = $true }
            Assert ($result.Error -match '公钥.*不一致' -and -not $result.Events.Contains('npm install')) "Pubkey mismatch did not stop preflight: $($result.Error)"
        }
        'local cargo test failure stops publish before tagging' = {
            $result = Invoke-Scenario 'local-cargo-test-fail' @{ CargoTestFails = $true }
            Assert ($result.Error -match 'cargo test' -and -not ($result.Events -match '^git tag v9\.9\.9|^git push origin v9\.9\.9|^gh release create')) "Cargo test failure did not stop publish: $($result.Error)"
        }
        'missing update manifest stops Pages deployment' = {
            $result = Invoke-Scenario 'missing-manifest' @{ UpdaterEnabled = $true; MissingUpdaterManifest = $true }
            Assert ($result.Error -and -not $result.Events.Contains('deploy pages')) 'Missing manifest did not stop deployment'
        }
        'missing updater signature stops Pages deployment' = {
            $result = Invoke-Scenario 'missing-signature' @{ UpdaterEnabled = $true; MissingUpdaterSignature = $true }
            Assert ($result.Error -and -not $result.Events.Contains('deploy pages')) 'Missing signature did not stop deployment'
        }
        'invalid updater signature stops Pages deployment' = {
            $result = Invoke-Scenario 'invalid-signature' @{ UpdaterEnabled = $true; InvalidUpdater = $true }
            Assert ($result.Error -and -not $result.Events.Contains('deploy pages')) 'Invalid signature did not stop deployment'
        }
        'resume after Pages failure does not rebuild or create another release' = {
            $first = Invoke-Scenario 'resume-pages' @{ DeployFails = $true }
            Assert ($first.Error) 'Expected deployment failure'
            $result = Invoke-Scenario 'resume-pages' @{} @('-Publish', '-Resume') -Reuse
            Assert (-not $result.Error -and $result.Completed) "Resume failed: $($result.Error)"
            Assert (-not $result.Events.Contains('npm install') -and -not ($result.Events -match '^npx tauri build') -and -not ($result.Events -match '^gh release create')) 'Resume rebuilt or recreated the release'
        }
        'resume after version propagation timeout does not redeploy Pages' = {
            $first = Invoke-Scenario 'resume-online' @{ Stale = $true }
            Assert ($first.Error) 'Expected online version timeout'
            $result = Invoke-Scenario 'resume-online' @{} @('-Publish', '-Resume') -Reuse
            Assert (-not $result.Error -and $result.Completed -and -not $result.Events.Contains('deploy pages')) "Resume should only verify online version: $($result.Error)"
        }
        'resume repairs interrupted release creation without repushing the tag' = {
            $first = Invoke-Scenario 'resume-create' @{ CreateFails = $true }
            Assert ($first.Error) 'Expected release creation failure'
            $result = Invoke-Scenario 'resume-create' @{} @('-Publish', '-Resume') -Reuse
            Assert (-not $result.Error -and $result.Completed) "Resume failed: $($result.Error)"
            Assert (($result.Events -match '^gh release create') -and -not $result.Events.Contains('git push origin v9.9.9') -and -not $result.Events.Contains('npm install')) 'Resume must create only the missing release'
        }
        'resume retries a failed desktop run' = {
            $first = Invoke-Scenario 'resume-desktop' @{ DesktopFails = $true } @('-Publish', '-SkipPull', '-CloudDesktop')
            Assert ($first.Error) 'Expected desktop build failure'
            $result = Invoke-Scenario 'resume-desktop' @{} @('-Publish', '-Resume', '-CloudDesktop') -Reuse
            Assert (-not $result.Error -and $result.Completed -and ($result.Events -match '^gh run rerun 123')) "Expected desktop retry: $($result.Error)"
            Assert (-not $result.Events.Contains('npm install')) 'Resume rebuilt APK unnecessarily'
        }
        'resume refuses a different source commit' = {
            $null = Invoke-Scenario 'resume-commit' @{ DeployFails = $true }
            $result = Invoke-Scenario 'resume-commit' @{ DifferentCommit = $true } @('-Publish', '-Resume') -Reuse
            Assert ($result.Error -match '检查点的提交或版本' -and -not $result.Completed -and -not $result.Events.Contains('deploy pages')) 'Changed source must not reuse old artifacts'
        }
        'resume refuses a changed APK' = {
            $null = Invoke-Scenario 'resume-apk' @{ DeployFails = $true }
            Set-Content (Join-Path $suiteRoot 'resume-apk/apk/personal-workstation-v9.9.9.apk') 'tampered'
            $result = Invoke-Scenario 'resume-apk' @{} @('-Publish', '-Resume') -Reuse
            Assert ($result.Error -match '本地构建产物已改变' -and -not $result.Completed -and -not $result.Events.Contains('deploy pages')) 'Changed APK must not be reused'
        }
        'resume refuses changed web artifacts' = {
            $null = Invoke-Scenario 'resume-dist' @{ DeployFails = $true }
            Set-Content (Join-Path $suiteRoot 'resume-dist/dist/index.html') 'tampered'
            $result = Invoke-Scenario 'resume-dist' @{} @('-Publish', '-Resume') -Reuse
            Assert ($result.Error -match '本地构建产物已改变' -and -not $result.Completed -and -not $result.Events.Contains('deploy pages')) 'Changed dist must not be reused'
        }
        'resume refuses a remote tag from another commit' = {
            $null = Invoke-Scenario 'resume-tag' @{ DeployFails = $true }
            $result = Invoke-Scenario 'resume-tag' @{ RemoteTagMismatch = $true } @('-Publish', '-Resume') -Reuse
            Assert ($result.Error -match '远端标签' -and -not ($result.Events -match '^git push|^gh release')) 'Resume must not overwrite a different remote tag'
        }
        'resume refuses a different remote APK digest' = {
            $null = Invoke-Scenario 'resume-digest' @{ DeployFails = $true }
            $result = Invoke-Scenario 'resume-digest' @{ WrongApkDigest = $true } @('-Publish', '-Resume') -Reuse
            Assert ($result.Error -match '远端附件与检查点不一致' -and -not ($result.Events -match '^gh release upload') -and -not $result.Completed) 'Resume must not overwrite different release assets'
        }
        'resume uploads only a missing APK asset' = {
            $null = Invoke-Scenario 'resume-missing-apk' @{ MissingApk = $true }
            $result = Invoke-Scenario 'resume-missing-apk' @{ MissingApk = $true } @('-Publish', '-Resume') -Reuse
            Assert (-not $result.Error -and $result.Completed -and ($result.Events -match '^gh release upload')) "Missing APK was not repaired: $($result.Error)"
            Assert (-not ($result.Events -match '--clobber|^gh release create')) 'Resume overwrote an asset or recreated a release'
        }
        'resume refuses a desktop run from another commit' = {
            $null = Invoke-Scenario 'resume-run-commit' @{ DeployFails = $true } @('-Publish', '-SkipPull', '-CloudDesktop')
            $result = Invoke-Scenario 'resume-run-commit' @{ WrongRunCommit = $true } @('-Publish', '-Resume', '-CloudDesktop') -Reuse
            Assert ($result.Error -match '构建任务' -and -not $result.Completed -and -not ($result.Events -match '^gh run download')) 'Resume accepted another commit build'
        }
        'resume requires a local checkpoint' = {
            $result = Invoke-Scenario 'resume-no-checkpoint' @{} @('-Publish', '-Resume')
            Assert ($result.Error -match '检查点' -and -not $result.Events.Contains('npm install')) 'Missing checkpoint must not trigger a new build'
        }
        'default output is concise and full details are logged' = {
            $result = Invoke-Scenario 'logging' @{} @('-SkipPull')
            Assert (-not $result.Error -and $result.Completed) "Unexpected error: $($result.Error)"
            Assert ($result.Messages -notmatch 'npm log marker' -and $result.Log -match 'npm log marker') 'Build output must go to the log by default'
        }
        'important dependency audit summaries remain visible' = {
            $result = Invoke-Scenario 'audit-summary' @{ AuditWarning = $true } @('-SkipPull')
            Assert (-not $result.Error -and $result.Messages -match '6 high severity vulnerabilities' -and $result.Log -match '6 high severity vulnerabilities') 'Concise output hid the dependency audit summary'
        }
        'verbose output also displays build details' = {
            $result = Invoke-Scenario 'verbose' @{} @('-SkipPull', '-Verbose')
            Assert (-not $result.Error -and $result.Messages -match 'npm log marker' -and $result.Log -match 'npm log marker') 'Verbose output or log is missing'
        }
        'publish verifies Pages before completion' = {
            $result = Invoke-Scenario 'publish'
            Assert (-not $result.Error) "Unexpected error: $($result.Error)"
            Assert ($result.Events.Contains('deploy pages')) 'Pages was not deployed'
            Assert ($result.Reads -gt 0 -and $result.Completed) 'Online version was not verified'
            Assert ($result.Events.IndexOf('deploy pages') -lt $result.Events.IndexOf('read online version')) 'Verification ran before deployment'
        }
        'stale online version fails' = {
            $result = Invoke-Scenario 'stale' @{ Stale = $true }
            Assert ($result.Error -and -not $result.Completed) 'A stale online version must not report completion'
            Assert ($result.Error -match '9.9.8' -and $result.Error -match '9.9.9') 'Failure must show observed and expected versions'
        }
        'transient network and stale cache recover' = {
            $result = Invoke-Scenario 'retry' @{ TransientReads = $true }
            Assert (-not $result.Error -and $result.Completed -and $result.Reads -eq 3) 'Expected retry until online version is current'
        }
        'deployment failure stops completion' = {
            $result = Invoke-Scenario 'deploy-failure' @{ DeployFails = $true }
            Assert ($result.Error -match '退出码 7' -and -not $result.Completed -and $result.Reads -eq 0) 'Failed deployment must stop before verification'
        }
        'missing EXE stops publication' = {
            $result = Invoke-Scenario 'no-exe' @{ MissingExe = $true }
            Assert ($result.Error -match '附件' -and -not $result.Completed -and -not $result.Events.Contains('deploy pages')) 'Missing EXE must fail before Pages deployment'
        }
        'missing APK stops publication' = {
            $result = Invoke-Scenario 'no-apk' @{ MissingApk = $true }
            Assert ($result.Error -match '附件' -and -not $result.Completed -and -not $result.Events.Contains('deploy pages')) 'Missing APK must fail before Pages deployment'
        }
        'EXE from another version stops publication' = {
            $result = Invoke-Scenario 'wrong-exe-version' @{ WrongExeVersion = $true }
            Assert ($result.Error -match 'Kairos_9\.9\.9_x64-setup\.exe|附件' -and -not $result.Completed -and -not $result.Events.Contains('deploy pages')) 'An old EXE must not satisfy the asset check'
        }
        'unrelated historical tag conflict does not block release' = {
            $result = Invoke-Scenario 'old-tag' @{ HistoricalTagConflict = $true }
            Assert (-not $result.Error -and $result.Completed) "Unrelated tag blocked release: $($result.Error)"
        }
        'existing tag with no new commits stops before build' = {
            $result = Invoke-Scenario 'existing-tag' @{ RemoteTagExists = $true }
            Assert ($result.Error -match '没有新提交' -and -not $result.Events.Contains('npm install') -and -not $result.Events.Contains('git push origin v9.9.9')) 'Empty release should stop before build/push'
        }
        'matching interrupted checkpoint resumes automatically' = {
            $null = Invoke-Scenario 'auto-resume' @{ DeployFails = $true }
            $result = Invoke-Scenario 'auto-resume' @{} @('-Publish', '-SkipPull') -Reuse
            Assert (-not $result.Error -and $result.Completed -and -not $result.Events.Contains('npm install')) "Expected safe automatic resume: $($result.Error)"
        }
        'APK only does not deploy Pages' = {
            $result = Invoke-Scenario 'apk-only' @{} @('-SkipPull')
            Assert (-not $result.Error -and $result.Completed -and $result.Reads -eq 0 -and -not $result.Events.Contains('deploy pages')) 'APK-only behavior changed'
        }
        'EXE only does not deploy Pages' = {
            $result = Invoke-Scenario 'exe-only' @{} @('-Exe', '-SkipPull')
            Assert (-not $result.Error -and $result.Completed -and $result.Reads -eq 0 -and -not $result.Events.Contains('deploy pages')) 'EXE-only behavior changed'
        }
    }
    foreach ($case in $cases.GetEnumerator()) {
        try { & $case.Value; Write-Host "PASS $($case.Key)" }
        catch { $failed++; Write-Host "FAIL $($case.Key): $($_.Exception.Message)" -ForegroundColor Red }
    }
} finally {
    Set-Location $originalLocation
    foreach ($name in $savedEnv.Keys) { [Environment]::SetEnvironmentVariable($name, $savedEnv[$name]) }
    if ($previousTestState) { Set-Variable -Name ReleaseTest -Scope Global -Value $previousTestState.Value }
    else { Remove-Variable -Name ReleaseTest -Scope Global -ErrorAction SilentlyContinue }
    # Only delete this run's owned directory, after checking its absolute location and marker.
    $resolved = [IO.Path]::GetFullPath($suiteRoot)
    $allowedRoot = $testRoot.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if (-not $resolved.StartsWith($allowedRoot, [StringComparison]::OrdinalIgnoreCase) -or
        (Get-Content (Join-Path $resolved '.test-owner') -Raw).Trim() -ne $suiteId) { throw 'Unsafe test cleanup path' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
if ($failed) { throw "$failed release test(s) failed" }
Write-Host "$($cases.Count) release tests passed."
