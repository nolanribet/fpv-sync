"""A PiP placement (layout.Layout.placement(), in Premiere's terms) -> Resolve's Inspector values and FCPXML's.

Premiere: Scale is of the clip's own pixels, Position is where the (uncropped) clip's centre goes in frame px with
y down, Rotation turns clockwise, Crop takes % off the clip's own sides without moving what's left.
Resolve first fits every clip to the timeline ("Mismatched resolution files": scale entire image to fit, by default),
then applies Zoom / Position / Rotation / Cropping. FCPXML works the same way (spatial conform "fit").

What could not be checked here without a Windows + Resolve machine is gathered in CALIBRATION; the README's
calibration checklist says how to check each one and which value to flip.
"""

CALIBRATION = {
    # Resolve's Rotation angle turns counter-clockwise for positive values (Premiere: clockwise)
    "resolve_rot_sign": -1,
    # Resolve's Cropping values: "fitted" = pixels of the clip once fitted to the timeline (before Zoom),
    # "source" = the clip's own pixels
    "resolve_crop_unit": "fitted",
    # Resolve's Position Y goes up for positive values
    "resolve_tilt_sign": -1,
    # FCPXML: position and crop in % of the frame height, y up, rotation counter-clockwise
    "fcpxml_rot_sign": -1,
    "fcpxml_y_sign": -1,
}

FIT_MODES = ("scaleToFit", "scaleToFill", "centerCrop", "stretch")


def fit_scale(w, h, W, H, mode="scaleToFit"):
    """How much Resolve scales a w x h clip on its own to put it in a W x H timeline (x, y)."""
    if mode == "scaleToFill":
        s = max(W / w, H / h)
    elif mode == "centerCrop":
        s = 1.0
    elif mode == "stretch":
        return W / w, H / h
    else:
        s = min(W / w, H / h)
    return s, s


def to_resolve(t, W, H, fit_mode="scaleToFit"):
    """TimelineItem.SetProperty() values for a placement t (with t['w'], t['h'] the source size)."""
    w, h = t["w"], t["h"]
    fx, fy = fit_scale(w, h, W, H, fit_mode)
    c = t["crop"]
    unit_x, unit_y = (w * fx / 100, h * fy / 100) if CALIBRATION["resolve_crop_unit"] == "fitted" else (w / 100, h / 100)
    out = {
        "ZoomGang": False,
        "ZoomX": round(t["sc"] / fx, 6),
        "ZoomY": round(t["sc"] / fy, 6),
        "Pan": round(t["x"] - W / 2, 3),
        "Tilt": round(CALIBRATION["resolve_tilt_sign"] * (t["y"] - H / 2), 3) + 0.0,
        "CropLeft": round(c["l"] * unit_x, 3),
        "CropRight": round(c["r"] * unit_x, 3),
        "CropTop": round(c["t"] * unit_y, 3),
        "CropBottom": round(c["b"] * unit_y, 3),
    }
    if t.get("rot_set") or t.get("deg"):
        out["RotationAngle"] = round(CALIBRATION["resolve_rot_sign"] * float(t.get("deg") or 0), 3)
    return out


def to_fcpxml(t, W, H):
    """{position, scale, rotation, trim: (left, top, right, bottom)} for <adjust-transform> / <adjust-crop>."""
    w, h = t["w"], t["h"]
    f = min(W / w, H / h)                      # FCPXML's "fit" conform
    u = 100.0 / H                              # px -> % of the frame height
    s = t["sc"] / f
    c = t["crop"]
    return {
        "position": (round((t["x"] - W / 2) * u, 4), round(CALIBRATION["fcpxml_y_sign"] * (t["y"] - H / 2) * u, 4)),
        "scale": (round(s, 6), round(s, 6)),
        "rotation": round(CALIBRATION["fcpxml_rot_sign"] * float(t.get("deg") or 0), 4),
        # the clip's own sides in % of the frame height, at its fitted size
        "trim": tuple(round(v, 4) for v in (c["l"] * w * f / H, c["t"] * h * f / H,
                                             c["r"] * w * f / H, c["b"] * h * f / H)),
    }
