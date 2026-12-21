# Read-only regression checks. Can also run on non-Windows hosts with two PE builds.
param(
    [Parameter(Mandatory)][string]$Target,
    [Parameter(Mandatory)][string]$Previous,
    [Parameter(Mandatory)][string]$Current
)
$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot 'native-windows.ps1'
function Assert-Rejected([scriptblock]$Action, [string]$Message) {
    try { & $Action }
    catch {
        if ($_.Exception.Message.StartsWith($Message)) { return }
        throw
    }
    throw "Expected failure: $Message"
}
& $scriptPath -Target $Target -InspectOnly $Previous
& $scriptPath -Target $Target -InspectOnly $Current -ExpectedBuild $Current -PreviousBuild $Previous
Assert-Rejected {
    & $scriptPath -Target $Target -InspectOnly $Previous -ExpectedBuild $Current -PreviousBuild $Previous
} 'Installed executable does not match'
Assert-Rejected {
    & $scriptPath -Target $Target -InspectOnly $Current -ExpectedBuild $Current -PreviousBuild $Current
} 'Upgrade did not replace'
$other = if ($Target -eq 'aarch64-pc-windows-msvc') { 'x86_64-pc-windows-msvc' } else { 'aarch64-pc-windows-msvc' }
Assert-Rejected {
    & $scriptPath -Target $other -InspectOnly $Current
} 'Unexpected architecture'
Write-Output "$Target accepted distinct builds and rejected stale, identical and wrong-architecture executables"
# Use a temporary copy to check the exact packaging change and one unrelated byte.
$fixture = Join-Path ([IO.Path]::GetTempPath()) ("test-" + [Guid]::NewGuid() + ".exe")
try {
    $bytes = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Current).Path)
    $index = [Text.Encoding]::ASCII.GetString($bytes).IndexOf('__TAURI_BUNDLE_TYPE_VAR_UNK', [StringComparison]::Ordinal)
    if ($index -lt 0) { throw 'Missing unbundled Tauri marker' }
    [Text.Encoding]::ASCII.GetBytes('__TAURI_BUNDLE_TYPE_VAR_NSS').CopyTo($bytes, $index)
    [IO.File]::WriteAllBytes($fixture, $bytes)
    & $scriptPath -Target $Target -InspectOnly $fixture -ExpectedBuild $Current -PreviousBuild $Previous
    Assert-Rejected {
        & $scriptPath -Target $Target -InspectOnly $fixture -ExpectedBuild $Current -PreviousBuild $Current
    } 'Upgrade did not replace'
    $bytes[-1] = $bytes[-1] -bxor 1
    [IO.File]::WriteAllBytes($fixture, $bytes)
    Assert-Rejected {
        & $scriptPath -Target $Target -InspectOnly $fixture -ExpectedBuild $Current
    } 'Installed executable does not match'
} finally {
    if (Test-Path -LiteralPath $fixture) { Remove-Item -LiteralPath $fixture }
}
