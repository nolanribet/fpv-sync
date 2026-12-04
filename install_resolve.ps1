# FPV Sync installer for DaVinci Resolve (Windows). Run install_resolve.bat, or:
#   powershell -ExecutionPolicy Bypass -File install_resolve.ps1 [-AllUsers]
# Free and Studio versions alike.
[CmdletBinding()]
param(
    [string]$Destination = (Join-Path $env:APPDATA 'FPV Sync'),
    [switch]$AllUsers,           # put the menu entry in ProgramData (every Windows user; needs an admin prompt)
    [string]$Python = ''         # use this python.exe instead of looking for one
)
$ErrorActionPreference = 'Stop'
$engineSrc = Join-Path $PSScriptRoot 'fpvsync'
$resolveSrc = Join-Path $PSScriptRoot 'resolve'
function Say($msg, $color = 'Gray') { Write-Host $msg -ForegroundColor $color }

Say "`nFPV Sync - installing for DaVinci Resolve`n" Cyan

if (-not (Test-Path (Join-Path $engineSrc 'fpvsync.py')) -or -not (Test-Path (Join-Path $resolveSrc 'fpvsync_resolve'))) {
    Say "Can't find the 'fpvsync' and 'resolve' folders next to this script. Unzip the whole download first." Red
    exit 1
}

