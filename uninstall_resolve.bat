@echo off
rem Removes FPV Sync from DaVinci Resolve's Scripts menu. Your settings and the analysis cache stay in
rem %APPDATA%\FPV Sync\data; run  uninstall_resolve.bat purge  to remove them too.
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$purge = '%1' -eq 'purge';" ^
  "foreach ($d in (Join-Path $env:APPDATA 'Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility'), (Join-Path $env:PROGRAMDATA 'Blackmagic Design\DaVinci Resolve\Fusion\Scripts\Utility')) {" ^
  "  $f = Join-Path $d 'FPV Sync.py'; if (Test-Path $f) { Remove-Item $f -Force; 'Removed ' + $f } };" ^
  "$h = Join-Path $env:APPDATA 'FPV Sync';" ^
  "if (Test-Path $h) {" ^
  "  if ($purge) { Remove-Item $h -Recurse -Force; 'Removed ' + $h }" ^
  "  else { Get-ChildItem $h | Where-Object { $_.Name -ne 'data' } | Remove-Item -Recurse -Force; 'FPV Sync removed (settings and cache kept in ' + $h + '\data).' }" ^
  "} else { 'FPV Sync is not installed.' }"
echo.
pause
