@echo off
setlocal
pushd "%~dp0" || exit /b 1
node -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exit(major > 22 || (major === 22 && minor >= 16) ? 0 : 1)" 2>nul
if errorlevel 1 (
    echo Node.js 22.16.0 or newer is required. Check your PATH.
    set "result=1"
    goto finish
)
if not defined ELECTRON_BUILDER_CACHE if exist "%~dp0..\eb-cache\" for %%D in ("%~dp0..\eb-cache") do set "ELECTRON_BUILDER_CACHE=%%~fD"
node -p "'Using ' + process.execPath + ' ' + process.version"
echo Building Paseo Desktop (release, Windows x64)...
call npm.cmd run build:desktop -- --publish never --win portable --x64 -c.win.artifactName=Paseo-Portable-${version}-${arch}.${ext}
set "result=%errorlevel%"
if "%result%"=="0" (
    echo Build complete: "%CD%\packages\desktop\release\Paseo-Portable-*-x64.exe"
) else (
    echo Build failed with exit code %result%. See the errors above.
)
:finish
popd
if /i not "%~1"=="--no-pause" pause
exit /b %result%
