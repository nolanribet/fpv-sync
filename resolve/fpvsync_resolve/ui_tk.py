"""The FPV Sync window in tkinter: used when Resolve's own UIManager isn't there (the free version since 19.1),
and from outside Resolve (python -m fpvsync_resolve --gui)."""
import os
import queue
import threading
import tkinter as tk
from fractions import Fraction
from tkinter import filedialog, messagebox, ttk

from . import jobs
from .layout import ANCHOR_NAME, LAY_KINDS, MODES
from .probe import rate_name
from .session import ROLES, Session

ROLE_LABEL = dict(ROLES)
ROLE_BY_LABEL = {v: k for k, v in ROLES}
KIND_LABEL = {"hd": "HD", "stick": "Stickcam", "dvr": "DVR"}
MODE_LABEL = dict(MODES)
MODE_BY_LABEL = {v: k for k, v in MODES}
ANCHOR_BY_LABEL = {v: k for k, v in ANCHOR_NAME.items()}
RATES = ["23.976", "24", "25", "29.97", "30", "50", "59.94", "60"]


class App:
    def __init__(self, root, resolve=None):
        self.root, self.s = root, Session(resolve)
        self.q = queue.Queue()                 # what the worker threads hand to the window
        self.job = None
        root.title("FPV Sync for DaVinci Resolve")
        root.minsize(620, 640)
        pad = {"padx": 8, "pady": 4}
        main = ttk.Frame(root)
        main.pack(fill="both", expand=True)

        # 1. folders
        f = ttk.LabelFrame(main, text="1. Footage folders (HD, stickcam, DVR: one session)")
        f.pack(fill="x", **pad)
        self.lst = tk.Listbox(f, height=4)
        self.lst.pack(side="left", fill="x", expand=True, padx=4, pady=4)
        b = ttk.Frame(f)
        b.pack(side="right", padx=4)
        ttk.Button(b, text="Add folder…", command=self.add_folder).pack(fill="x", pady=2)
        ttk.Button(b, text="Remove", command=self.remove_folder).pack(fill="x", pady=2)

        # 2. cameras
        self.camf = ttk.LabelFrame(main, text="2. Cameras: what each one is, and whether its sound stays")
        self.camf.pack(fill="x", **pad)
        self.cam_rows = ttk.Frame(self.camf)
        self.cam_rows.pack(fill="x", padx=4, pady=4)

        # 3. timeline
        t = ttk.LabelFrame(main, text="3. Timeline")
        t.pack(fill="x", **pad)
        self.out = tk.StringVar(value=self.s.output)
        r1 = ttk.Frame(t)
        r1.pack(fill="x", padx=4, pady=2)
        api = ttk.Radiobutton(r1, text="Build it in the open Resolve project", variable=self.out, value="api",
                              command=lambda: (self.changed(), self.fill_format()))
        api.pack(side="left")
        if not resolve:
            api.state(["disabled"])
            self.out.set("fcpxml")
        ttk.Radiobutton(r1, text="Write an FCPXML file (File > Import > Timeline)", variable=self.out,
                        value="fcpxml", command=lambda: (self.changed(), self.fill_format())).pack(side="left", padx=10)
        r2 = ttk.Frame(t)
        r2.pack(fill="x", padx=4, pady=2)
        ttk.Label(r2, text="FCPXML folder:").pack(side="left")
        self.out_dir = tk.StringVar(value=self.s.out_dir)
        ttk.Entry(r2, textvariable=self.out_dir).pack(side="left", fill="x", expand=True, padx=4)
        ttk.Button(r2, text="…", width=3, command=self.pick_out).pack(side="left")
        r3 = ttk.Frame(t)
        r3.pack(fill="x", padx=4, pady=2)
        ttk.Label(r3, text="Frame rate").pack(side="left")
        self.fps = tk.StringVar()
        ttk.Combobox(r3, textvariable=self.fps, values=RATES, width=7).pack(side="left", padx=4)
        ttk.Label(r3, text="Size").pack(side="left", padx=(10, 0))
        self.size = tk.StringVar()
        ttk.Entry(r3, textvariable=self.size, width=11).pack(side="left", padx=4)
        ttk.Label(r3, text="Seconds between flights").pack(side="left", padx=(10, 0))
        self.gap = tk.StringVar(value=f"{self.s.gap:g}")
        ttk.Spinbox(r3, from_=0, to=600, textvariable=self.gap, width=5).pack(side="left", padx=4)

        # 4. PiP
        p = ttk.LabelFrame(main, text="4. Picture-in-picture")
        p.pack(fill="x", **pad)
        r = ttk.Frame(p)
        r.pack(fill="x", padx=4, pady=2)
        self.pip_on = tk.BooleanVar(value=self.s.layout.on)
        ttk.Checkbutton(r, text="Lay out the cameras after syncing", variable=self.pip_on).pack(side="left")
        ttk.Label(r, text="Preset").pack(side="left", padx=(16, 4))
        self.preset = tk.StringVar(value=self.s.layout.preset_name or "Default")
        self.preset_box = ttk.Combobox(r, textvariable=self.preset, values=self.s.layout.preset_names(), width=18,
                                       state="readonly")
        self.preset_box.pack(side="left")
        self.preset_box.bind("<<ComboboxSelected>>", lambda e: self.load_preset())
        ttk.Button(r, text="Save as…", command=self.save_preset).pack(side="left", padx=4)
        self.lay_vars = {}
        grid = ttk.Frame(p)
        grid.pack(fill="x", padx=4, pady=2)
        for j, h in enumerate(("", "Mode", "Spot", "Width px", "Crop % T R B L", "Turn")):
            ttk.Label(grid, text=h).grid(row=0, column=j, sticky="w", padx=2)
        for i, k in enumerate(LAY_KINDS, 1):
            v = {"mode": tk.StringVar(), "at": tk.StringVar(), "width": tk.StringVar(), "crop": tk.StringVar(),
                 "rot": tk.StringVar()}
            self.lay_vars[k] = v
            ttk.Label(grid, text=KIND_LABEL[k]).grid(row=i, column=0, sticky="w", padx=2)
            ttk.Combobox(grid, textvariable=v["mode"], values=[m for _, m in MODES], width=10,
                         state="readonly").grid(row=i, column=1, padx=2)
            ttk.Combobox(grid, textvariable=v["at"], values=[n for a, n in ANCHOR_NAME.items() if a != "free"],
                         width=13, state="readonly").grid(row=i, column=2, padx=2)
            ttk.Entry(grid, textvariable=v["width"], width=8).grid(row=i, column=3, padx=2)
            ttk.Entry(grid, textvariable=v["crop"], width=16).grid(row=i, column=4, padx=2)
            ttk.Combobox(grid, textvariable=v["rot"], values=["0", "90", "180", "270"], width=5).grid(row=i, column=5,
                                                                                                    padx=2)
        self.show_layout()

        # run
        g = ttk.Frame(main)
        g.pack(fill="x", **pad)
        self.go = ttk.Button(g, text="Match & Sync", command=self.start)
        self.go.pack(side="left")
        self.stop_b = ttk.Button(g, text="Stop", command=self.stop)
        self.why = ttk.Label(g, text="", foreground="#a60")
        self.why.pack(side="left", padx=10)
        self.bar = ttk.Progressbar(main, maximum=1000)
        self.bar.pack(fill="x", padx=8)
        self.status = ttk.Label(main, text="", wraplength=600)
        self.status.pack(fill="x", padx=8, pady=2)
        self.report = tk.Text(main, height=10, wrap="none")
        self.report.pack(fill="both", expand=True, padx=8, pady=(0, 8))

        self.refresh_folders()
        threading.Thread(target=lambda: self.q.put(("env", jobs.check())), daemon=True).start()
        self.root.after(100, self.poll)
        if self.s.folders:
            self.load_cameras()
        else:
            self.changed()

    # ---- folders and cameras
    def refresh_folders(self):
        self.lst.delete(0, "end")
        for f in self.s.folders:
            self.lst.insert("end", f)

    def add_folder(self):
        d = filedialog.askdirectory(title="Folder with the session's footage")
        if d and os.path.normpath(d) not in self.s.folders:
            self.s.folders.append(os.path.normpath(d))
            self.refresh_folders()
            self.load_cameras()

    def remove_folder(self):
        for i in reversed(self.lst.curselection()):
            del self.s.folders[i]
        self.refresh_folders()
        self.load_cameras()

    def load_cameras(self):
        self.set_status("Looking at the cameras…")
        self.go.state(["disabled"])

        def work():
            try:
                self.s.scan()
                self.q.put(("cams", self.s.load_cameras()))
            except Exception as e:
                self.q.put(("error", f"Cameras: {e}"))
        threading.Thread(target=work, daemon=True).start()

    def draw_cameras(self):
        for w in self.cam_rows.winfo_children():
            w.destroy()
        if not self.s.groups:
            ttk.Label(self.cam_rows, text="No video files in these folders." if self.s.folders
                      else "Add a folder first.").pack(anchor="w")
        for i, g in enumerate(self.s.groups):
            txt = f"{g['name']}  ·  {', '.join(g['formats'])}  ·  {g['clips']} clip{'s' if g['clips'] != 1 else ''}" \
                  f"  ·  {', '.join(g['folders'][:3])}"
            ttk.Label(self.cam_rows, text=txt).grid(row=i, column=0, sticky="w")
            role = tk.StringVar(value=ROLE_LABEL.get(self.s.role(g), ""))
            cb = ttk.Combobox(self.cam_rows, textvariable=role, values=[l for _, l in ROLES], width=10, state="readonly")
            cb.grid(row=i, column=1, padx=6)
            snd = tk.BooleanVar(value=self.s.sound_kept(g))

            def on_role(e=None, g=g, role=role, snd=snd):
                self.s.chosen[g["key"]] = ROLE_BY_LABEL.get(role.get(), "")
                snd.set(self.s.sound_kept(g))
                self.changed()
            cb.bind("<<ComboboxSelected>>", on_role)
            ttk.Checkbutton(self.cam_rows, text="sound", variable=snd,
                            command=lambda g=g, snd=snd: self.s.audio.__setitem__(g["key"], snd.get())
                            ).grid(row=i, column=2)
        self.fill_format()
        self.changed()

    def fill_format(self):
        try:
            self.s.output = self.out.get()
            fps, w, h = self.s.default_format()
            self.fps.set(rate_name(fps))
            self.size.set(f"{w}x{h}")
        except Exception:
            pass

    # ---- PiP
    def show_layout(self):
        for k, v in self.lay_vars.items():
            L = self.s.layout.lay[k]
            v["mode"].set(MODE_LABEL.get(L.get("mode"), "None"))
            v["at"].set(ANCHOR_NAME.get(L.get("at") or "c", "Centre"))
            v["width"].set(str(L.get("width") or ""))
            c = L.get("crop")
            v["crop"].set(" ".join(f"{c.get(s, 0):g}" for s in "trbl") if c else "")
            v["rot"].set(str(L.get("rot") or 0))

    def read_layout(self):
        for k, v in self.lay_vars.items():
            L = self.s.layout.lay[k]
            L["mode"] = MODE_BY_LABEL.get(v["mode"].get(), L.get("mode"))
            at = ANCHOR_BY_LABEL.get(v["at"].get())
            if at and not (L.get("at") == "free" and at == "free"):
                L["at"] = at
            L["width"] = int(float(v["width"].get())) if v["width"].get().strip() else None
            parts = v["crop"].get().replace(",", " ").split()
            if parts:
                nums = [float(x) for x in (parts + ["0"] * 4)[:4]]
                L["crop"] = dict(zip("trbl", nums))
            else:
                L["crop"] = None
            rot = int(float(v["rot"].get() or 0)) % 360
            L["rot"] = rot or None
        self.s.layout.on = self.pip_on.get()

    def load_preset(self):
        w = self.timeline_size()[0]
        self.s.layout.load_preset(self.preset.get(), w)
        self.show_layout()

    def save_preset(self):
        from tkinter import simpledialog
        name = simpledialog.askstring("Save PiP preset", "Preset name:", parent=self.root)
        if not name:
            return
        try:
            self.read_layout()
        except ValueError as e:
            return messagebox.showerror("FPV Sync", f"PiP values: {e}")
        w, h = self.timeline_size()
        self.s.layout.save_preset(name, w, h)
        self.s.save()
        self.preset_box["values"] = self.s.layout.preset_names()
        self.preset.set(name)

    def timeline_size(self):
        try:
            w, h = (int(x) for x in self.size.get().lower().replace("×", "x").split("x"))
            return w, h
        except ValueError:
            return 1920, 1080

    # ---- run
    def changed(self):
        self.s.output = self.out.get()
        self.s.out_dir = self.out_dir.get().strip()
        why = self.s.ready()
        self.why.config(text=why)
        if why or self.job:
            self.go.state(["disabled"])
        else:
            self.go.state(["!disabled"])

    def pick_out(self):
        d = filedialog.askdirectory(title="Where the FCPXML file goes")
        if d:
            self.out_dir.set(os.path.normpath(d))
            self.changed()

    def set_status(self, msg):
        self.status.config(text=msg)

    def start(self):
        self.changed()
        if self.s.ready():
            return
        try:
            self.read_layout()
            fr = Fraction(self.fps.get())
            for nominal in (24, 30, 48, 60):
                if abs(float(fr) - nominal * 1000 / 1001) < 0.005:
                    fr = Fraction(nominal * 1000, 1001)
            self.s.fps = fr
            self.s.width, self.s.height = self.timeline_size()
            self.s.gap = float(self.gap.get())
        except (ValueError, ZeroDivisionError) as e:
            return messagebox.showerror("FPV Sync", f"Check the values: {e}")
        self.report.delete("1.0", "end")
        self.go.state(["disabled"])
        self.stop_b.pack(side="left", padx=6)
        self.stop_b.config(text="Stop")
        self.set_status("Analysing the footage…")
        self.job = self.s.start(on_progress=lambda f, eta, label: self.q.put(("prog", (f, eta, label))),
                                on_line=lambda l: self.q.put(("line", l)))

        def wait(job=self.job):
            try:
                self.q.put(("result", job.run()))
            except Exception as e:
                self.q.put(("error", str(e)))
        threading.Thread(target=wait, daemon=True).start()

    def stop(self):
        if not self.job:
            return
        self.job.stop()
        if self.job.stop_level == 1:
            self.stop_b.config(text="Stopping… click to cancel")
            self.set_status("Stopping: lining up what's analysed so far")

    def finish(self, res):
        self.set_status("Building the timeline…")
        self.root.update_idletasks()
        try:
            plan, where, warnings = self.s.finish(
                res, progress=lambda f, label: (self.bar.config(value=f * 1000), self.set_status(label),
                                                self.root.update_idletasks()),
                log=lambda l: self.report.insert("end", l + "\n"))
        except Exception as e:
            return self.fail(str(e))
        for r in plan.rows:
            self.report.insert("end", f"{r['status']:<13} {r['file'] or '':<28} {r['detail']}\n")
        for w in warnings:
            self.report.insert("end", "! " + w + "\n")
        done = plan.summary + "  →  " + where
        if self.s.output == "fcpxml":
            done += "\nIn Resolve: File > Import > Timeline…, pick that file."
        self.set_status(done)
        self.bar.config(value=1000)
        self.end_run()

    def fail(self, msg):
        self.set_status(msg.splitlines()[0] if msg else "Failed")
        self.report.insert("end", msg + "\n")
        self.end_run()

    def end_run(self):
        self.job = None
        self.stop_b.pack_forget()
        self.changed()

    def poll(self):
        try:
            while True:
                kind, val = self.q.get_nowait()
                if kind == "prog":
                    f, eta, label = val
                    self.bar.config(value=f * 1000)
                    self.set_status(label + (f"  (~{eta // 60}:{eta % 60:02d} left)" if eta else ""))
                elif kind == "line":
                    self.report.insert("end", val + "\n")
                    self.report.see("end")
                elif kind == "cams":
                    self.set_status("")
                    self.draw_cameras()
                elif kind == "env" and val:
                    self.set_status(val)
                    messagebox.showwarning("FPV Sync", val)
                elif kind == "result":
                    self.finish(val)
                elif kind == "error":
                    self.fail(val)
        except queue.Empty:
            pass
        self.root.after(100, self.poll)


def run(resolve=None):
    root = tk.Tk()
    App(root, resolve)
    root.mainloop()
