"""Picture-in-picture layouts: a port of the Premiere panel's placement() and presets (fpvsync/main.js).

A layout gives each camera role ('hd', 'stick', 'dvr') a mode:
  fill       covers the whole frame (what's left after the crop fills it)
  fit        whole, as wide or as tall as the frame
  width      'Free' in the panel: its width in px (before the crop) at a spot ('at': tl, tc, tr, ml, c, mr, bl, bc,
             br, or 'free' with 'pos' = the visible part's centre, 0..1 of the frame)
  unchanged  'None': left alone
plus an optional crop {t, r, b, l} in % of the clip's own sides and a rotation (0 / 90 / 180 / 270 deg, clockwise).

The settings file is the panel's own panel_settings.json ({"pip": {...}}), so presets made in Premiere work here.
"""
import copy
import json
import math
import os

ANCHORS = {"tl": (0, 0), "tc": (0.5, 0), "tr": (1, 0), "ml": (0, 0.5), "c": (0.5, 0.5), "mr": (1, 0.5),
           "bl": (0, 1), "bc": (0.5, 1), "br": (1, 1)}
ANCHOR_NAME = {"tl": "Top-left", "tc": "Top-centre", "tr": "Top-right", "ml": "Middle-left", "c": "Centre",
               "mr": "Middle-right", "bl": "Bottom-left", "bc": "Bottom-centre", "br": "Bottom-right", "free": "Custom"}
LAY_KINDS = ("hd", "stick", "dvr")
MODES = (("unchanged", "None"), ("fill", "Fill frame"), ("fit", "Fit frame"), ("width", "Free"))
DEFAULT_LAY = {"hd": {"mode": "fill", "at": "c", "width": None, "crop": None},
               "stick": {"mode": "width", "at": "bl", "width": None, "crop": None},
               "dvr": {"mode": "width", "at": "br", "width": None, "crop": None}}
DEFAULT_PIP_CFG = {"dvr_width": 970, "crop_top": 0.6, "crop_right": 0, "dvr_size_fallback": [1280, 960]}


def _q(deg):
    """Quarter turns (0..3) of a rotation in degrees."""
    return (int(math.floor(float(deg) / 90 + 0.5)) % 4 + 4) % 4


def to_screen(c, q):
    """A crop on the clip's own sides -> the sides as they show once turned q quarter turns."""
    o = [c["t"], c["r"], c["b"], c["l"]]
    s = [o[(i - q + 4) % 4] for i in range(4)]
    return {"t": s[0], "r": s[1], "b": s[2], "l": s[3]}


