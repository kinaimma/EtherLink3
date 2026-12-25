# Locked out of the FrontierNav admin site (lost your authenticator)? Makes a one-time lockout code. See reset-totp.mjs.
#   powershell -ExecutionPolicy Bypass -File reset-totp.ps1
Set-Location $PSScriptRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Host "Node.js isn't installed: winget install OpenJS.NodeJS.LTS" -ForegroundColor Yellow; exit 1 }
if (-not (Test-Path node_modules)) { npm install --no-audit --no-fund | Out-Null }
node reset-totp.mjs
