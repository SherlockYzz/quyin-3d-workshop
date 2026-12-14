@chcp 936 >nul
@echo off
setlocal EnableExtensions EnableDelayedExpansion
title 穹音 3D 乐器工坊 · 本地启动器
set "PORT=19001"
set "PY_CMD="

py -3 --version >nul 2>nul
if not errorlevel 1 set "PY_CMD=py -3"

if not defined PY_CMD (
  for /f "delims=" %%I in ('where python 2^>nul') do (
    if not defined PY_CMD (
      "%%I" --version >nul 2>nul
      if not errorlevel 1 set "PY_CMD=%%I"
    )
  )
)

if not defined PY_CMD (
  for /f "delims=" %%I in ('where python3 2^>nul') do (
    if not defined PY_CMD (
      "%%I" --version >nul 2>nul
      if not errorlevel 1 set "PY_CMD=%%I"
    )
  )
)

if not defined PY_CMD (
  echo.
  echo [错误] 未检测到可用的 Python 3 环境。
  echo 请先安装 Python 3.10 或更高版本（安装时勾选 Add Python to PATH），然后重新双击运行。
  echo 官网下载地址: https://www.python.org/downloads/
  echo.
  pause
  exit /b 1
)

netstat -ano | findstr /R /C:":%PORT% .*LISTENING" >nul 2>nul
if errorlevel 1 (
  echo 正在启动 穹音 3D 乐器工坊 本地服务 ^(端口 %PORT%^)...
  if "%PY_CMD%"=="py -3" (
    start "QuYin 3D Workshop (%PORT%)" /min py -3 "%~dp0serve_workshop.py" %PORT%
  ) else (
    start "QuYin 3D Workshop (%PORT%)" /min "%PY_CMD%" "%~dp0serve_workshop.py" %PORT%
  )
  set "READY=0"
  for /L %%N in (1,1,10) do (
    if "!READY!"=="0" (
      netstat -ano | findstr /R /C:":%PORT% .*LISTENING" >nul 2>nul
      if not errorlevel 1 (
        set "READY=1"
      ) else (
        ping -n 2 127.0.0.1 >nul
      )
    )
  )
) else (
  echo 检测到端口 %PORT% 服务已运行，直接打开浏览器...
)

start "" "http://127.0.0.1:%PORT%/"
endlocal
