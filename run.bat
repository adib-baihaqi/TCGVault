@echo off
REM Start OPTCG Vault. Default http://localhost:8765 - pick another port with: run.bat 9000
cd /d %~dp0
set PORT=%1
if "%PORT%"=="" set PORT=8765
if not exist .venv (
  python -m venv .venv
  .venv\Scripts\pip install -r requirements.txt
)
echo OPTCG Vault -^> open http://localhost:%PORT%
.venv\Scripts\uvicorn app.main:app --host 0.0.0.0 --port %PORT%
