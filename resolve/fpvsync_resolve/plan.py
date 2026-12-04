"""The analysis result (fpvsync.py --job, mode "build") -> a timeline plan both outputs (Resolve API, FCPXML) lay out.

Port of what the Premiere panel's runBuild() does with the result: every placement on its video track at its frame,
the pieces of a split recording butted one after the other, the sound of the cameras you muted left out, then the
PiP layout on the clips that were synced (corner()).
"""
import math
import os
from dataclasses import dataclass, field
from fractions import Fraction

from .probe import probe


@dataclass
class PlanClip:
    path: str
    role: str                 # 'hd' | 'dvr' | 'stick' | 'other'
    track: int                # 1-based video track (and the audio track of the same number)
    record: int               # timeline frame where it starts (0 = start of the timeline)
    length: int               # timeline frames
    audio: bool               # its sound goes in the timeline
    transform: dict = None    # Layout.placement() + 'kind' and the source size, or None: left as it is
    src_w: int = 0
    src_h: int = 0
    src_fps: Fraction = None
    duration: float = 0.0     # s, the whole file
    info: dict = None         # probe.probe() of the file (timecode, sound channels...)
    after_previous: bool = False   # the next piece of a split recording: right after the previous one on its track


@dataclass
class Plan:
    fps: Fraction
    width: int
    height: int
    name: str
    clips: list = field(default_factory=list)
    rows: list = field(default_factory=list)      # one line per flight / lone file, for the report
    summary: str = ""
    log: list = field(default_factory=list)

    @property
    def tracks(self):
        return max([c.track for c in self.clips] + [1])

    @property
    def end(self):
        return max([c.record + c.length for c in self.clips] + [0])

    def retime(self, fps):
        """The same timeline at another frame rate (when Resolve's timeline can't take the one analysed for)."""
        fps = Fraction(fps).limit_denominator(1001)
        if fps == self.fps:
            return self
        ends = {}
        for c in sorted(self.clips, key=lambda c: (c.track, c.record)):
            c.length = frames_of(c.duration, fps) if c.duration else max(1, int(c.length * fps / self.fps))
            c.record = ends[c.track] if c.after_previous and c.track in ends else int(round(c.record * fps / self.fps))
            ends[c.track] = c.record + c.length
        self.fps = fps
        return self


def frames_of(seconds, fps):
    """Timeline frames a file of that length fills (whole frames, at least one: never past its end, so the pieces
    of a split recording butt without a black frame between them)."""
    return max(1, int(math.floor(seconds * float(fps) + 1e-6)))


def build_plan(res, fps, width, height, role_of, muted, layout=None, name="FPV Sync", probe_fn=None):
    """res: fpvsync.py's build result. role_of: {path: role}. muted: paths whose sound stays out.
    layout: a layout.Layout (None or layout.on False: no PiP)."""
    probe_fn = probe_fn or probe
    fps = Fraction(fps).limit_denominator(1001)
    report = res.get("report") or []
    plc = res.get("placements") or []
    # DVRs (and stickcams) first, then the HD, as the panel does
    order = [p for p in plc if p["track"] > 1] + [p for p in plc if p["track"] == 1]
    dvr_files = {p for p in role_of if role_of[p] == "dvr"}
    synced_sticks = {r.get("stick_path") for r in report if r.get("stick") and r.get("how") != "no match"}
    no_hd = any(r.get("no_hd") for r in report)
    plan = Plan(fps=fps, width=int(width), height=int(height), name=name, log=list(res.get("log") or []))
    ends = {}
    muted = {os.path.normcase(os.path.normpath(m)) for m in muted}
    # the pieces of a split recording come right after the previous one on their track (their order in the
    # result is the recording's own), as the panel does when it puts them back
    for p in order:
        info = probe_fn(p["path"])
        length = frames_of(info["duration"], fps) if info["duration"] else int(p.get("length") or 1)
        rec = ends[p["track"]] if p.get("after_previous") and p["track"] in ends else int(p["start"])
        ends[p["track"]] = rec + length
        role = role_of.get(p["path"], "other")
        keep_sound = info["audio"] and os.path.normcase(os.path.normpath(p["path"])) not in muted
        plan.clips.append(PlanClip(path=p["path"], role=role, track=int(p["track"]), record=rec, length=length,
                                   audio=keep_sound, src_w=info["w"], src_h=info["h"], src_fps=info["fps"],
                                   duration=info["duration"], info=info,
                                   after_previous=bool(p.get("after_previous"))))
    # everything starts at 0 or later (a DVR that started before its HD clip can sit left of the first HD clip)
    lo = min([c.record for c in plan.clips] + [0])
    for c in plan.clips:
        c.record -= lo
    if layout is not None and layout.on:
        for c in plan.clips:
            kind = None
            if c.path in dvr_files:
                kind = None if no_hd else "dvr"
            elif c.role == "hd":
                kind = None if no_hd else "hd"
            elif c.path in synced_sticks:
                kind = "stick"
            if kind and layout.laid(kind) and c.src_w and c.src_h:
                t = layout.placement(kind, c.src_w, c.src_h, plan.width, plan.height)
                t.update(kind=kind, w=c.src_w, h=c.src_h, text=layout.describe(kind))
                c.transform = t
    plan.rows, plan.summary = summarize(res)
    return plan


def summarize(res):
    """The report rows and the one-line outcome, as the panel words them."""
    rows = []
    rep = res.get("report") or []
    for r in rep:
        if r.get("stick"):
            rows.append({"file": r["stick"], "path": r.get("stick_path"),
                         "status": ("not analysed" if r.get("unread") else "no match") if r.get("how") == "no match"
                         else "matched",
                         "detail": "stickcam, placed at the end" if r.get("how") == "no match"
                         else f"stickcam · {r.get('action')} · lined up by sound"})
        elif r.get("how") == "no match":
            rows.append({"file": r.get("dvr") or r.get("action"), "path": r.get("path"),
                         "status": "not analysed" if r.get("unread") else "no match",
                         "detail": f"{r.get('kind')}, " + ("stopped before it was read; placed in recording order"
                                                          if r.get("unread") else "placed in recording order")})
        else:
            how = r.get("how") or ""
            check = how in ("order", "motion only") or "no ARMED" in how
            rows.append({"file": r.get("dvr"), "path": r.get("dvr_path"), "status": "check" if check else "matched",
                         "detail": f"{r.get('action')} · {how}"})
    flights = [r for r in rep if r.get("how") != "no match" and not r.get("stick")]
    sticks = [r for r in rep if r.get("how") != "no match" and r.get("stick")]
    lone = [r for r in rep if r.get("how") == "no match" and not r.get("unread") and not r.get("skipped")]
    pl = lambda k, w: f"{k} {w}{'' if k == 1 else 's'}"
    if any(r.get("no_hd") for r in rep):
        s = f"{pl(len(sticks), 'stickcam clip')} lined up with the DVR by the goggles' mic"
    else:
        s = f"{pl(len(flights), 'flight')} matched and synced" + (
            f", {pl(len(sticks), 'stickcam clip')} lined up" if sticks else "")
    if lone:
        s += f", {pl(len(lone), 'clip')} without a match left in recording order"
    unread = sum(1 for r in rep if r.get("unread"))
    skipped = sum(1 for r in rep if r.get("skipped"))
    if skipped:
        s += f", {pl(skipped, 'clip')} skipped"
    if unread:
        s += f", {pl(unread, 'clip')} not analysed"
    s = ("Stopped early: " if res.get("stopped") else "") + s + "."
    return rows, s
