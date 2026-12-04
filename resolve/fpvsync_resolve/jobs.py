"""Runs fpvsync.py the way the Premiere panel does (main.js runPython): a job.json in a fresh temp folder,
`python -u fpvsync.py --job job.json out.json`, progress and per-file events read line by line from its output,
Stop / Skip through files in that folder. It runs in the system Python (with numpy), not in Resolve's own.

Lines from the analysis:
  @@ <fraction> <eta s or -1> <label>     progress
  @@files [{"p": path, "r": role}, ...]   the files of the run
  @@ev {"p", "c", "s", "t", "d", "o"}     one step of one file (chip, state, text, done, other file)
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading

from . import paths as P

_PROGRESS = re.compile(r"^@@ ([\d.]+) (-?\d+) (.*)$")
_NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class Cancelled(Exception):
    pass


class Job:
    """One run of fpvsync.py. Start it with start() (a thread reads its output); poll done / result; or call
    run() to wait. Callbacks (called from the reader thread): on_progress(frac, eta, label), on_event(kind, obj),
    on_line(text) for anything else."""

    def __init__(self, job, on_progress=None, on_event=None, on_line=None, cfg=None):
        self.job = job
        self.cfg = cfg or P.load_config()
        self.on_progress, self.on_event, self.on_line = on_progress, on_event, on_line
        self.dir = tempfile.mkdtemp(prefix="fpvsync-")
        self.proc = None
        self.thread = None
        self.done = False
        self.result = None
        self.error = None
        self.stop_level = 0
        self.skipped = set()
        self.stderr = ""

    # ---- control
    def start(self):
        job_file, self.out_file = os.path.join(self.dir, "job.json"), os.path.join(self.dir, "out.json")
        with open(job_file, "w", encoding="utf-8") as fh:
            json.dump(self.job, fh)
        env = dict(os.environ, PYTHONIOENCODING="utf-8", FPVSYNC_DATA=P.data_dir())
        env.pop("PYTHONHOME", None)            # Resolve's own Python settings must not leak into the system one
        env.pop("PYTHONPATH", None)
        cmd = [P.python_exe(self.cfg), "-u", P.engine_script(), "--job", job_file, self.out_file]
        P.log("run: " + " ".join(cmd[:2]) + " ... " + str(self.job.get("mode", "sync")))
        self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env,
                                     creationflags=_NOWIN, text=True, encoding="utf-8", errors="replace")
        self.thread = threading.Thread(target=self._read, daemon=True)
        self.thread.start()
        threading.Thread(target=self._read_err, daemon=True).start()
        return self

    def run(self):
        """Start (if not yet) and wait: the result dict. Raises on cancel or no result."""
        if not self.proc:
            self.start()
        self.thread.join()
        if self.error:
            raise self.error
        return self.result

    def stop(self):
        """First call: read no more footage, line up what's analysed. Second call: cancel everything."""
        if self.done or not self.proc:
            return
        if self.stop_level == 0:
            self.stop_level = 1
            open(os.path.join(self.dir, "stop"), "w").write("1")
        else:
            self.stop_level = 2
            self._kill()

    def skip(self, path, on=True):
        """Skip (or un-skip) one file while it runs."""
        (self.skipped.add if on else self.skipped.discard)(path)
        tmp = os.path.join(self.dir, "skip.json.tmp")
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(sorted(self.skipped), fh)
        os.replace(tmp, os.path.join(self.dir, "skip.json"))

    def _kill(self):
        try:
            if os.name == "nt":                # the analysis may have started ffmpeg processes of its own
                subprocess.run(["taskkill", "/pid", str(self.proc.pid), "/T", "/F"], capture_output=True,
                               creationflags=_NOWIN)
            else:
                self.proc.kill()
        except Exception:
            pass

    # ---- output
    def _read_err(self):
        for line in self.proc.stderr:
            self.stderr += line

    def _read(self):
        try:
            for line in self.proc.stdout:
                line = line.rstrip("\r\n")
                if line:
                    self._line(line)
            self.proc.wait()
            if self.stop_level == 2:
                raise Cancelled("Cancelled: nothing was changed.")
            if not os.path.exists(self.out_file):
                raise RuntimeError(self.stderr.strip() or "no result from fpvsync.py")
            with open(self.out_file, encoding="utf-8") as fh:
                self.result = json.load(fh)
        except Exception as e:
            self.error = e
        finally:
            self.done = True
            shutil.rmtree(self.dir, ignore_errors=True)

    def _line(self, line):
        try:
            if line.startswith("@@files "):
                return self.on_event and self.on_event("files", json.loads(line[8:]))
            if line.startswith("@@ev "):
                return self.on_event and self.on_event("ev", json.loads(line[5:]))
        except ValueError:
            P.log("unreadable line from the analysis: " + line[:300])
            return
        m = _PROGRESS.match(line)
        if m:
            if self.on_progress:
                eta = int(m.group(2))
                self.on_progress(float(m.group(1)), None if eta < 0 else eta, m.group(3))
        elif self.on_line:
            self.on_line(line)


def run_job(job, **kw):
    return Job(job, **kw).run()


def check():
    """'' when Python, numpy and ffmpeg are all there, else what's wrong."""
    try:
        res = run_job({"mode": "check"})
    except Exception as e:
        return str(e).strip().splitlines()[-1] if str(e).strip() else repr(e)
    return res.get("error", "") if isinstance(res, dict) else "unexpected answer from fpvsync.py"


def cameras(paths, save_roles=None, cfg=None):
    """The camera groups of these files: [{key, name, formats, clips, folders, paths, size, role, known, noaudio}]."""
    cfg = cfg or P.load_config()
    job = {"mode": "cameras", "paths": list(paths), "dvr": cfg.get("dvr", "orqa")}
    if save_roles:
        job["save_roles"] = save_roles
    res = run_job(job, cfg=cfg)
    if res.get("error"):
        raise RuntimeError(res["error"])
    return res["groups"]


def build_job(paths, fps, roles, groups, cfg=None, gap=None):
    """The job for a Match & Sync run (mode 'build'), as the panel's runBuild() sends it."""
    cfg = cfg or P.load_config()
    dvr_paths = [p for g in groups if roles.get(g["key"]) == "dvr" for p in g.get("paths", [])]
    return {"mode": "build", "fps": float(fps), "paths": list(paths), "dvr": cfg.get("dvr", "orqa"),
            "action": cfg.get("action", ""), "roles": roles, "dvr_audio": dvr_paths, "lead": cfg.get("lead", 1),
            "gap": gap if gap is not None else cfg.get("gap", 30), "osd_search": cfg.get("osd_search", "auto")}
