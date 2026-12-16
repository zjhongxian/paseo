@echo off
setlocal
pushd "%~dp0" || exit /b 1
echo Building Paseo Desktop (release, Windows x64)...
call npm.cmd run build:desktop -- --publish never --win portable --x64 -c.win.artifactName=Paseo-Portable-${version}-${arch}.${ext}
set "result=%errorlevel%"
if "%result%"=="0" (
    echo Build complete: "%CD%\packages\desktop\release\Paseo-Portable-*-x64.exe"
) else (
    echo Build failed with exit code %result%. See the errors above.
)
popd
if /i not "%~1"=="--no-pause" pause
exit /b %result%
