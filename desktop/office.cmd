@echo off
"%~dp0runtime\node\node.exe" "%~dp0app\scripts\office-host.cjs" %*
exit /b %errorlevel%
