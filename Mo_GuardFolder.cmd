@echo off
title GuardFolder (127.0.0.1:4105)
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Chua tim thay Node.js. Cai Node.js 18 tro len, sau do thu lai.
  pause
  exit /b 1
)
node server.js
if errorlevel 1 pause
