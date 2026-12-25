@echo off
rem Double-click to build SC Ether Link 3 (in development) into the dist folder.
rem Edit the settings at the top of build-3.ps1 first.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-3.ps1"
pause
