# Put a new version of the FrontierNav Worker live (after an update to relay/). Keys and secrets stay as they are.
#   powershell -ExecutionPolicy Bypass -File deploy.ps1
Set-Location $PSScriptRoot
if (-not (Test-Path node_modules)) { npm install --no-audit --no-fund | Out-Null }
npx wrangler deploy
if ($LASTEXITCODE -ne 0) { Write-Host "Deploy failed (see above). Nothing changed on the live server." -ForegroundColor Red; exit 1 }
Write-Host "Live. The admin site and the app use the new version now." -ForegroundColor Green
