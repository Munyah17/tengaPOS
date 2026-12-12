@echo off
rem TengaPOS Print Agent -- user-level installer, NO admin rights needed.
rem Run this file once on each Windows till that prints receipts.
set "DEST=%LOCALAPPDATA%\TengaPOS\PrintAgent"
if not exist "%DEST%" mkdir "%DEST%"
copy /y "%~dp0TengaPOS-PrintAgent.ps1" "%DEST%\" >nul
reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v TengaPOSPrintAgent /t REG_SZ /d "powershell.exe -WindowStyle Hidden -ExecutionPolicy Bypass -File \"%DEST%\TengaPOS-PrintAgent.ps1\"" /f >nul
start "" /min powershell -WindowStyle Hidden -ExecutionPolicy Bypass -File "%DEST%\TengaPOS-PrintAgent.ps1"
echo.
echo TengaPOS Print Agent installed and running.
echo It will start automatically every time you sign in to Windows.
echo You can now pick this PC's printers in TengaPOS Settings -^> Receipts Config.
echo.
pause