class Layout:
    """The PiP settings: the layout in use per camera and the saved presets (panel_settings.json format)."""

    def __init__(self, pip_cfg=None, lay=None, presets=None, preset_name="Default"):
        self.cfg = dict(DEFAULT_PIP_CFG, **(pip_cfg or {}))
        self.lay = copy.deepcopy(DEFAULT_LAY)
        for k in LAY_KINDS:
            self.lay[k].update((lay or {}).get(k) or {})
        self.presets = presets or {}
        self.preset_name = preset_name
        self.on = True

    # ---- settings file
    @classmethod
    def load(cls, settings_file, pip_cfg=None):
        try:
            saved = json.load(open(settings_file, encoding="utf-8")).get("pip") or {}
        except Exception:
            saved = {}
        L = cls(pip_cfg, saved.get("lay"), saved.get("presets"), (saved.get("preset") or {}).get("name", "Default"))
        L.on = bool((saved.get("on") or {}).get("build", True))
        L.raw = saved                                # kept so the panel's other settings survive a save
        return L

    def save(self, settings_file):
        raw = dict(getattr(self, "raw", {}) or {})
        raw.update({"lay": self.lay, "presets": self.presets,
                    "preset": {"name": self.preset_name or "", "changed": False}})
        raw.setdefault("on", {})["build"] = self.on
        tmp = settings_file + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump({"pip": raw}, fh, indent=1)
        os.replace(tmp, settings_file)

    # ---- presets: {name: {seq: [w, h], lay: {kind: {mode, at, pos, wrel, crop, rot}}}}
    def preset_names(self):
        return ["Default"] + sorted(n for n in self.presets if n != "Default")

    def preset_lay(self, name, W):
        p = self.presets.get(name)
        if name != "Default" and not p:
            return None
        out = {}
        for k in LAY_KINDS:
            q = (p["lay"].get(k) if p else None) or DEFAULT_LAY[k]
            out[k] = {"mode": q.get("mode"), "at": q.get("at"), "pos": list(q["pos"]) if q.get("pos") else None,
                      "width": round(q["wrel"] * W) if q.get("wrel") else q.get("width"),
                      "crop": copy.deepcopy(q.get("crop")), "rot": q.get("rot")}
        return out

    def load_preset(self, name, W):
        lay = self.preset_lay(name, W)
        if lay:
            self.lay = lay
            self.preset_name = name

    def save_preset(self, name, W, H):
        self.presets[name] = {"seq": [W, H], "lay": {k: {
            "mode": L.get("mode"), "at": L.get("at"),
            "pos": list(L["pos"]) if L.get("at") == "free" and L.get("pos") else None,
            "wrel": L["width"] / W if L.get("width") else None, "crop": copy.deepcopy(L.get("crop")),
            "rot": L.get("rot")} for k, L in self.lay.items()}}
        self.preset_name = name

    # ---- the panel's helpers
    def laid(self, kind):
        return kind in self.lay and self.lay[kind].get("mode") != "unchanged"

    def crop_of(self, kind):
        c = self.lay[kind].get("crop")
        if c:
            return dict({"t": 0, "r": 0, "b": 0, "l": 0}, **c)
        if kind == "dvr":
            return {"t": self.cfg["crop_top"], "r": self.cfg["crop_right"], "b": 0, "l": 0}
        return {"t": 0, "r": 0, "b": 0, "l": 0}

    def width_of(self, kind, W):
        v = self.lay[kind].get("width")
        if v:
            return v
        if kind == "dvr":
            return round(self.cfg["dvr_width"])
        if kind == "stick":
            return self.width_of("dvr", W) if self.lay["dvr"].get("mode") == "width" else round(self.cfg["dvr_width"])
        return W

    def placement(self, kind, w, h, W, H, at=None):
        """Where a w x h px clip goes in a W x H frame (same maths as main.js placement()):
        sc (1 = 100 %, of the clip's own pixels), centre x / y in frame px (y down), deg (clockwise), the crop
        {t, r, b, l} in % of the clip's own sides, the size on screen vw x vh, the visible rectangle vis."""
        L = self.lay[kind]
        mode = L.get("mode")
        deg = 0 if mode == "unchanged" else float(L.get("rot") or 0)
        q = _q(deg)
        W0, H0 = (h, w) if q % 2 else (w, h)
        c = {"t": 0, "r": 0, "b": 0, "l": 0} if mode == "unchanged" else self.crop_of(kind)
        cs = to_screen(c, q)
        keepX = max(0.02, 1 - (cs["l"] + cs["r"]) / 100)
        keepY = max(0.02, 1 - (cs["t"] + cs["b"]) / 100)
        if mode == "fill":
            sc = max(W / (W0 * keepX), H / (H0 * keepY))
        elif mode == "width":
            sc = self.width_of(kind, W) / W0
        else:
            sc = min(W / (W0 * keepX), H / (H0 * keepY))
        vw, vh = sc * W0, sc * H0
        own = [c["t"] / 100 * sc * h, c["r"] / 100 * sc * w, c["b"] / 100 * sc * h, c["l"] / 100 * sc * w]
        mT, mR, mB, mL = [own[(i - q + 4) % 4] for i in range(4)]
        spot = "c" if mode == "unchanged" else (at or L.get("at"))
        fx, fy = ANCHORS.get(spot, ANCHORS["c"])
        free = spot == "free" and L.get("pos")
        if free:
            x = L["pos"][0] * W + (mR - mL) / 2
            y = L["pos"][1] * H + (mB - mT) / 2
        else:
            x = vw / 2 - mL if fx == 0 else W - vw / 2 + mR if fx == 1 else W / 2 + (mR - mL) / 2
            y = vh / 2 - mT if fy == 0 else H - vh / 2 + mB if fy == 1 else H / 2 + (mB - mT) / 2
        return {"sc": sc, "x": x, "y": y, "vw": vw, "vh": vh, "deg": deg, "crop": c, "m": [mT, mR, mB, mL],
                "vis": [x - vw / 2 + mL, y - vh / 2 + mT, vw - mL - mR, vh - mT - mB],
                "rot_set": L.get("rot") is not None}

    def describe(self, kind):
        L = self.lay[kind]
        m = L.get("mode")
        if m == "unchanged":
            return "None"
        txt = {"fill": "Fill frame", "fit": "Fit frame"}.get(m) or ANCHOR_NAME.get(L.get("at"), "?") + (
            f" · {L['width']} px" if L.get("width") else " · default width")
        c = L.get("crop")
        if c and any(c.get(s) for s in "trbl"):
            txt += " · crop"
        if L.get("rot"):
            txt += f" · {L['rot']}°"
        return txt
