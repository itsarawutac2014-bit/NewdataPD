@echo off
chcp 65001 >nul
title ระบบดึงข้อมูล Tableau (Cons-Output ทุก 4 ชม. + WASTE ย้อนหลัง 3 วัน ทุก 8 ชม.) ลง Google Sheet
cd /d "%~dp0"

echo ====================================================================================
echo   ระบบดึงข้อมูล Tableau ลง Google Sheet อัตโนมัติ
echo   1. หน้า Cons-Output : ดึงทั้งเดือนปัจจุบัน -> วางในแท็บ "con out" (ทุก 4 ชั่วโมง)
echo   2. หน้า WASTE       : ดึงย้อนหลัง 3 วัน (ไม่ดึงวันนี้) -> วางในแท็บ "Waste " (ทุก 8 ชั่วโมง)
echo ====================================================================================
echo.

:: ตรวจสอบว่ามี Python ติดตั้งในเครื่องหรือยัง
where python >nul 2>nul
if %errorlevel% equ 0 (
    python -V >nul 2>nul
    if %errorlevel% equ 0 (
        goto :MENU
    )
)

where py >nul 2>nul
if %errorlevel% equ 0 (
    py -V >nul 2>nul
    if %errorlevel% equ 0 (
        set "PY_CMD=py"
        goto :MENU_WITH_CMD
    )
)

echo [ระบบ] ยังไม่พบ Python ในเครื่อง กำลังติดตั้ง Python 3.12 อัตโนมัติผ่าน Winget...
winget install -e --id Python.Python.3.12 --accept-package-agreements --accept-source-agreements
if %errorlevel% equ 0 (
    set "PATH=%LOCALAPPDATA%\Programs\Python\Python312;%LOCALAPPDATA%\Programs\Python\Python312\Scripts;%PATH%"
    goto :MENU
)

echo.
echo [แจ้งเตือน] กรุณาติดตั้ง Python จาก https://www.python.org/downloads/ (ติ๊กถูก Add Python to PATH)
pause
exit /b

:MENU
set "PY_CMD=python"

:MENU_WITH_CMD
echo เลือกรูปแบบการทำงาน:
echo   [1] ดึงข้อมูลทั้ง 2 หน้าทันที 1 รอบ แล้วเปิดโหมดรันอัตโนมัติ (Cons-Output ทุก 4 ชม. / WASTE ทุก 8 ชม.)
echo   [2] ดึงเฉพาะหน้า Cons-Output (ทั้งเดือนปัจจุบัน) ทันที 1 รอบ
echo   [3] ดึงเฉพาะหน้า WASTE (ย้อนหลัง 3 วัน ไม่รวมวันนี้) ทันที 1 รอบ
echo   [4] ติดตั้งเวลาอัตโนมัติลงใน Windows Task Scheduler (ให้คอมรันเองเบื้องหลังทุก 4 และ 8 ชม.)
echo.
set /p choice="พิมพ์เลข 1-4 (หรือกด Enter เพื่อเลือก [1]): "

if "%choice%"=="" set "choice=1"
if "%choice%"=="1" (
    %PY_CMD% sync_tableau_to_gsheet.py --loop
) else if "%choice%"=="2" (
    %PY_CMD% sync_tableau_to_gsheet.py --mode con-out
) else if "%choice%"=="3" (
    %PY_CMD% sync_tableau_to_gsheet.py --mode waste
) else if "%choice%"=="4" (
    %PY_CMD% sync_tableau_to_gsheet.py --install-schedule
    %PY_CMD% sync_tableau_to_gsheet.py
) else (
    %PY_CMD% sync_tableau_to_gsheet.py --loop
)

echo.
pause
