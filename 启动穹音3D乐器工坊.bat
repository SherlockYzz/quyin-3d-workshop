@chcp 936 >nul
@echo off
setlocal
set PORT=19001
set PY=python
where python >nul 2>nul
if errorlevel 1 if exist "F:\开发工具\VSCode\tools\python\python.exe" set PY=F:\开发工具\VSCode\tools\python\python.exe
netstat -ano | findstr /R /C:"127\.0\.0\.1:%PORT% .*LISTENING" >nul
if errorlevel 1 (
  echo 正在启动 穹音 3D 乐器工坊 本地服务 (端口 %PORT%)...
  start "QuYin 3D Workshop (%PORT%)" /min "%PY%" "%~dp0serve_workshop.py" %PORT%
  timeout /t 1 /nobreak >nul
) else (
  echo 检测到端口 %PORT% 服务已运行。
)
start "" "http://127.0.0.1:%PORT%/"
