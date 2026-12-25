# FrontierNav server log, live (Ctrl+C to stop). Older lines: Cloudflare dashboard > Workers & Pages > frontiernav > Logs.
#   powershell -ExecutionPolicy Bypass -File logs.ps1                 everything
#   powershell -ExecutionPolicy Bypass -File logs.ps1 -Find relay     only lines containing "relay" (a handle, a trace id, ...)
param([string]$Find = "")
Set-Location $PSScriptRoot
if (-not (Test-Path node_modules)) { npm install --no-audit --no-fund | Out-Null }
if ($Find) { npx wrangler tail frontiernav --format pretty --search $Find }
else { npx wrangler tail frontiernav --format pretty }
