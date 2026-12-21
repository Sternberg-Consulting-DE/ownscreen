# Check the installed app itself. NSIS launchers can be 32-bit on both targets.
param(
    [Parameter(Mandatory)][string]$Target,
    [string]$InspectOnly,
    [string]$ExpectedBuild,
    [string]$PreviousBuild
)
$ErrorActionPreference = 'Stop'
function Assert-OwnScreenMachine([string]$Path) {
    $expected = switch ($Target) {
        'aarch64-pc-windows-msvc' { 0xaa64 }
        'x86_64-pc-windows-msvc' { 0x8664 }
        default { throw "Unsupported Windows target $Target" }
    }
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($Path))
    try {
        if ($reader.ReadUInt16() -ne 0x5a4d) { throw 'Missing DOS signature' }
        $reader.BaseStream.Position = 60
        $reader.BaseStream.Position = $reader.ReadUInt32()
        if ($reader.ReadUInt32() -ne 0x4550) { throw 'Missing PE header' }
        if ($reader.ReadUInt16() -ne $expected) { throw "Unexpected architecture for $Path" }
    } finally {
        $reader.Dispose()
    }
}
# Tauri stamps the NSIS payload and restores the build output afterwards.
# Derive the expected digest in memory. Never change either executable.
function Get-OwnScreenNsisHash([string]$Path) {
    $encoding = [Text.Encoding]::Latin1
    $raw = $encoding.GetString([IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Path).Path))
    $marker = '__TAURI_BUNDLE_TYPE_VAR_UNK'
    $offset = $raw.IndexOf($marker, [StringComparison]::Ordinal)
    if ($offset -lt 0 -or $offset -ne $raw.LastIndexOf($marker, [StringComparison]::Ordinal)) {
        throw 'Expected a single Tauri bundle marker'
    }
    $payload = $encoding.GetBytes($raw.Replace($marker, '__TAURI_BUNDLE_TYPE_VAR_NSS'))
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($payload))
}
function Assert-OwnScreenBuild([string]$Path, [string]$Expected, [string]$Previous) {
    Assert-OwnScreenMachine $Path
    if ($Expected) {
        $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash
        if ($actual -ne (Get-FileHash -Algorithm SHA256 -LiteralPath $Expected).Hash -and
            $actual -ne (Get-OwnScreenNsisHash $Expected)) {
            throw 'Installed executable does not match the requested build'
        }
        if ($Previous -and ($actual -eq (Get-FileHash -Algorithm SHA256 -LiteralPath $Previous).Hash -or
            $actual -eq (Get-OwnScreenNsisHash $Previous))) {
            throw 'Upgrade did not replace the previous executable'
        }
    }
}
if ($InspectOnly) {
    Assert-OwnScreenBuild $InspectOnly $ExpectedBuild $PreviousBuild
    return
}
if (!$IsWindows -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Installation test requires a disposable GitHub Windows runner'
}
$installers = @(Get-ChildItem "standalone/native/target/$Target/release/bundle/nsis/*.exe")
if ($installers.Count -ne 1) { throw 'Expected exactly one NSIS installer' }
$directory = Join-Path $env:RUNNER_TEMP "OwnScreen-$([Guid]::NewGuid())"
$baseline = Join-Path $env:RUNNER_TEMP 'OwnScreen-baseline'
$oldApp = Join-Path $baseline 'ownscreen.exe'
$newApp = "standalone/native/target/$Target/release/ownscreen.exe"
function Install-OwnScreenPreview([string]$Setup, [string]$Expected, [string]$Previous) {
    # Compare the installed file byte-for-byte with the independent NSIS extraction too.
    $unpacked = Join-Path $env:RUNNER_TEMP ("payload-" + [Guid]::NewGuid())
    & 7z x -y "-o$unpacked" $Setup '-ir!ownscreen.exe' | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Cannot extract NSIS payload' }
    $payload = @(Get-ChildItem -LiteralPath $unpacked -Recurse -File -Filter ownscreen.exe)
    if ($payload.Count -ne 1) { throw 'Expected exactly one packaged application' }
    Assert-OwnScreenBuild $payload[0].FullName $Expected $Previous
    $installer = Start-Process -FilePath $Setup -ArgumentList "/S /D=$directory" -PassThru -Wait
    if ($installer.ExitCode -ne 0) { throw "Installation failed with code $($installer.ExitCode)" }
    $app = Join-Path $directory 'ownscreen.exe'
    Assert-OwnScreenBuild $app $Expected $Previous
    if ((Get-FileHash -LiteralPath $app).Hash -ne (Get-FileHash -LiteralPath $payload[0].FullName).Hash) {
        throw 'Installed file differs from extracted NSIS payload'
    }
    $process = Start-Process -FilePath $app -PassThru
    try {
        for ($attempt = 0; $attempt -lt 90; $attempt++) {
            Start-Sleep -Milliseconds 500
            $process.Refresh()
            if ($process.HasExited) { throw "OwnScreen exited with code $($process.ExitCode)" }
            if ($process.MainWindowTitle -eq 'OwnScreen' -and $process.Responding) {
                Write-Output "OwnScreen $Target window responded"
                return
            }
        }
        throw 'No responsive OwnScreen window after 45 seconds'
    } finally {
        if (!$process.HasExited) {
            $null = $process.CloseMainWindow()
            if (!$process.WaitForExit(5000)) { $process.Kill(); $process.WaitForExit() }
        }
        $process.Dispose()
    }
}

Install-OwnScreenPreview (Join-Path $baseline 'setup.exe') $oldApp
# Preserve user data outside the program directory when setup runs again.
# Random bytes test file integrity only. Media decoding is tested separately.
$videos = [Environment]::GetFolderPath([Environment+SpecialFolder]::MyVideos, [Environment+SpecialFolderOption]::Create)
if (!$videos) { throw 'Missing Videos directory' }
$library = Join-Path $videos 'OwnScreen'
$custom = Join-Path $env:RUNNER_TEMP "Custom library $([Guid]::NewGuid())"
$config = Join-Path $env:APPDATA 'com.sternberg-consulting.ownscreen'
foreach ($folder in @($library, $custom, $config)) {
    $null = [IO.Directory]::CreateDirectory($folder)
}
$setting = Join-Path $config 'library.json'
$original = Join-Path $library "Original-$([Guid]::NewGuid()).mp4"
$copy = Join-Path $custom 'Before.mp4'
$notes = Join-Path $custom 'Notes.txt'
if (Test-Path -LiteralPath $setting) { throw 'Refusing to overwrite an existing library choice' }
[IO.File]::WriteAllText($setting, (ConvertTo-Json -InputObject $custom -Compress))
[IO.File]::WriteAllBytes($original, [Security.Cryptography.RandomNumberGenerator]::GetBytes(8192))
Copy-Item -LiteralPath $original -Destination $copy
[IO.File]::WriteAllText($notes, 'Before the upgrade')
$before = Get-FileHash -Algorithm SHA256 -LiteralPath @($setting, $original, $copy, $notes)
foreach ($step in @('upgrade', 'reinstall')) {
    Install-OwnScreenPreview $installers[0].FullName $newApp $oldApp
    foreach ($item in $before) {
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath $item.Path).Hash -ne $item.Hash) {
            throw "$step changed $($item.Path)"
        }
    }
    Write-Output "OwnScreen $Target preserved both recording folders, notes and settings on $step"
}
