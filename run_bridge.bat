@echo off
chcp 65001 >nul
cd /d "%~dp0"
title GXClipboardBridge - GX Works2 12-Column Ladder AI Bridge

if exist "%LocalAppData%\Microsoft\dotnet\dotnet.exe" set "PATH=%LocalAppData%\Microsoft\dotnet;%PATH%"
if exist "%LocalAppData%\agy\bin" set "PATH=%LocalAppData%\agy\bin;%PATH%"
if exist "%UserProfile%\.gemini\bin" set "PATH=%UserProfile%\.gemini\bin;%PATH%"

echo ====================================================
echo   GXClipboardBridge (GX2 12-Column + AI Chatbot)
echo   URL: http://127.0.0.1:18080/
echo ====================================================

dotnet --list-sdks >nul 2>&1
if %errorlevel%==0 (
    echo [INFO] .NET SDK detected. Building and starting...
    dotnet run
    goto :end
)

if exist "bin\Debug\net8.0-windows\GXClipboardBridge.exe" (
    echo [INFO] Running pre-built GXClipboardBridge.exe ...
    "bin\Debug\net8.0-windows\GXClipboardBridge.exe"
    goto :end
)

if exist "GXClipboardBridge.exe" (
    echo [INFO] Running GXClipboardBridge.exe ...
    "GXClipboardBridge.exe"
    goto :end
)

echo [ERROR] .NET SDK or GXClipboardBridge.exe not found.
:end
pause