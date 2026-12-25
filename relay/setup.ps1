# FrontierNav one-time setup (KinaImma's PC). Needs Node.js LTS: winget install OpenJS.NodeJS.LTS
# Run from this folder:  powershell -ExecutionPolicy Bypass -File setup.ps1
$ErrorActionPreference = "Stop"
Set-Location -Path $PSScriptRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "Node.js isn't installed. Install it with:  winget install OpenJS.NodeJS.LTS  then open a new window and run this again." -ForegroundColor Yellow
  exit 1
}
node setup.mjs
