@echo off
call "C:\BuildTools\Orbit\VC\Auxiliary\Build\vcvars64.bat" >nul
if errorlevel 1 exit /b 1
rc.exe /nologo /i build /fo build\kodabra_open.res build\kodabra_open.rc
if errorlevel 1 exit /b 1