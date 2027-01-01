@echo off
setlocal
cd /d "%~dp0"

set "PY_CMD="
where py >nul 2>nul && set "PY_CMD=py -3"
if "%PY_CMD%"=="" (
    where python >nul 2>nul && set "PY_CMD=python"
)

if "%PY_CMD%"=="" (
    echo [ERRORE] Python 3.10+ non trovato nel sistema.
    echo Scaricalo da https://www.python.org/downloads/ (spunta "Add python.exe to PATH"^)
    echo oppure installalo con: winget install Python.Python.3.12
    pause
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo [1/2] Creazione ambiente virtuale locale...
    %PY_CMD% -m venv .venv
    if errorlevel 1 (
        echo Impossibile creare .venv.
        pause
        exit /b 1
    )
)

if /I "%~1"=="--cutout" (
    ".venv\Scripts\python.exe" -c "import sys; sys.exit(0 if sys.version_info >= (3, 12) else 1)"
    if errorlevel 1 (
        echo CutOut automatic models require a Python 3.12+ environment with compatible wheels.
        echo Move the existing .venv folder aside, create a new .venv with Python 3.12+, and rerun this command.
        exit /b 1
    )
    ".venv\Scripts\python.exe" -m pip install --only-binary=:all: -r requirements-cutout.txt
    if errorlevel 1 exit /b 1
    exit /b 0
)

if not exist ".venv\.deps_installed" (
    echo [2/2] Installazione librerie Python ^(solo al primo avvio^)...
    ".venv\Scripts\python.exe" -m pip install --upgrade pip
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt
    if errorlevel 1 (
        echo Errore durante l'installazione delle dipendenze.
        pause
        exit /b 1
    )
    type nul > ".venv\.deps_installed"
) else (
    ".venv\Scripts\python.exe" -c "import importlib.util, sys; sys.exit(importlib.util.find_spec('python_multipart') is None)"
    if errorlevel 1 (
        ".venv\Scripts\python.exe" -m pip install --retries 0 --timeout 5 --no-input -r requirements.txt
        if errorlevel 1 echo CutOut inference and native PNG export need the local dependency update. Retry when online.
    )
)

".venv\Scripts\python.exe" run_local.py
pause
