"""One FPV Sync run, whatever drives it (Resolve's UIManager window, the tkinter window, the command line):
folders -> files -> camera groups and their roles -> analysis -> timeline plan -> Resolve timeline or FCPXML."""
import datetime
import os
from fractions import Fraction

from . import jobs
from . import paths as P
from .layout import Layout
from .plan import build_plan
from .probe import probe, scan

ROLES = (("hd", "HD"), ("stick", "Stickcam"), ("dvr", "DVR"), ("leave", "None"))


class Session:
    def __init__(self, resolve=None):
        self.resolve = resolve
        self.cfg = P.load_config()
        st = P.load_settings()
        self.folders = [f for f in st.get("folders", []) if os.path.exists(f)]
        self.audio = dict(st.get("audio") or {})       # camera key -> False when its sound stays out
        self.out_dir = st.get("out_dir") or ""
        self.output = st.get("output") or ("api" if resolve else "fcpxml")
        self.gap = float(st.get("gap") or self.cfg.get("gap", 30))
        self.layout = Layout.load(P.settings_file(), self.cfg.get("pip"))
        self.files, self.groups, self.chosen = [], [], {}
        self.fps, self.width, self.height = None, None, None
        self.job = None

    def save(self):
        P.save_settings({"folders": self.folders, "audio": self.audio, "out_dir": self.out_dir,
                         "output": self.output, "gap": self.gap})
        try:
            self.layout.save(P.settings_file())
        except Exception as e:
            P.log(f"pip settings not saved: {e}")

    # ---- files and cameras
    def scan(self):
        self.files = scan(self.folders)
        return self.files

    def load_cameras(self):
        """Camera groups of the files (their remembered role filled in)."""
        self.groups = jobs.cameras(self.files, cfg=self.cfg) if self.files else []
        self.chosen = {}
        return self.groups

    def role(self, g):
        return self.chosen.get(g["key"]) or g.get("role") or ""

    def roles(self):
        return {g["key"]: self.role(g) for g in self.groups}

    def sound_kept(self, g):
        return self.audio[g["key"]] if g["key"] in self.audio else self.role(g) != "dvr"

    def ready(self):
        """'' when Start can go, else why not."""
        if not self.files:
            return "Add the folders with the session's footage."
        if not self.groups:
            return "Looking at the cameras…"
        r = set(self.roles().values())
        if not r & {"hd", "dvr", "stick"}:
            return "Set what each camera is: HD, Stickcam or DVR."
        if "" in r:
            return "Some cameras have no role yet (set None to leave them out)."
        if self.output == "fcpxml" and self.out_dir and not os.path.isdir(self.out_dir):
            return "The folder for the FCPXML file doesn't exist."
        return ""

    def default_format(self):
        """(fps, w, h): the Resolve project's, else the HD camera's (else the DVR's), 1080p at most 4K."""
        if self.resolve and self.output == "api":
            from .backend_api import project_format
            fps, w, h, _ = project_format(self.resolve)
            return fps, w, h
        roles = self.roles()
        for want in ("hd", "dvr", "stick"):
            g = next((g for g in self.groups if roles.get(g["key"]) == want and g.get("paths")), None)
            if g:
                i = probe(g["paths"][0])
                if i["w"]:
                    return i["fps"], i["w"], i["h"]
        return Fraction(30000, 1001), 1920, 1080

    # ---- the run
    def start(self, on_progress=None, on_event=None, on_line=None):
        """Starts the analysis (in its own process). Then poll self.job.done and call finish()."""
        roles = self.roles()
        if self.fps is None:
            self.fps, self.width, self.height = self.default_format()
        paths = [p for g in self.groups if roles.get(g["key"]) in ("hd", "dvr", "stick") for p in g["paths"]]
        job = jobs.build_job(paths, self.fps, roles, self.groups, self.cfg, gap=self.gap)
        self.save()
        self.job = jobs.Job(job, on_progress, on_event, on_line, cfg=self.cfg).start()
        return self.job

    def plan(self, res):
        roles = self.roles()
        role_of = {p: roles.get(g["key"]) for g in self.groups for p in g.get("paths", [])}
        muted = [p for g in self.groups if not self.sound_kept(g) for p in g.get("paths", [])]
        name = "FPV Sync " + datetime.datetime.now().strftime("%Y-%m-%d %H.%M")
        return build_plan(res, self.fps, self.width, self.height, role_of, muted, self.layout, name=name)

    def finish(self, res, progress=None, log=print, out_path=None):
        """The analysis result -> the timeline. Returns (plan, where it went, warnings)."""
        if res.get("error"):
            raise RuntimeError(res["error"] + ("\n" + res["trace"] if res.get("trace") else ""))
        plan = self.plan(res)
        if not plan.clips:
            raise RuntimeError("Nothing to place: no clip came out of the analysis.")
        warnings = []
        if self.output == "api":
            from .backend_api import Builder
            b = Builder(self.resolve, log=log, progress=progress)
            tl, warnings = b.build(plan)
            where = f"timeline '{tl.GetName()}'"
        else:
            from .backend_fcpxml import write_fcpxml
            out_path = out_path or os.path.join(self.out_dir or os.path.dirname(plan.clips[0].path),
                                                plan.name.replace(":", ".") + ".fcpxml")
            write_fcpxml(plan, out_path)
            where = out_path
        for line in plan.log:
            P.log("analysis: " + line)
        P.log(f"done: {plan.summary} -> {where}" + ("; " + "; ".join(warnings) if warnings else ""))
        return plan, where, warnings
