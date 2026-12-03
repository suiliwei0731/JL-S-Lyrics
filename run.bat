@echo off
cd /d "%~dp0kugou"
python app.py
if errorlevel 1 pause
