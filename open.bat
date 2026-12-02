@echo off
REM Open TCGVault: starts the server if it isn't running, then opens it in the browser.
cd /d %~dp0
powershell -NoProfile -Command "try { Invoke-WebRequest http://127.0.0.1:8765 -UseBasicParsing -TimeoutSec 2 | Out-Null; exit 0 } catch { exit 1 }"
if errorlevel 1 (
  echo Starting TCGVault...
  start "TCGVault server" /min cmd /c "%~dp0run.bat"
  powershell -NoProfile -Command "for ($i=0; $i -lt 60; $i++) { try { Invoke-WebRequest http://127.0.0.1:8765 -UseBasicParsing -TimeoutSec 2 | Out-Null; exit 0 } catch { Start-Sleep 1 } }; exit 1"
)
start "" http://localhost:8765
