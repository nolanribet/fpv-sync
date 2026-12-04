"""The FPV Sync window in Resolve's own UI (Fusion UIManager), opened from Workspace > Scripts > FPV Sync.

The free version of Resolve no longer has UIManager (19.1 and later): FPV Sync.py then opens the tkinter window
instead (ui_tk.py), same settings, same steps. The analysis runs in its own process and the window polls it on a
UIManager timer, so Resolve stays responsive.
"""
import os
import queue
import threading
from fractions import Fraction

from . import jobs
from .layout import LAY_KINDS
from .probe import rate_name
from .session import ROLES, Session

ROLE_KEYS = [k for k, _ in ROLES]
ROLE_LABELS = [l for _, l in ROLES]
RATES = ["23.976", "24", "25", "29.97", "30", "50", "59.94", "60"]


def available(fusion):
    try:
        return fusion is not None and fusion.UIManager is not None
    except Exception:
        return False


class Window:
    def __init__(self, resolve, fusion, bmd):
        self.s = Session(resolve)
        self.fu, self.ui = fusion, fusion.UIManager
        self.disp = bmd.UIDispatcher(self.ui)
        self.q = queue.Queue()
        self.job = None
        ui = self.ui
        self.win = self.disp.AddWindow(
            {"ID": "FPVSync", "WindowTitle": "FPV Sync", "Geometry": [120, 120, 680, 760]},
            ui.VGroup({"Spacing": 6}, [
                ui.Label({"Text": "<b>1. Footage folders</b> (HD, stickcam, DVR of one session)", "Weight": 0}),
                ui.HGroup({"Weight": 0}, [
                    ui.Tree({"ID": "Folders", "HeaderHidden": True, "MinimumSize": [400, 70]}),
                    ui.VGroup({"Weight": 0}, [ui.Button({"ID": "AddFolder", "Text": "Add folder…"}),
                                              ui.Button({"ID": "RemoveFolder", "Text": "Remove"})]),
                ]),
                ui.Label({"Text": "<b>2. Cameras</b>: pick a camera, set what it is and whether its sound stays",
                          "Weight": 0}),
                ui.Tree({"ID": "Cams", "MinimumSize": [400, 110], "Events": {"ItemClicked": True}}),
                ui.HGroup({"Weight": 0}, [
                    ui.Label({"Text": "Role", "Weight": 0}), ui.ComboBox({"ID": "Role"}),
                    ui.CheckBox({"ID": "Sound", "Text": "Keep its sound"}),
                ]),
                ui.Label({"Text": "<b>3. Timeline</b>", "Weight": 0}),
                ui.HGroup({"Weight": 0}, [
                    ui.ComboBox({"ID": "Output"}),
                    ui.LineEdit({"ID": "OutDir", "PlaceholderText": "FCPXML folder (default: next to the footage)"}),
                    ui.Button({"ID": "PickOut", "Text": "…", "Weight": 0}),
                ]),
                ui.HGroup({"Weight": 0}, [
                    ui.Label({"Text": "Frame rate", "Weight": 0}), ui.ComboBox({"ID": "Fps", "Editable": True}),
                    ui.Label({"Text": "Size", "Weight": 0}), ui.LineEdit({"ID": "Size"}),
                    ui.Label({"Text": "Gap between flights (s)", "Weight": 0}), ui.LineEdit({"ID": "Gap"}),
                ]),
                ui.Label({"Text": "<b>4. Picture-in-picture</b>", "Weight": 0}),
                ui.HGroup({"Weight": 0}, [
                    ui.CheckBox({"ID": "PipOn", "Text": "Lay out the cameras after syncing"}),
                    ui.Label({"Text": "Preset", "Weight": 0}), ui.ComboBox({"ID": "Preset"}),
                ]),
                ui.Label({"ID": "PipText", "Weight": 0, "WordWrap": True}),
                ui.Label({"Text": "Edit layouts and presets in the full window: python -m fpvsync_resolve --gui "
                                  "(or in the Premiere panel): they are shared.", "Weight": 0, "WordWrap": True}),
                ui.HGroup({"Weight": 0}, [
                    ui.Button({"ID": "Go", "Text": "Match & Sync"}),
                    ui.Button({"ID": "Stop", "Text": "Stop", "Hidden": True}),
                    ui.Label({"ID": "Why", "Text": ""}),
                ]),
                ui.Slider({"ID": "Bar", "Minimum": 0, "Maximum": 1000, "Enabled": False, "Weight": 0}),
                ui.Label({"ID": "Status", "Text": "", "WordWrap": True, "Weight": 0}),
                ui.TextEdit({"ID": "Report", "ReadOnly": True, "Font": ui.Font({"Family": "Consolas"})}),
            ]))
        self.it = self.win.GetItems()
        it = self.it
        hdr = it["Cams"].NewItem()
        for i, t in enumerate(("Camera", "Formats", "Clips", "Role", "Sound")):
            hdr.Text[i] = t
        it["Cams"].SetHeaderItem(hdr)
        it["Cams"].ColumnCount = 5
        it["Cams"].ColumnWidth[0] = 210
        it["Role"].AddItems(ROLE_LABELS)
        it["Output"].AddItems(["Build it in this project", "Write an FCPXML file"])
        it["Output"].CurrentIndex = 0 if self.s.output == "api" else 1
        it["OutDir"].Text = self.s.out_dir
        it["Fps"].AddItems(RATES)
        it["Gap"].Text = f"{self.s.gap:g}"
        it["PipOn"].Checked = self.s.layout.on
        it["Preset"].AddItems(self.s.layout.preset_names())
        names = self.s.layout.preset_names()
        if self.s.layout.preset_name in names:
            it["Preset"].CurrentIndex = names.index(self.s.layout.preset_name)
        self.show_pip()

        on = self.win.On
        on.FPVSync.Close = lambda ev: self.close()
        on.AddFolder.Clicked = lambda ev: self.add_folder()
        on.RemoveFolder.Clicked = lambda ev: self.remove_folder()
        on.Cams.ItemClicked = lambda ev: self.pick_cam()
        on.Role.CurrentIndexChanged = lambda ev: self.set_role()
        on.Sound.Clicked = lambda ev: self.set_sound()
        on.Output.CurrentIndexChanged = lambda ev: (self.changed(), self.fill_format())
        on.PickOut.Clicked = lambda ev: self.pick_out()
        on.Preset.CurrentIndexChanged = lambda ev: self.pick_preset()
        on.Go.Clicked = lambda ev: self.start()
        on.Stop.Clicked = lambda ev: self.stop()
        self.timer = self.ui.Timer({"ID": "Poll", "Interval": 150})
        self.disp.On.Poll.Timeout = lambda ev: self.poll()
        self.timer.Start()
        self.refresh_folders()
        threading.Thread(target=lambda: self.q.put(("env", jobs.check())), daemon=True).start()
        if self.s.folders:
            self.load_cameras()
        self.changed()

    def run(self):
        self.win.Show()
        self.disp.RunLoop()
        self.win.Hide()

    def close(self):
        if self.job:
            self.job.stop()
            self.job.stop()                    # closing the window cancels the run
        try:
            self.timer.Stop()
        except Exception:
            pass
        self.s.save()
        self.disp.ExitLoop()

    # ---- folders and cameras
    def refresh_folders(self):
        t = self.it["Folders"]
        t.Clear()
        for f in self.s.folders:
            row = t.NewItem()
            row.Text[0] = f
            t.AddTopLevelItem(row)

    def add_folder(self):
        d = self.fu.RequestDir(self.s.folders[-1] if self.s.folders else "")
        if d:
            d = os.path.normpath(str(d))
            if d not in self.s.folders:
                self.s.folders.append(d)
                self.refresh_folders()
                self.load_cameras()

    def remove_folder(self):
        cur = self.it["Folders"].CurrentItem()
        if cur:
            f = cur.Text[0]
            self.s.folders = [x for x in self.s.folders if x != f]
            self.refresh_folders()
            self.load_cameras()

    def load_cameras(self):
        self.status("Looking at the cameras…")

        def work():
            try:
                self.s.scan()
                self.q.put(("cams", self.s.load_cameras()))
            except Exception as e:
                self.q.put(("error", f"Cameras: {e}"))
        threading.Thread(target=work, daemon=True).start()

    def draw_cams(self):
        t = self.it["Cams"]
        t.Clear()
        self.rows = {}
        for g in self.s.groups:
            row = t.NewItem()
            row.Text[0] = g["name"]
            row.Text[1] = ", ".join(g["formats"])
            row.Text[2] = str(g["clips"])
            row.Text[3] = dict(ROLES).get(self.s.role(g), "?")
            row.Text[4] = "on" if self.s.sound_kept(g) else "off"
            t.AddTopLevelItem(row)
            self.rows[g["key"]] = row
        self.fill_format()
        self.changed()

    def _cur_group(self):
        cur = self.it["Cams"].CurrentItem()
        if not cur:
            return None
        return next((g for g in self.s.groups if self.rows.get(g["key"]) and
                     self.rows[g["key"]].Text[0] == cur.Text[0] and self.rows[g["key"]].Text[1] == cur.Text[1]), None)

    def pick_cam(self):
        g = self._cur_group()
        if g:
            r = self.s.role(g)
            self._quiet = True
            self.it["Role"].CurrentIndex = ROLE_KEYS.index(r) if r in ROLE_KEYS else 0
            self.it["Sound"].Checked = self.s.sound_kept(g)
            self._quiet = False

    def set_role(self):
        g = self._cur_group()
        if g and not getattr(self, "_quiet", False):
            self.s.chosen[g["key"]] = ROLE_KEYS[self.it["Role"].CurrentIndex]
            self.rows[g["key"]].Text[3] = ROLE_LABELS[self.it["Role"].CurrentIndex]
            self.rows[g["key"]].Text[4] = "on" if self.s.sound_kept(g) else "off"
            self.it["Sound"].Checked = self.s.sound_kept(g)
            self.changed()

    def set_sound(self):
        g = self._cur_group()
        if g and not getattr(self, "_quiet", False):
            self.s.audio[g["key"]] = bool(self.it["Sound"].Checked)
            self.rows[g["key"]].Text[4] = "on" if self.it["Sound"].Checked else "off"

    # ---- timeline and PiP
    def fill_format(self):
        try:
            self.s.output = "api" if self.it["Output"].CurrentIndex == 0 else "fcpxml"
            fps, w, h = self.s.default_format()
            self.it["Fps"].CurrentText = rate_name(fps)
            self.it["Size"].Text = f"{w}x{h}"
        except Exception:
            pass

    def pick_out(self):
        d = self.fu.RequestDir(self.it["OutDir"].Text or "")
        if d:
            self.it["OutDir"].Text = os.path.normpath(str(d))

    def pick_preset(self):
        name = self.it["Preset"].CurrentText
        if name:
            self.s.layout.load_preset(name, self._size()[0])
            self.show_pip()

    def show_pip(self):
        names = {"hd": "HD", "stick": "Stickcam", "dvr": "DVR"}
        self.it["PipText"].Text = "  ·  ".join(f"{names[k]}: {self.s.layout.describe(k)}" for k in LAY_KINDS)

    def _size(self):
        try:
            w, h = (int(x) for x in self.it["Size"].Text.lower().replace("×", "x").split("x"))
            return w, h
        except ValueError:
            return 1920, 1080

    # ---- run
    def status(self, msg):
        self.it["Status"].Text = msg

    def changed(self):
        self.s.output = "api" if self.it["Output"].CurrentIndex == 0 else "fcpxml"
        self.s.out_dir = self.it["OutDir"].Text.strip()
        why = self.s.ready()
        self.it["Why"].Text = why
        self.it["Go"].Enabled = not why and not self.job

    def start(self):
        self.changed()
        if self.s.ready() or self.job:
            return
        try:
            fr = Fraction(self.it["Fps"].CurrentText)
            for nominal in (24, 30, 48, 60):
                if abs(float(fr) - nominal * 1000 / 1001) < 0.005:
                    fr = Fraction(nominal * 1000, 1001)
            self.s.fps = fr
            self.s.width, self.s.height = self._size()
            self.s.gap = float(self.it["Gap"].Text or 30)
        except (ValueError, ZeroDivisionError) as e:
            return self.status(f"Check the values: {e}")
        self.s.layout.on = bool(self.it["PipOn"].Checked)
        self.it["Report"].PlainText = ""
        self.it["Go"].Enabled = False
        self.it["Stop"].Hidden = False
        self.it["Stop"].Text = "Stop"
        self.status("Analysing the footage…")
        self.job = self.s.start(on_progress=lambda f, eta, label: self.q.put(("prog", (f, eta, label))),
                                on_line=lambda l: self.q.put(("line", l)))

        def wait(job=self.job):
            try:
                self.q.put(("result", job.run()))
            except Exception as e:
                self.q.put(("error", str(e)))
        threading.Thread(target=wait, daemon=True).start()

    def stop(self):
        if self.job:
            self.job.stop()
            if self.job.stop_level == 1:
                self.it["Stop"].Text = "Stopping… click to cancel"

    def report(self, line):
        self.it["Report"].PlainText = self.it["Report"].PlainText + line + "\n"

    def finish(self, res):
        self.status("Building the timeline…")
        try:
            plan, where, warnings = self.s.finish(
                res, progress=lambda f, label: (setattr(self.it["Bar"], "Value", int(f * 1000)), self.status(label)),
                log=self.report)
        except Exception as e:
            return self.fail(str(e))
        lines = [f"{r['status']:<13} {r['file'] or '':<28} {r['detail']}" for r in plan.rows]
        lines += ["! " + w for w in warnings]
        self.it["Report"].PlainText = self.it["Report"].PlainText + "\n".join(lines) + "\n"
        done = plan.summary + "  →  " + where
        if self.s.output == "fcpxml":
            done += "   (File > Import > Timeline…)"
        self.status(done)
        self.it["Bar"].Value = 1000
        self.end_run()

    def fail(self, msg):
        self.status(msg.splitlines()[0] if msg else "Failed")
        self.report(msg)
        self.end_run()

    def end_run(self):
        self.job = None
        self.it["Stop"].Hidden = True
        self.changed()

    def poll(self):
        try:
            while True:
                kind, val = self.q.get_nowait()
                if kind == "prog":
                    f, eta, label = val
                    self.it["Bar"].Value = int(f * 1000)
                    self.status(label + (f"  (~{eta // 60}:{eta % 60:02d} left)" if eta else ""))
                elif kind == "line":
                    self.report(val)
                elif kind == "cams":
                    self.status("")
                    self.draw_cams()
                elif kind == "env" and val:
                    self.status(val)
                elif kind == "result":
                    self.finish(val)
                elif kind == "error":
                    self.fail(val)
        except queue.Empty:
            pass


def run(resolve, fusion, bmd):
    Window(resolve, fusion, bmd).run()
