"""Command line: FPV Sync without opening a window.

  python -m fpvsync_resolve --hd D:\\Session\\GoPro --dvr D:\\Session\\DVR --out D:\\Session\\synced.fcpxml
  python -m fpvsync_resolve --folder D:\\Session --resolve        (Studio: straight into the open project)
  python -m fpvsync_resolve --gui                                  (the window, without Resolve)

--hd / --dvr / --stick say what each folder holds. --folder adds footage whose cameras already have a remembered
role (set once in the window, or in the Premiere panel); a camera without one stops the run and is listed.
"""
import argparse
import os
import sys
import time
from fractions import Fraction

from . import jobs
from .session import Session


def _rate(s):
    v = Fraction(s)
    for nominal in (24, 30, 48, 60, 120):
        if abs(float(v) - nominal * 1000 / 1001) < 0.005:
            return Fraction(nominal * 1000, 1001)
    return v.limit_denominator(1001)


def main(argv=None):
    ap = argparse.ArgumentParser(prog="fpvsync_resolve", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--hd", action="append", default=[], metavar="DIR", help="HD camera footage")
    ap.add_argument("--dvr", action="append", default=[], metavar="DIR", help="analog DVR recordings")
    ap.add_argument("--stick", action="append", default=[], metavar="DIR", help="stickcam footage")
    ap.add_argument("--folder", action="append", default=[], metavar="DIR", help="footage, cameras' roles remembered")
    ap.add_argument("--out", metavar="FILE.fcpxml", help="write an FCPXML file (File > Import > Timeline)")
    ap.add_argument("--resolve", action="store_true", help="build the timeline in the open Resolve project (Studio)")
    ap.add_argument("--fps", help="timeline frame rate, e.g. 59.94 (default: the HD camera's / the project's)")
    ap.add_argument("--size", help="timeline size, e.g. 1920x1080 (default: the HD camera's / the project's)")
    ap.add_argument("--gap", type=float, help="seconds between flights (default 30)")
    ap.add_argument("--no-pip", action="store_true", help="no picture-in-picture layout")
    ap.add_argument("--preset", help="PiP preset to use (saved in the window or in the Premiere panel)")
    ap.add_argument("--mute", action="append", default=[], choices=("hd", "dvr", "stick"),
                    help="leave that camera's sound out of the timeline (the DVR's is by default)")
    ap.add_argument("--keep-dvr-sound", action="store_true")
    ap.add_argument("--gui", action="store_true", help="open the window (tkinter)")
    a = ap.parse_args(argv)

    if a.gui:
        from .ui_tk import run
        return run()
    resolve = None
    if a.resolve:
        from .backend_api import get_resolve
        resolve = get_resolve()
        if not resolve:
            sys.exit("Can't reach DaVinci Resolve: it must be running, be Studio, and have "
                     "Preferences > System > General > External scripting using set to Local.")
    elif not a.out:
        sys.exit("Say where the timeline goes: --out FILE.fcpxml, or --resolve.")
    s = Session(resolve)
    s.output = "api" if a.resolve else "fcpxml"
    by_role = {"hd": a.hd, "dvr": a.dvr, "stick": a.stick}
    s.folders = [os.path.abspath(f) for f in a.hd + a.dvr + a.stick + a.folder]
    for f in s.folders:
        if not os.path.exists(f):
            sys.exit(f"Not found: {f}")
    msg = jobs.check()
    if msg:
        sys.exit(msg)
    print(f"{len(s.scan())} video files")
    s.load_cameras()
    for g in s.groups:                         # a camera's role from the folder its files are in
        votes = {}
        for role, dirs in by_role.items():
            for d in dirs:
                d = os.path.normcase(os.path.abspath(d)) + os.sep
                votes[role] = votes.get(role, 0) + sum(os.path.normcase(p).startswith(d) for p in g["paths"])
        best = max(votes.items(), key=lambda kv: kv[1], default=(None, 0))
        if best[1]:
            s.chosen[g["key"]] = best[0]
        print(f"  {g['name']} ({', '.join(g['formats'])}, {g['clips']} clips): {s.role(g) or '?'}")
    if a.keep_dvr_sound or a.mute:
        for g in s.groups:
            r = s.role(g)
            if r in a.mute:
                s.audio[g["key"]] = False
            elif r == "dvr" and a.keep_dvr_sound:
                s.audio[g["key"]] = True
    why = s.ready()
    if why:
        sys.exit(why + " Give each folder with --hd / --dvr / --stick.")
    fps, w, h = s.default_format()
    if a.fps:
        fps = _rate(a.fps)
    if a.size:
        w, h = (int(x) for x in a.size.lower().split("x"))
    s.fps, s.width, s.height = fps, w, h
    if a.gap is not None:
        s.gap = a.gap
    s.layout.on = not a.no_pip
    if a.preset:
        if a.preset not in s.layout.preset_names():
            sys.exit(f"No PiP preset '{a.preset}'. There are: {', '.join(s.layout.preset_names())}")
        s.layout.load_preset(a.preset, w)
    print(f"Timeline {w}x{h} at {float(fps):.3f} fps")

    last = [0.0]

    def prog(frac, eta, label):
        if time.time() - last[0] > 0.5:
            last[0] = time.time()
            print(f"\r{frac * 100:5.1f} %  {label[:70]:<70}", end="", flush=True)

    job = s.start(on_progress=prog, on_line=lambda l: print("\n" + l))
    try:
        res = job.run()
    except KeyboardInterrupt:
        job.stop()
        print("\nStopping: lining up what's analysed so far (Ctrl+C again cancels)")
        try:
            res = job.run()
        except KeyboardInterrupt:
            job.stop()
            sys.exit("Cancelled.")
    print()
    plan, where, warnings = s.finish(res, out_path=os.path.abspath(a.out) if a.out else None)
    for r in plan.rows:
        print(f"  {r['status']:<13} {r['file'] or '':<28} {r['detail']}")
    print(plan.summary)
    for w_ in warnings:
        print("! " + w_)
    print("->", where)
    if s.output == "fcpxml":
        print("In DaVinci Resolve: File > Import > Timeline..., pick that file.")


if __name__ == "__main__":
    main()
