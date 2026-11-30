@echo off
chcp 65001 >nul
title ดึงข้อมูล Tableau (Cons-Output) ลง Google Sheet (แท็บ con out) อัตโนมัติ
cd /d "%~dp0"

echo ============================================================================
echo   ระบบดึงข้อมูล Tableau (Cons-Output) ลง Google Sheet (แท็บ con out) อัตโนมัติ
echo ============================================================================
echo.

:: ตรวจสอบว่ามี Python ติดตั้งในเครื่องหรือยัง
where python >nul 2>nul
if %errorlevel% equ 0 (
    python -V >nul 2>nul
    if %errorlevel% equ 0 (
        goto :RUN_PYTHON
    )
)

where py >nul 2>nul
if %errorlevel% equ 0 (
    py -V >nul 2>nul
    if %errorlevel% equ 0 (
        py sync_tableau_to_gsheet.py
        pause
        exit /b
    )
)

echo [ระบบ] ยังไม่พบ Python ในเครื่อง กำลังติดตั้ง Python 3.12 อัตโนมัติผ่าน Winget...
winget install -e --id Python.Python.3.12 --accept-package-agreements --accept-source-agreements
if %errorlevel% equ 0 (
    set "PATH=%LOCALAPPDATA%\Programs\Python\Python312;%LOCALAPPDATA%\Programs\Python\Python312\Scripts;%PATH%"
    goto :RUN_PYTHON
)

echo.
echo [แจ้งเตือน] กรุณาติดตั้ง Python จาก https://www.python.org/downloads/ (ติ๊กถูก Add Python to PATH)
pause
exit /b

:RUN_PYTHON
python sync_tableau_to_gsheet.py
echo.
pause
