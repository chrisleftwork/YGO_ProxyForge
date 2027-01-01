#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

install_requirements() {
  if command -v uv >/dev/null 2>&1; then
    uv pip install --python .venv/bin/python "$@"
  else
    .venv/bin/python -m pip install "$@"
  fi
}

if [ ! -x ".venv/bin/python" ]; then
  echo "[1/2] Creazione ambiente virtuale locale..."
  if command -v uv >/dev/null 2>&1; then
    uv venv --python 3.12
  elif command -v python3 >/dev/null 2>&1; then
    python3 -m venv .venv
  else
    echo "[ERRORE] Python 3 o uv non trovato. Installa Python 3.10+ o uv e riprova."
    exit 1
  fi
fi

if [ "${1:-}" = "--cutout" ]; then
  if ! .venv/bin/python -c 'import sys; sys.exit(sys.version_info < (3, 12))'; then
    echo "CutOut automatic models require a Python 3.12+ environment with compatible wheels."
    echo "Move the existing .venv folder aside, create a new .venv with Python 3.12+, and rerun this command."
    exit 1
  fi
  install_requirements --only-binary=:all: -r requirements-cutout.txt
  exit 0
fi

if [ ! -f ".venv/.deps_installed" ]; then
  echo "[2/2] Installazione dipendenze Python (solo al primo avvio)..."
  install_requirements -r requirements.txt
  touch .venv/.deps_installed
elif ! .venv/bin/python -c 'import importlib.util, sys; sys.exit(importlib.util.find_spec("python_multipart") is None)'; then
  if ! PIP_RETRIES=0 PIP_TIMEOUT=5 PIP_NO_INPUT=1 UV_HTTP_RETRIES=0 UV_HTTP_TIMEOUT=5 install_requirements -r requirements.txt; then
    echo "CutOut inference and native PNG export need the local dependency update. Retry when online."
  fi
fi

exec .venv/bin/python run_local.py
