# Check the installed app itself. NSIS launchers can be 32-bit on both targets.
param(
    [Parameter(Mandatory)][string]$Target,
    [string]$InspectOnly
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
if ($InspectOnly) {
    Assert-OwnScreenMachine $InspectOnly
    return
}
if (!$IsWindows -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Installation test requires a disposable GitHub Windows runner'
}
$installers = @(Get-ChildItem "standalone/native/target/$Target/release/bundle/nsis/*.exe")
if ($installers.Count -ne 1) { throw 'Expected exactly one NSIS installer' }
$directory = Join-Path $env:RUNNER_TEMP "OwnScreen-$([Guid]::NewGuid())"
$installer = Start-Process -FilePath $installers[0].FullName -ArgumentList "/S /D=$directory" -PassThru -Wait
if ($installer.ExitCode -ne 0) { throw "Installation failed with code $($installer.ExitCode)" }
$app = Join-Path $directory 'ownscreen.exe'
Assert-OwnScreenMachine $app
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
        if (!$process.WaitForExit(5000)) { $process.Kill() }
    }
    $process.Dispose()
}
