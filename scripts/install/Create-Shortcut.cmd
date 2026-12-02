@echo off
setlocal
start "" "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0app\desktop\SuperPM-Desktop.ps1" -InstallRoot "%~dp0." -CreateShortcut %*
exit /b %ERRORLEVEL%
