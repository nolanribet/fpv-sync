"""A timeline plan -> a new timeline in the open Resolve project, through Resolve's scripting API.

What the Premiere panel's host.jsx did, the Resolve way:
  fpv_takeClips / fpv_pushAfter    not needed: the clips go in a new timeline, the media pool keeps the files
  fpv_ensureTracks                 Timeline.AddTrack('video') / ('audio', 'stereo')
  fpv_put (+ after_previous)       MediaPool.AppendToTimeline([{mediaPoolItem, startFrame, endFrame, trackIndex,
                                   recordFrame, mediaType}]): picture on V<n>, its sound on A<n>
  fpv_dropAudioPaths               the sound of a muted camera is simply not put in
  fpv_placeAll (Motion, Crop)      TimelineItem.SetProperty(ZoomX, ZoomY, Pan, Tilt, RotationAngle, Crop*)
Works from Workspace > Scripts in the free version and Studio, and from outside Resolve in Studio
(Preferences > System > General > External scripting using: Local).
"""
import datetime
import os
import sys
from fractions import Fraction

from .probe import rate_name
from .transforms import to_resolve


def get_resolve():
    """The running Resolve, or None. Inside Resolve's Scripts menu the 'resolve' / 'app' globals are there."""
    main = sys.modules.get("__main__")
    for name in ("resolve",):
        r = getattr(main, name, None)
        if r is not None:
            return r
    app = getattr(main, "app", None) or getattr(main, "fusion", None)
    if app is not None:
        try:
            r = app.GetResolve()
            if r:
                return r
        except Exception:
            pass
    try:
        import DaVinciResolveScript as dvr      # noqa: N813
    except ImportError:
        mod = _module_dir()
        if not mod:
            return None
        sys.path.append(mod)
        try:
            import DaVinciResolveScript as dvr  # noqa: N813
        except ImportError:
            return None
    try:
        return dvr.scriptapp("Resolve")
    except Exception:
        return None


def _module_dir():
    env = os.environ.get("RESOLVE_SCRIPT_API")
    cands = [os.path.join(env, "Modules")] if env else []
    if os.name == "nt":
        cands.append(os.path.join(os.environ.get("PROGRAMDATA", r"C:\ProgramData"), "Blackmagic Design",
                                  "DaVinci Resolve", "Support", "Developer", "Scripting", "Modules"))
    elif sys.platform == "darwin":
        cands.append("/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting/Modules")
    else:
        cands.append("/opt/resolve/Developer/Scripting/Modules")
    return next((c for c in cands if os.path.isdir(c)), None)


def project_format(resolve):
    """(fps Fraction, width, height, fit mode) of the current project's timelines."""
    proj = resolve.GetProjectManager().GetCurrentProject()
    fps = Fraction(str(proj.GetSetting("timelineFrameRate") or "30")).limit_denominator(1001)
    fps = _ntsc(fps)
    w = int(proj.GetSetting("timelineResolutionWidth") or 1920)
    h = int(proj.GetSetting("timelineResolutionHeight") or 1080)
    fit = proj.GetSetting("timelineInputResMismatchBehavior") or "scaleToFit"
    return fps, w, h, fit


def _ntsc(fps):
    """29.97 as Resolve writes it -> 30000/1001."""
    for nominal in (24, 30, 48, 60, 120):
        if abs(float(fps) - nominal * 1000 / 1001) < 0.005:
            return Fraction(nominal * 1000, 1001)
    return fps


