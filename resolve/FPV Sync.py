"""FPV Sync for DaVinci Resolve: Workspace > Scripts > FPV Sync.

This file only finds the installed FPV Sync (install_resolve.ps1 writes its folder below) and opens its window:
Resolve's own UI where it has one (UIManager), else a tkinter window. Both build the timeline in the open project,
or write an FCPXML file for File > Import > Timeline.
"""
import os
import sys
import traceback

FPVSYNC_HOME = r"__FPVSYNC_HOME__"           # filled in by the installer


def _home():
    cands = [os.environ.get("FPVSYNC_HOME", ""), FPVSYNC_HOME,
             os.path.join(os.environ.get("APPDATA", ""), "FPV Sync")]
    try:                                       # development copy: this file sits in the repository's resolve/
        cands.append(os.path.dirname(os.path.abspath(__file__)))
    except NameError:
        pass
    for c in cands:
        if c and os.path.isdir(os.path.join(c, "fpvsync_resolve")):
            return c
    return None


def _globals():
    g = globals()
    res = g.get("resolve")
    fu = g.get("fusion") or g.get("fu")
    if res is None:
        app = g.get("app") or fu
        try:
            res = app.GetResolve() if app is not None else None
        except Exception:
            res = None
    if fu is None and res is not None:
        try:
            fu = res.Fusion()
        except Exception:
            fu = None
    return res, fu, g.get("bmd")


def main():
    home = _home()
    if not home:
        print("FPV Sync isn't installed: run install_resolve.bat again.")
        return
    if home not in sys.path:
        sys.path.insert(0, home)
    from fpvsync_resolve import paths
    resolve, fusion, bmd = _globals()
    paths.log(f"opened from Resolve (python {sys.version.split()[0]}, resolve api: {resolve is not None})")
    try:
        from fpvsync_resolve import ui_uimanager
        if bmd is not None and ui_uimanager.available(fusion):
            return ui_uimanager.run(resolve, fusion, bmd)
    except Exception:
        paths.log("UIManager window failed, tkinter instead:\n" + traceback.format_exc())
    try:
        from fpvsync_resolve import ui_tk
    except ImportError:                        # no tkinter in this Python: the window in its own process
        import subprocess
        cfg = paths.load_config()
        subprocess.Popen([paths.python_exe(cfg), "-m", "fpvsync_resolve", "--gui"], cwd=home,
                         creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        print("FPV Sync opened in its own window (FCPXML output: File > Import > Timeline).")
        return
    ui_tk.run(resolve)


try:
    main()
except Exception:
    print(traceback.format_exc())
    try:
        from fpvsync_resolve import paths as _p
        _p.log("FPV Sync.py failed:\n" + traceback.format_exc())
    except Exception:
        pass
