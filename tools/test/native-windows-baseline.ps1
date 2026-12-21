# Build an older version of the same sources on a disposable Windows runner.
# Keep its NSIS installer outside the artifact upload directory.
param([Parameter(Mandatory)][string]$Target)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Baseline build requires a disposable GitHub Windows runner'
}
$baseline = Join-Path $env:RUNNER_TEMP 'OwnScreen-baseline'
$null = New-Item -ItemType Directory -Path $baseline
$config = Join-Path $baseline 'baseline.json'
[IO.File]::WriteAllText($config, '{"version":"0.0.1"}')
Push-Location standalone/native
try {
    npm exec --yes --package=@tauri-apps/cli@2.13.1 -- tauri build --target $Target --bundles nsis --config $config --no-sign -- --locked
    if ($LASTEXITCODE -ne 0) { throw 'Baseline build failed' }
    $release = "target/$Target/release"
    $installers = @(Get-ChildItem "$release/bundle/nsis/*.exe")
    if ($installers.Count -ne 1) { throw 'Expected one baseline installer' }
    Move-Item -LiteralPath $installers[0].FullName -Destination (Join-Path $baseline 'setup.exe')
    Copy-Item -LiteralPath "$release/ownscreen.exe" -Destination $baseline
} finally {
    Pop-Location
}