class Builder:
    def __init__(self, resolve, log=print, progress=None):
        self.resolve = resolve
        self.pm = resolve.GetProjectManager()
        self.project = self.pm.GetCurrentProject()
        if not self.project:
            raise RuntimeError("Open a project in DaVinci Resolve first.")
        self.mp = self.project.GetMediaPool()
        self.log = log
        self.progress = progress or (lambda f, label: None)
        self.warnings = []

    def _unique_name(self, name):
        names = set()
        for i in range(1, (self.project.GetTimelineCount() or 0) + 1):
            tl = self.project.GetTimelineByIndex(i)
            if tl:
                names.add(tl.GetName())
        if name not in names:
            return name
        k = 2
        while f"{name} ({k})" in names:
            k += 1
        return f"{name} ({k})"

    def _bin(self, name):
        root = self.mp.GetRootFolder()
        top = next((f for f in (root.GetSubFolderList() or []) if f.GetName() == "FPV Sync"), None) \
            or self.mp.AddSubFolder(root, "FPV Sync")
        sub = self.mp.AddSubFolder(top, name) if top else None
        self.mp.SetCurrentFolder(sub or top or root)

    def _import(self, paths):
        """{path: MediaPoolItem}. Files already in the media pool are imported again into the run's bin (Resolve
        hands back the existing item when it can)."""
        items = self.mp.ImportMedia(list(paths)) or []
        out = {}
        for it in items:
            try:
                p = it.GetClipProperty("File Path")
            except Exception:
                p = ""
            if p:
                out[os.path.normcase(os.path.normpath(p))] = it
        missing = [p for p in paths if os.path.normcase(os.path.normpath(p)) not in out]
        if missing:                            # one by one: a file Resolve refuses doesn't hide the others
            for p in missing:
                got = self.mp.ImportMedia([p]) or []
                if got:
                    out[os.path.normcase(os.path.normpath(p))] = got[0]
        return out

    def _timeline(self, plan):
        """A new empty timeline at the plan's format; the plan is retimed if Resolve keeps another frame rate."""
        fps, w, h, fit = project_format(self.resolve)
        if self.project.GetTimelineCount() == 0:          # the project's format can still change
            if fps != plan.fps:
                self.project.SetSetting("timelineFrameRate", rate_name(plan.fps))
            if (w, h) != (plan.width, plan.height):
                self.project.SetSetting("timelineResolutionWidth", str(plan.width))
                self.project.SetSetting("timelineResolutionHeight", str(plan.height))
        name = self._unique_name(plan.name)
        tl = self.mp.CreateEmptyTimeline(name)
        if not tl:
            raise RuntimeError("Resolve wouldn't create the timeline.")
        self.project.SetCurrentTimeline(tl)
        try:                                   # its own format where the project's differs
            if (int(tl.GetSetting("timelineResolutionWidth") or 0), int(tl.GetSetting("timelineResolutionHeight") or 0)) \
                    != (plan.width, plan.height) or _ntsc(Fraction(str(tl.GetSetting("timelineFrameRate") or "0"))
                                                         .limit_denominator(1001)) != plan.fps:
                tl.SetSetting("useCustomSettings", "1")
                tl.SetSetting("timelineResolutionWidth", str(plan.width))
                tl.SetSetting("timelineResolutionHeight", str(plan.height))
                tl.SetSetting("timelineFrameRate", rate_name(plan.fps))
        except Exception:
            pass
        got = _ntsc(Fraction(str(tl.GetSetting("timelineFrameRate") or plan.fps)).limit_denominator(1001))
        if got != plan.fps:
            self.warnings.append(f"The timeline stayed at {rate_name(got)} fps (analysed at {rate_name(plan.fps)}): "
                                 "positions converted, check the sync by eye.")
            plan.retime(got)
        try:
            plan.width = int(tl.GetSetting("timelineResolutionWidth") or plan.width)
            plan.height = int(tl.GetSetting("timelineResolutionHeight") or plan.height)
        except Exception:
            pass
        self.fit = self.project.GetSetting("timelineInputResMismatchBehavior") or fit or "scaleToFit"
        return tl

    def build(self, plan):
        stamp = datetime.datetime.now().strftime("%Y-%m-%d %H.%M")
        self._bin(stamp)
        self.progress(0, "Importing the clips")
        paths = list(dict.fromkeys(c.path for c in plan.clips))
        items = self._import(paths)
        tl = self._timeline(plan)
        for kind, n in (("video", plan.tracks), ("audio", plan.tracks)):
            while (tl.GetTrackCount(kind) or 0) < n:
                ok = tl.AddTrack(kind, "stereo") if kind == "audio" else tl.AddTrack(kind)
                if not ok:
                    self.warnings.append(f"couldn't add a {kind} track")
                    break
        t0 = tl.GetStartFrame()
        ends = {}
        not_put = []
        order = [c for c in plan.clips if c.track > 1] + [c for c in plan.clips if c.track == 1]
        laid = []
        for k, c in enumerate(order):
            self.progress(k / max(1, len(order)), f"Placing {k + 1}/{len(order)} · {os.path.basename(c.path)}")
            it = items.get(os.path.normcase(os.path.normpath(c.path)))
            if not it:
                not_put.append(os.path.basename(c.path))
                continue
            rec = ends[c.track] if c.after_previous and c.track in ends else t0 + c.record
            src_fps = Fraction(c.src_fps or plan.fps)
            try:
                frames = int(float(it.GetClipProperty("Frames") or 0))
            except (TypeError, ValueError):
                frames = 0
            src_len = int(c.length * src_fps / plan.fps)
            if frames:
                src_len = min(src_len, frames)
            info = {"mediaPoolItem": it, "startFrame": 0, "endFrame": max(0, src_len - 1),
                    "trackIndex": c.track, "recordFrame": rec}
            got = self.mp.AppendToTimeline([dict(info, mediaType=1)]) or []
            vid = got[0] if got else None
            if not vid:
                not_put.append(os.path.basename(c.path))
                self.log(f"put back {os.path.basename(c.path)}: refused by Resolve")
                continue
            ends[c.track] = vid.GetEnd() if hasattr(vid, "GetEnd") else rec + c.length
            if c.audio:
                if not (self.mp.AppendToTimeline([dict(info, mediaType=2)]) or []):
                    self.log(f"sound of {os.path.basename(c.path)}: not placed")
            if c.transform:
                laid.append((vid, c))
        self.progress(1, "PiP layout")
        bad = []
        for vid, c in laid:
            vals = to_resolve(c.transform, plan.width, plan.height, self.fit)
            failed = [k for k, v in vals.items() if not vid.SetProperty(k, v)]
            if failed:
                bad.append(f"{os.path.basename(c.path)} ({', '.join(failed)})")
        if bad:
            self.warnings.append("PiP not fully applied on: " + ", ".join(bad[:5]) + ("…" if len(bad) > 5 else ""))
        if not_put:
            self.warnings.append(f"{len(not_put)} clip(s) couldn't be placed ({', '.join(not_put[:3])}"
                                 f"{'…' if len(not_put) > 3 else ''}): they are in the media pool's FPV Sync bin.")
        if len(not_put) == len(order) and order:
            raise RuntimeError("Resolve wouldn't take any clip into the timeline: " + ", ".join(not_put[:3]))
        try:
            self.resolve.OpenPage("edit")
        except Exception:
            pass
        return tl, self.warnings
