@echo off
rem Starts Project Selia. Your AI server must be running too (see start-model.bat).
rem   OBS Browser Source: http://localhost:8090
rem   Control page:       http://localhost:8090/control
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" call "%~dp0setup.bat"
".venv\Scripts\python.exe" server.py
pause
