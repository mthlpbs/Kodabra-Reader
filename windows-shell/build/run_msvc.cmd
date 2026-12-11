@echo off
call "C:\BuildTools\Orbit\VC\Auxiliary\Build\vcvars64.bat" >nul
if errorlevel 1 exit /b 1
rc.exe /nologo /i build /fo build\kodabra_thumb.res build\kodabra_thumb.rc
if errorlevel 1 exit /b 1
cl /nologo /utf-8 /std:c++20 /O2 /MT /EHsc /W3 /DUNICODE /D_UNICODE /DNOMINMAX /Fobuild\obj\ /LD kodabra-thumb\thumb_render.cpp kodabra-thumb\dllmain.cpp build\kodabra_thumb.res /Febuild\kodabra-thumb.dll /link /DEF:kodabra-thumb\kodabra_thumb.def ole32.lib oleaut32.lib windowscodecs.lib gdi32.lib shlwapi.lib runtimeobject.lib
if errorlevel 1 exit /b 1
cl /nologo /utf-8 /std:c++20 /O2 /MT /EHsc /W3 /DUNICODE /D_UNICODE /DNOMINMAX /Fobuild\obj\ kodabra-thumb\thumb_render.cpp kodabra-thumb\test_thumb.cpp /Febuild\test_thumb.exe /link ole32.lib oleaut32.lib windowscodecs.lib gdi32.lib shlwapi.lib runtimeobject.lib
if errorlevel 1 exit /b 1