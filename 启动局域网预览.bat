@chcp 936 >nul
@echo off
setlocal EnableExtensions EnableDelayedExpansion
title 穹音 3D 乐器工坊 · 局域网联机预览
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
  echo.
  pause
  exit /b 1
)

echo ================================================================
echo  穹音 3D 乐器工坊 · 局域网预览模式 ^(0.0.0.0:%PORT%^)
echo  同一 Wi-Fi 下的手机/平板可直接访问下方局域网地址
echo  提示: 关闭本窗口即可停止局域网服务
echo ================================================================
echo.
if "%PY_CMD%"=="py -3" (
  py -3 "%~dp0serve_workshop.py" --lan %PORT%
) else (
  "%PY_CMD%" "%~dp0serve_workshop.py" --lan %PORT%
)
if errorlevel 1 (
  echo.
  echo [错误] 局域网服务启动失败，请检查端口 %PORT% 是否被占用。
  pause
)
endlocal
