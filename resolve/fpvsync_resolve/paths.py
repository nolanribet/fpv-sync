"""Where things are.

Installed (install_resolve.ps1):            Development copy (this repository):
  %APPDATA%\\FPV Sync\\                          resolve\\
    fpvsync_resolve\\   this package               fpvsync_resolve\\
    engine\\            fpvsync.py, *.npy,      fpvsync\\   (the Premiere panel's folder: same engine)
                       config.json
    data\\              cache, roles, settings, logs (FPVSYNC_DATA for the engine)
"""
import datetime
import json
import os
import shutil
import sys

PKG_DIR = os.path.dirname(os.path.abspath(__file__))
APP_DIR = os.path.dirname(PKG_DIR)


def engine_dir():
    env = os.environ.get("FPVSYNC_ENGINE")
    if env:
        return env if os.path.isdir(env) else os.path.dirname(env)
    inst = os.path.join(APP_DIR, "engine")
    if os.path.exists(os.path.join(inst, "fpvsync.py")):
        return inst
    return os.path.join(os.path.dirname(APP_DIR), "fpvsync")      # repository: resolve/../fpvsync


def engine_script():
    return os.path.join(engine_dir(), "fpvsync.py")


def data_dir():
    """The engine's writable folder (cache, learnt camera roles, logs) and this package's settings."""
    d = os.environ.get("FPVSYNC_DATA")
    if not d:
        installed = os.path.exists(os.path.join(APP_DIR, "engine", "fpvsync.py"))
        d = os.path.join(APP_DIR, "data") if installed else engine_dir()
    os.makedirs(d, exist_ok=True)
    return d


def settings_file():
    """The PiP layouts and presets: the same file format as the Premiere panel's panel_settings.json."""
    return os.path.join(data_dir(), "panel_settings.json")


def resolve_settings_file():
    return os.path.join(data_dir(), "resolve_settings.json")


def load_config():
    cfg = {"python": "python", "dvr": "orqa", "action": "", "lead": 1, "prior_window": 30, "gap": 30}
    try:
        with open(os.path.join(engine_dir(), "config.json"), encoding="utf-8") as fh:
            cfg.update(json.load(fh))
    except Exception:
        pass
    return cfg


def python_exe(cfg=None):
    """The system Python that runs the analysis (it needs numpy). Never Resolve's own executable."""
    cfg = cfg or load_config()
    py = cfg.get("python") or "python"
    if os.path.isabs(py) and os.path.exists(py):
        return py
    exe = os.path.basename(sys.executable or "").lower()
    if exe.startswith("python") and os.path.exists(sys.executable):
        return sys.executable                   # run from a terminal / the tkinter window
    if not shutil.which(py) and os.name == "nt" and shutil.which("py"):
        return "py"                             # the Windows Python launcher
    return py


def load_settings():
    try:
        with open(resolve_settings_file(), encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:
        return {}


def save_settings(d):
    try:
        tmp = resolve_settings_file() + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(d, fh, indent=1)
        os.replace(tmp, resolve_settings_file())
    except Exception as e:
        log(f"settings not saved: {e}")


def log(line):
    try:
        with open(os.path.join(data_dir(), "resolve_log.txt"), "a", encoding="utf-8") as fh:
            fh.write(datetime.datetime.now().isoformat(timespec="seconds") + "  " + str(line) + "\n")
    except Exception:
        pass
