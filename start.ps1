$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $projectRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js 22 or newer is required to run Threadline."
}
Compress-Archive -Path (Join-Path $projectRoot "extension\*") -DestinationPath (Join-Path $projectRoot "extension.zip") -Force
try {
  $health = Invoke-RestMethod -Uri "http://127.0.0.1:8766/api/health" -TimeoutSec 2
  if ($health.ok) {
    Write-Host "Threadline is already running at http://127.0.0.1:8766" -ForegroundColor Green
    Write-Host "Open the site in your browser. Close this window when done." -ForegroundColor DarkGray
    return
  }
} catch {}
Write-Host "Starting Threadline at http://127.0.0.1:8766" -ForegroundColor Cyan
Write-Host "Keep this window open while using the extension." -ForegroundColor DarkGray
node server.mjs
