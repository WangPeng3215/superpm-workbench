@echo off
setlocal
set "SUPERPM_AUTOSTART_MANAGER=%~dp0app\autostart\Manage-Autostart.ps1"
if not exist "%SUPERPM_AUTOSTART_MANAGER%" set "SUPERPM_AUTOSTART_MANAGER=%~dp0Manage-Autostart.ps1"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%SUPERPM_AUTOSTART_MANAGER%" -Action Disable %*
set "SUPERPM_AUTOSTART_EXIT=%ERRORLEVEL%"
if not defined SUPERPM_NO_PAUSE pause
exit /b %SUPERPM_AUTOSTART_EXIT%
