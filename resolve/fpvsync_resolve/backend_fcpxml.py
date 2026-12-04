"""A timeline plan -> FCPXML 1.10, for File > Import > Timeline in DaVinci Resolve (free or Studio).

Video track 1 is the primary storyline (the HD clips with gaps between them); every other track is a lane of
connected clips (track 2 -> lane 1, ...), which Resolve imports as V2, V3... A camera whose sound you turned off goes
in video only. The PiP layout goes in <adjust-crop mode="trim"> + <adjust-transform>.
Times are exact fractions of a second ("1001/30000s"), so 29.97 / 59.94 timelines stay frame accurate.
"""
import os
import pathlib
import re
import xml.etree.ElementTree as ET
from fractions import Fraction

from .probe import timecode_seconds
from .transforms import to_fcpxml


def t(x):
    """Seconds (Fraction) as FCPXML writes them."""
    x = Fraction(x)
    return f"{x.numerator}s" if x.denominator == 1 else f"{x.numerator}/{x.denominator}s"


def base(path):
    """The file name, for a Windows path too (the plan may come from another machine)."""
    return re.split(r"[\\/]", path)[-1]


def num(v):
    """A number as FCPXML writes it (no '-0')."""
    return f"{v + 0.0:g}"


def file_url(path):
    if len(path) > 2 and path[1] == ":" or path.startswith("\\\\"):
        return pathlib.PureWindowsPath(path).as_uri()
    return pathlib.Path(os.path.abspath(path)).as_uri()


def build_fcpxml(plan, event_name="FPV Sync"):
    fd = 1 / Fraction(plan.fps)
    root = ET.Element("fcpxml", version="1.10")
    res = ET.SubElement(root, "resources")
    ET.SubElement(res, "format", id="r1", frameDuration=t(fd), width=str(plan.width), height=str(plan.height),
                  colorSpace="1-1-1 (Rec. 709)")
    ids = {}                                   # path -> (asset id, asset start, asset duration)
    fmt_ids = {}
    n = [1]

    def new_id():
        n[0] += 1
        return f"r{n[0]}"

    for c in plan.clips:
        if c.path in ids:
            continue
        info = c.info or {}
        sfps = Fraction(c.src_fps or plan.fps)
        key = (c.src_w, c.src_h, sfps)
        if key not in fmt_ids:
            fmt_ids[key] = new_id()
            ET.SubElement(res, "format", id=fmt_ids[key], frameDuration=t(1 / sfps), width=str(c.src_w or plan.width),
                          height=str(c.src_h or plan.height))
        start = timecode_seconds(info.get("timecode", ""), sfps)
        dur = Fraction(int(c.duration * float(sfps) + 1e-6)) / sfps if c.duration else c.length * fd
        aid = new_id()
        ids[c.path] = (aid, start, dur)
        a = ET.SubElement(res, "asset", id=aid, name=base(c.path), start=t(start), duration=t(dur),
                          hasVideo="1", format=fmt_ids[key], videoSources="1")
        if info.get("audio"):
            a.set("hasAudio", "1")
            a.set("audioSources", "1")
            a.set("audioChannels", str(info.get("channels") or 2))
            a.set("audioRate", str(info.get("rate") or 48000))
        ET.SubElement(a, "media-rep", kind="original-media", src=file_url(c.path))

    lib = ET.SubElement(root, "library")
    ev = ET.SubElement(lib, "event", name=event_name)
    proj = ET.SubElement(ev, "project", name=plan.name)
    total = max(plan.end, 1) * fd
    seq = ET.SubElement(proj, "sequence", format="r1", duration=t(total), tcStart="0s", tcFormat="NDF",
                        audioLayout="stereo", audioRate="48k")
    spine = ET.SubElement(seq, "spine")

    def clip_el(parent, c, offset, lane=None):
        aid, astart, adur = ids[c.path]
        dur = min(c.length * fd, adur)
        tag = "asset-clip" if c.audio else "clip"  # sound turned off: a clip holding the picture only
        el = ET.SubElement(parent, tag, name=base(c.path), offset=t(offset), start=t(astart),
                           duration=t(dur), tcFormat="NDF")
        if c.audio:
            el.set("ref", aid)
        if lane is not None:
            el.set("lane", str(lane))
        if c.transform:                        # the adjustments come before the clip's own story elements
            x = to_fcpxml(c.transform, plan.width, plan.height)
            if any(x["trim"]):
                cr = ET.SubElement(el, "adjust-crop", mode="trim")
                l_, t_, r_, b_ = x["trim"]
                ET.SubElement(cr, "trim-rect", left=num(l_), top=num(t_), right=num(r_), bottom=num(b_))
            ET.SubElement(el, "adjust-transform", position=f"{num(x['position'][0])} {num(x['position'][1])}",
                          scale=f"{num(x['scale'][0])} {num(x['scale'][1])}", rotation=num(x["rotation"]),
                          anchor="0 0")
        if not c.audio:
            ET.SubElement(el, "video", ref=aid, offset=t(astart), start=t(astart), duration=t(dur))
        return el, astart

    # primary storyline: track 1, gaps between the clips
    primary = sorted([c for c in plan.clips if c.track == 1], key=lambda c: c.record)
    connected = [c for c in plan.clips if c.track != 1]
    spans = []                                 # (offset frame, end frame, element, element's own start)
    cur = 0
    for c in primary:
        if c.record < cur:                     # would overlap the storyline: goes in a lane instead
            connected.append(c)
            continue
        if c.record > cur:
            g = ET.SubElement(spine, "gap", name="Gap", offset=t(cur * fd), start="0s", duration=t((c.record - cur) * fd))
            spans.append((cur, c.record, g, Fraction(0)))
        el, own = clip_el(spine, c, c.record * fd)
        spans.append((c.record, c.record + c.length, el, own))
        cur = c.record + c.length
    end = max(plan.end, cur)
    if end > cur or not spans:
        g = ET.SubElement(spine, "gap", name="Gap", offset=t(cur * fd), start="0s", duration=t(max(1, end - cur) * fd))
        spans.append((cur, max(cur + 1, end), g, Fraction(0)))

    # the other tracks: connected to the storyline element under their first frame, in their parent's own time
    lanes_used = {}
    for c in sorted(connected, key=lambda c: (c.track, c.record)):
        lane = max(1, c.track - 1)
        while lanes_used.get(lane, -1) > c.record:          # a lane holds one clip at a time
            lane += 1
        lanes_used[lane] = c.record + c.length
        par = next((s for s in spans if s[0] <= c.record < s[1]), spans[-1])
        off = par[3] + (c.record - par[0]) * fd
        clip_el(par[2], c, off, lane=lane)
    return root


def write_fcpxml(plan, out_path, event_name="FPV Sync"):
    root = build_fcpxml(plan, event_name)
    ET.indent(root, space="  ")
    with open(out_path, "w", encoding="utf-8") as fh:
        fh.write('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n\n')
        fh.write(ET.tostring(root, encoding="unicode"))
        fh.write("\n")
    return out_path
