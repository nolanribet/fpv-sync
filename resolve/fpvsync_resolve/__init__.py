"""FPV Sync for DaVinci Resolve.

The analysis is the same fpvsync.py the Premiere panel runs (in a separate Python process, through its --job
protocol). This package turns its result into a Resolve timeline: straight through Resolve's scripting API, or as an
FCPXML file to import with File > Import > Timeline (works in the free version too).
"""
__version__ = "0.4.0-resolve.1"
