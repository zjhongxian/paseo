@echo off
setlocal
pushd "%~dp0" || exit /b 1
echo Building Paseo Desktop (debug, Windows x64)...
call npm.cmd run build:desktop:debug
set "result=%errorlevel%"
if "%result%"=="0" (
    echo Build complete: "%CD%\packages\desktop\release\debug\win-unpacked\Paseo.exe"
) else (
    echo Build failed with exit code %result%. See the errors above.
)
popd
if /i not "%~1"=="--no-pause" pause
exit /b %result%
