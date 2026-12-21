@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_PATH="
for %%N in (node.exe) do set "nodePath=%%~$PATH:N"
if not defined nodePath (
  echo Weave setup requires Node.js 24.x on PATH. Node.js 25 and later are not supported yet. See INSTALL.ko.md.
  pause
  exit /b 1
)
"%nodePath%" "%~dp0Weave-Setup.cjs"
set "rc=%errorlevel%"
pause
exit /b %rc%
