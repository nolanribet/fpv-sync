"""What the timeline needs to know about a file, from ffprobe: size, frame rate, duration, sound."""
import json
import os
import subprocess
from fractions import Fraction

VIDEO_EXT = (".mp4", ".mov", ".m4v", ".avi", ".mkv", ".mts", ".m2ts", ".ts", ".mxf", ".3gp", ".insv", ".lrv")
IMAGE_EXT = (".png", ".jpg", ".jpeg", ".tif", ".tiff", ".psd", ".bmp", ".gif", ".webp", ".exr", ".dpx")
_NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
_CACHE = {}


def ffprobe_exe():
    return os.environ.get("FPVSYNC_FFPROBE") or "ffprobe"


def scan(folders, recursive=True):
    """The video files in these folders (or files), sorted, no duplicates; .LRV proxies and stills left out."""
    out = []
    for f in folders:
        if os.path.isfile(f):
            cands = [f]
        else:
            cands = []
            for root, dirs, files in os.walk(f):
                dirs[:] = sorted(d for d in dirs if not d.startswith("."))
                cands += [os.path.join(root, n) for n in sorted(files)]
                if not recursive:
                    break
        for p in cands:
            n = os.path.basename(p).lower()
            if n.endswith(VIDEO_EXT) and not n.endswith(".lrv") and not n.startswith("._"):
                out.append(os.path.normpath(os.path.abspath(p)))
    return list(dict.fromkeys(out))


def probe(path):
    """{w, h, fps (Fraction), duration (s), audio (bool), channels} for a video file (cached for the run)."""
    if path in _CACHE:
        return _CACHE[path]
    info = {"w": 0, "h": 0, "fps": Fraction(30000, 1001), "duration": 0.0, "audio": False, "channels": 0,
            "timecode": "", "rate": 48000}
    try:
        out = subprocess.run([ffprobe_exe(), "-v", "error", "-show_entries",
                              "stream=codec_type,width,height,r_frame_rate,avg_frame_rate,channels,sample_rate:"
                              "stream_tags=timecode:stream_side_data=rotation:format=duration:format_tags=timecode", "-of", "json", path],
                             capture_output=True, text=True, creationflags=_NOWIN, timeout=60)
        d = json.loads(out.stdout or "{}")
    except Exception:
        d = {}
    info["timecode"] = ((d.get("format") or {}).get("tags") or {}).get("timecode", "")
    for s in d.get("streams", []):
        info["timecode"] = info["timecode"] or (s.get("tags") or {}).get("timecode", "")
        if s.get("codec_type") == "video" and not info["w"]:
            info["w"], info["h"] = int(s.get("width") or 0), int(s.get("height") or 0)
            for key in ("avg_frame_rate", "r_frame_rate"):
                try:
                    fr = Fraction(s.get(key) or "0/1")
                except (ValueError, ZeroDivisionError):
                    fr = Fraction(0)
                if 1 < fr < 1000:
                    info["fps"] = snap_rate(fr)
                    break
            rot = 0
            for sd in s.get("side_data_list") or []:
                if "rotation" in sd:
                    rot = int(sd["rotation"])
            if rot % 180:                      # shot on its side: shows turned
                info["w"], info["h"] = info["h"], info["w"]
        elif s.get("codec_type") == "audio":
            info["audio"] = True
            info["channels"] = max(info["channels"], int(s.get("channels") or 0))
            info["rate"] = int(s.get("sample_rate") or 48000)
    try:
        info["duration"] = float((d.get("format") or {}).get("duration") or 0)
    except ValueError:
        pass
    _CACHE[path] = info
    return info


RATES = [Fraction(24000, 1001), Fraction(24), Fraction(25), Fraction(30000, 1001), Fraction(30), Fraction(48),
         Fraction(50), Fraction(60000, 1001), Fraction(60), Fraction(100), Fraction(120000, 1001), Fraction(120),
         Fraction(240000, 1001), Fraction(240)]


def snap_rate(fr):
    """A measured rate (59.9401...) as the standard one it is (60000/1001)."""
    best = min(RATES, key=lambda r: abs(float(r) - float(fr)))
    return best if abs(float(best) - float(fr)) < 0.05 else fr.limit_denominator(1001)


def rate_name(fr):
    """'29.97', '59.94', '25' ... as Resolve writes timeline frame rates."""
    f = float(fr)
    return str(int(round(f))) if abs(f - round(f)) < 1e-6 else f"{f:.3f}".rstrip("0").rstrip(".")


def timecode_seconds(tc, fps):
    """A file's start timecode ('01:02:03:04', ';' for drop frame) in seconds (Fraction); 0 when it has none."""
    if not tc:
        return Fraction(0)
    try:
        parts = [int(x) for x in tc.replace(";", ":").replace(".", ":").split(":")]
        hh, mm, ss, ff = (parts + [0, 0, 0, 0])[:4]
    except ValueError:
        return Fraction(0)
    fps = Fraction(fps)
    nominal = int(round(float(fps)))
    frames = ((hh * 60 + mm) * 60 + ss) * nominal + ff
    if ";" in tc and fps.denominator == 1001 and nominal in (30, 60):   # drop frame labels skip frame numbers
        drop = 2 if nominal == 30 else 4
        minutes = hh * 60 + mm
        frames -= drop * (minutes - minutes // 10)
    return frames / fps
