# Installs the OwnScreen helper with one command (Windows PowerShell):
#   irm https://raw.githubusercontent.com/Sternberg-Consulting-DE/ownscreen/main/helper/get.ps1 | iex
# It uses "return" instead of "exit", so a failure does not close the PowerShell window.
$ErrorActionPreference = "Stop"
$base = if ($env:OWNSCREEN_HELPER_BASE) { $env:OWNSCREEN_HELPER_BASE } else { "https://raw.githubusercontent.com/Sternberg-Consulting-DE/ownscreen/main/helper" }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "The OwnScreen helper needs Node.js 22 or later. Install it from https://nodejs.org, open a new PowerShell window and run this command again." -ForegroundColor Red
  return
}
$major = [int](node -p "process.versions.node.split('.')[0]")
if ($major -lt 22) {
  Write-Host "The OwnScreen helper needs Node.js 22 or later, but this computer has Node.js $major. Install the current version from https://nodejs.org and run this command again." -ForegroundColor Red
  return
}

$folder = Join-Path ([IO.Path]::GetTempPath()) ("ownscreen-helper-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $folder | Out-Null
try {
  foreach ($file in @("install.mjs", "ownscreen-helper.mjs", "host.mjs", "chatgpt.mjs", "cli-routes.mjs", "paths.mjs")) {
    Invoke-WebRequest -UseBasicParsing -Uri "$base/$file" -OutFile (Join-Path $folder $file)
  }
  node (Join-Path $folder "install.mjs")
  if ($LASTEXITCODE -ne 0) { Write-Host "The OwnScreen helper could not be installed. The message above says why." -ForegroundColor Red }
} finally {
  Remove-Item -Recurse -Force $folder
}
