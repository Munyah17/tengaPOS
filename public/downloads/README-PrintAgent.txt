TengaPOS Print Agent - quick setup (Windows till)
================================================

1. Extract this zip to any folder.
2. Double-click Install-TengaPOS-PrintAgent.bat
   (If Windows SmartScreen warns, click "More info" -> "Run anyway".
    No admin rights are needed.)
3. In TengaPOS: Settings -> Receipts Config -> pick your printer under
   "Windows Printer", or enter its COM port if it's Bluetooth-paired.

Uninstall: delete the "TengaPOSPrintAgent" entry under
HKCU\Software\Microsoft\Windows\CurrentVersion\Run and the folder
%LOCALAPPDATA%\TengaPOS\PrintAgent.
