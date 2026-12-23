@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在安装本地代码签名证书信任（当前用户）...
certutil -user -addstore -f "Root" "%~dp0HongGuoDesktop-CodeSigning.cer" >nul
certutil -user -addstore -f "TrustedPublisher" "%~dp0HongGuoDesktop-CodeSigning.cer" >nul
echo 正在解除下载文件锁定...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-ChildItem -LiteralPath '%~dp0' -Recurse -File -ErrorAction SilentlyContinue | Unblock-File"
echo 正在启动 HongGuoDesktop...
start "" "%~dp0HongGuoDesktop.exe"
exit /b 0
