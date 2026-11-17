#!/usr/bin/env bash
# Start OPTCG Vault. Default http://localhost:8765 – pick another port with: ./run.sh 9000
set -e
cd "$(dirname "$0")"
PORT="${1:-${PORT:-8765}}"
if [ ! -d .venv ]; then
  python3 -m venv .venv
  .venv/bin/pip install -r requirements.txt
fi
echo "OPTCG Vault -> open http://localhost:$PORT"
exec .venv/bin/uvicorn app.main:app --host 0.0.0.0 --port "$PORT"
