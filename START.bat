@echo off
cd /d %~dp0
if not exist node_modules (
  echo Packages install ho rahe hain, thoda wait karo...
  call npm install
)
start "" cmd /c "timeout /t 3 >nul & start http://localhost:5173"
npm run dev
pause
