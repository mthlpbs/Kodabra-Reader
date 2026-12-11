@echo off
call "C:\BuildTools\Orbit\VC\Auxiliary\Build\vcvars64.bat" >nul
if errorlevel 1 exit /b 1
rc.exe /nologo /i build /fo build\kodabra_setup.res build\kodabra_setup.rc
if errorlevel 1 exit /b 1
cl /nologo /utf-8 /std:c++20 /O2 /MT /EHsc /W3 /Ikodabra-thumb /DUNICODE /D_UNICODE /DNOMINMAX /Fobuild\obj_setup\ kodabra-setup\setup_core.cpp kodabra-setup\setup_ui.cpp build\kodabra_setup.res /Fedist\KodabraReader-Setup.exe /link /SUBSYSTEM:WINDOWS user32.lib gdi32.lib gdiplus.lib dwmapi.lib ole32.lib uuid.lib shell32.lib shlwapi.lib advapi32.lib
if errorlevel 1 exit /b 1
cl /nologo /utf-8 /std:c++20 /O2 /MT /EHsc /W3 /Ikodabra-thumb /DUNICODE /D_UNICODE /DNOMINMAX /Fobuild\obj_setup\ kodabra-setup\setup_core.cpp kodabra-setup\test_setup.cpp /Febuild\test_setup.exe /link user32.lib gdi32.lib gdiplus.lib dwmapi.lib ole32.lib uuid.lib shell32.lib shlwapi.lib advapi32.lib
if errorlevel 1 exit /b 1