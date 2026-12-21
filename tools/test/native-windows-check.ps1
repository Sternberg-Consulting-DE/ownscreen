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
