@echo off
rem Installs everything into the .venv folder here. Run it once.
cd /d "%~dp0"
where py >nul 2>nul && (py -3 -m venv .venv) || (python -m venv .venv)
if not exist ".venv\Scripts\python.exe" (
    echo.
    echo Python wasn't found. Install it from https://www.python.org/downloads/ and run this again.
    pause
    exit /b 1
)
".venv\Scripts\python.exe" -m pip install --upgrade pip
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 (
    echo.
    echo Something went wrong while installing: see the message above.
    pause
    exit /b 1
)
echo.
echo Done. Now start run.bat.
pause