# 1. Python 3.10+ (64-bit) with numpy
# python and pip print warnings as normal output; Windows PowerShell would take those for script errors and
# stop. So run them here, keep their output, and judge by exit code.
function Invoke-Program([string]$exe, [string[]]$argv) {
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & $exe @argv 2>&1 | ForEach-Object { "$_" }
        $code = $LASTEXITCODE
    } catch {
        $out = @("$_"); $code = 9009                  # program not found
    } finally {
        $ErrorActionPreference = $old
    }
    return @{ code = $code; out = @($out) }
}
function Find-Python {
    $tries = @(
        @{ exe = 'py'; pre = @('-3') },
        @{ exe = 'python'; pre = @() },
        @{ exe = 'python3'; pre = @() }
    )
    foreach ($t in $tries) {
        $r = Invoke-Program $t.exe (@($t.pre) + @('-c', 'import sys; print(sys.executable)'))
        if ($r.code -eq 0 -and $r.out.Count) {
            $exe = "$($r.out[-1])".Trim()
            # skip the Microsoft Store placeholder that only opens the Store
            if ((Test-Path $exe) -and ($exe -notmatch 'WindowsApps')) { return $exe }
        }
    }
    return $null
}
$py = if ($Python) { $Python } else { Find-Python }
if (-not $py) {
    Say "[!!] Python 3 not found. Install Python 3.10 or newer, 64-bit, from https://www.python.org/downloads/" Yellow
    Say "     (tick 'Add python.exe to PATH'), then run install_resolve.bat again." Yellow
} else {
    $v = Invoke-Program $py @('-c', 'import sys, struct; print(sys.version_info >= (3, 10), struct.calcsize("P") * 8, sys.version.split()[0])')
    $parts = "$($v.out[-1])".Trim().Split(' ')
    if ($parts[0] -ne 'True') { Say "[!!] $py is Python $($parts[2]): FPV Sync needs 3.10 or newer." Yellow }
    if ($parts[1] -ne '64') { Say "[!!] $py is 32-bit: DaVinci Resolve only works with 64-bit Python." Yellow }
    $req = Join-Path $PSScriptRoot 'requirements.txt'
    if ((Invoke-Program $py @('-c', 'import numpy')).code -ne 0) {
        Say "     Installing numpy for $py (this can take a minute) ..."
        $r = Invoke-Program $py @('-m', 'pip', 'install', '--user', '-r', $req)
        if ($r.code -ne 0) { $r = Invoke-Program $py @('-m', 'pip', 'install', '-r', $req) }
        if ($r.code -ne 0) { $r.out | Select-Object -Last 4 | ForEach-Object { Say "     $_" } }
    }
    if ((Invoke-Program $py @('-c', 'import numpy')).code -eq 0) { Say "[ok] Python $($parts[2]) with numpy: $py" Green }
    else { Say "[!!] numpy didn't install. Open a terminal and run:  `"$py`" -m pip install numpy" Yellow }
    if ((Invoke-Program $py @('-c', 'import tkinter')).code -ne 0) {
        Say "[..] This Python has no tkinter: in the free Resolve the window can't open. Reinstall Python with 'tcl/tk' ticked." Yellow
    }
}

# 2. Copy FPV Sync (an update keeps your settings, the remembered cameras and the analysis cache)
if ((Test-Path $Destination) -and ((Get-Item $Destination -Force).Attributes -match 'ReparsePoint')) {
    Say "$Destination is a link to a development copy; leaving it alone." Yellow
    exit 1
}
$engine = Join-Path $Destination 'engine'
$data = Join-Path $Destination 'data'
New-Item -ItemType Directory -Force -Path $engine, $data | Out-Null
$keepConfig = Test-Path (Join-Path $engine 'config.json')
Get-ChildItem $engineSrc -File | Where-Object {
    ($_.Extension -in '.py', '.npy') -or ($_.Name -eq 'config.json' -and -not $keepConfig)
} | Copy-Item -Destination $engine -Force
$pkg = Join-Path $Destination 'fpvsync_resolve'
if (Test-Path $pkg) { Remove-Item $pkg -Recurse -Force }        # no stale modules from an older version
Copy-Item (Join-Path $resolveSrc 'fpvsync_resolve') -Destination $Destination -Recurse -Force
Get-ChildItem $pkg -Recurse -Directory -Filter '__pycache__' | Remove-Item -Recurse -Force
Say "[ok] FPV Sync copied to $Destination" Green
if ($py) {
    $cfgPath = Join-Path $engine 'config.json'
    $cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json
    $cfg.python = $py
    [IO.File]::WriteAllText($cfgPath, ($cfg | ConvertTo-Json -Depth 5))
}

# what the Premiere panel already learnt (cameras, DVR fonts, PiP presets, analysis cache): copied once, so footage
# it has read is fast here too
$premiere = Join-Path $env:APPDATA 'Adobe\CEP\extensions\fpvsync'
if ((Test-Path $premiere) -and -not (Test-Path (Join-Path $data 'detect_cache.json'))) {
    foreach ($n in 'detect_cache.json', 'camera_roles.json', 'dvr_kinds.json', 'panel_settings.json', 'machine.json', 'cache') {
        $p = Join-Path $premiere $n
        if (Test-Path $p) { Copy-Item $p -Destination $data -Recurse -Force }
    }
    Say "[ok] Settings and analysis cache taken over from the Premiere panel" Green
}

# 3. The menu entry: Workspace > Scripts > FPV Sync
$base = if ($AllUsers) { Join-Path $env:PROGRAMDATA 'Blackmagic Design\DaVinci Resolve\Fusion\Scripts\Utility' }
        else { Join-Path $env:APPDATA 'Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility' }
try {
    New-Item -ItemType Directory -Force -Path $base | Out-Null
    $script = [IO.File]::ReadAllText((Join-Path $resolveSrc 'FPV Sync.py'))
    $script = $script.Replace('__FPVSYNC_HOME__', $Destination)
    [IO.File]::WriteAllText((Join-Path $base 'FPV Sync.py'), $script, (New-Object System.Text.UTF8Encoding($false)))
    Say "[ok] Menu entry added: $base\FPV Sync.py" Green
} catch {
    Say "[!!] Couldn't write to $base ($_). For -AllUsers, run the installer as administrator." Yellow
}

# 4. ffmpeg and ffprobe
$ff = Get-Command ffmpeg -ErrorAction SilentlyContinue
$fp = Get-Command ffprobe -ErrorAction SilentlyContinue
if ($ff -and $fp) { Say "[ok] ffmpeg found: $($ff.Source)" Green }
else {
    Say "[!!] ffmpeg isn't installed (or not on PATH). Easiest: open a terminal and run" Yellow
    Say "         winget install Gyan.FFmpeg" Yellow
    Say "     then restart the PC (or at least Resolve) so it's found." Yellow
}

Say "`nDone. Restart DaVinci Resolve, open a project, then in its top menu bar:  Workspace > Scripts > FPV Sync" Cyan
Say "Without Resolve:  `"$py`" -m fpvsync_resolve --gui   (run from $Destination)`n" Cyan
