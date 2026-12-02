"""Figure 8 - process data of the BOPET regulation run, built natively in OriginLab Origin 2024.

Run:  python -I tools/make_fig8_origin.py [package_root]
      (default package root = parent of ``tools``; optional ``--outdir DIR`` writes the outputs to DIR instead of ``figures/``
       and ``--raw-dir DIR`` keeps the untouched Origin exports there for inspection)

Reads  data/experiment.csv, data/writes.csv, data/profiles.csv, data/summary.json  (every number, time, axis range and
       count in the figure is computed from these files; nothing is typed in by hand)
Writes Figure_8.pdf (vector, Arial embedded), Figure_8.eps, Figure_8.tiff (600 dpi), Figure_8.opju (Origin project with the
       data workbooks and the 7-layer graph page - the re-editable master), Figure_8.origin-preview.png (200 dpi render of the
       PDF) and Figure_8.manifest.json (page size, layer frames, every text item with its bounding box, fonts, series styles,
       event lines, legend, Y ranges, profile means, verification numbers).

How the page is built (all inside one private Origin instance started through originpro / OriginExt; ``op.attach`` is never
called and the instance is always closed with ``op.exit()`` in a ``finally`` block):
  * one graph page, sized in pixels with ``page.kar=0; page.unit=4; page.width=..; page.height=..``
    (``page.kar`` must be 0: otherwise every assignment keeps the aspect ratio and truncates to whole units)
  * 7 layers: the template layer + 6 x ``layadd type:=normal``
  * every layer is positioned through its own LabTalk context:
    ``layer.fixed=1; layer.unit=2; layer.left/top/width/height`` (inches)
  * axis box / ticks / fonts: ``layer.x.showAxes=3; layer.x.ticks=1|4; layer.x.thickness``; ``layer.x.label.font/pt``
  * series styling: ``set <plot> -w <pt*500> -d <style>`` plus the plot ``color`` property
  * event lines: ``draw -n <name> -l -v <t>`` (attached to layer and scales -> spans the frame) + ``color`` property
  * panel letters: ``label -p 0 0 -n <name> \\b((a))`` then ``attach=2`` and the ``x``/``y`` centre (scale units)
  * legend: ``legend`` command in layer (g), ``page.legendupdatemode=2``, text with ``\\l(n)``, positioned through
    ``x1``/``y1`` (top-left corner, scale units)
  * exports: ``expgraph -sw type:=pdf|eps filename:=... overwrite:=replace tr.Margin:=2`` (+ ``tr2.PDF.Fonts.Embed:=1``,
    ``tr.Advanced.Resolution:=0 tr.Advanced.DPI:=600``); project: ``op.save``

Two limits of the installed Origin build (10.1.0.178, "Origin 2024 SR1") are handled after the export and reported in the
manifest; nothing else in the exports is touched:
  * OriginLab FAQ-1203 "Lines that appear hovering over text of graphs" (forum topic 48427): every text object is exported with
    a stray segment along its top edge.  In the PDF it is the only stroke that Origin emits immediately after a text run
    (``ET Q [width/line-cap/colour ops] m l S``); in the EPS it is the ``m / l / sw / st`` block right after an ``xs`` run.
    These segments are removed from the PDF and EPS content.  Legend symbol lines always start their own group and are kept.
  * the PDF MediaBox is rounded up to whole points, so the page is 492 pt wide (6.833 in); 6.84 in = 492.48 pt would be
    exported as 493 pt.  The TIFF is a 600 dpi rasterisation of the cleaned PDF (Origin's own raster export places text
    slightly differently from its PDF export, so the two are not pixel-compatible).
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
import types
from pathlib import Path

# --------------------------------------------------------------------------------------------------
# bootstrap: pandas is broken in this Anaconda env (numexpr/bottleneck built for NumPy 1.x); originpro only needs the name
# at import time, so stub it.  Nothing in the environment is modified.
sys.modules['pandas'] = types.ModuleType('pandas')
import originpro as op  # noqa: E402

# --------------------------------------------------------------------------------------------------
# style constants (layout in inches, fonts in pt at the final size)
PAGE_W_IN = 6.83           # Origin page width.  Origin rounds the PDF MediaBox up to whole points: 4098 dots (6.83 in =
PAGE_W = PAGE_W_IN         # 491.8 pt) are exported as 492 pt, the closest to 6.84 in = 492.48 pt (4104 dots -> 493 pt)
PAGE_DPI = 600             # page dots per inch used by Origin (page.resx)
FRAME_L_W = 3.20           # left column frame width  (spec 3.2-3.4)
FRAME_R_W = 2.30           # right column frame width  (spec 2.3-2.5)
FRAME_S_H = 1.08           # frame height of (a)-(f)  (spec 1.0-1.15; at 8 pt the longest Y title is about as long as the frame)
FRAME_G_H = 1.90           # frame height of (g)      (spec 1.9-2.1)
M_LEFT = 0.60              # left page margin (Y tick labels + Y title of the left column)
COL_GAP = 0.64             # gap between the columns (Y title + Y tick labels of the right column)
M_TOP = 0.19               # top page margin (room for the panel letters above the top frames)
ROW_GAP_MIN = 0.21         # minimum vertical gap between stacked frames (room for the next panel letter)
TITLE_CLEARANCE_PT = 3.0   # white space between the ends of two neighbouring rotated Y titles
M_RIGHT_MIN = 0.08         # minimum right page margin
M_BOTTOM = 0.03            # bottom page margin
X_LABEL_TOP_PT = 4.0       # top of the X tick-label box below the frame (calibrated: layer.*.label.offset = +20)
X_LABEL_H_PT, X_TITLE_H_PT, GAP_LABEL_TITLE_PT = 8.0, 9.0, 6.5
LEGEND_LINES, LEGEND_LINE_PT, GAP_TITLE_LEGEND_PT = 2, 9.8, 4.0
LABEL_OFFSET = 20          # layer.*.label.offsetH / offsetV in % of the font size (positive = towards the axis)
TICK_MAJOR, TICK_MINOR = 3.5, 2.0    # Origin tick-length units ~ 1.02 pt each  ->  3.6 pt / 2.0 pt
PANEL_DX_IN, PANEL_DY_IN = 0.02, 0.035   # panel letter: left of the frame edge / above the frame top
FS_TICK, FS_TITLE, FS_PANEL, FS_LEGEND = 8, 8, 10, 8   # axis titles at 8 pt (Elsevier minimum 7 pt): the four long Y titles
                                                        # then clear the panel letters of the frames below them
LW_DATA, LW_REF, LW_EVENT, LW_FRAME = 1.1, 0.7, 0.6, 0.6
COL_PV, COL_SP, COL_TARGET, COL_LIMIT = (0, 0, 0), (0, 0, 255), (0, 0, 0), (255, 0, 0)
COL_EV_OP, COL_EV_APP = (128, 128, 128), (0, 128, 0)
COL_BASE, COL_BEFORE, COL_AFTER = (0, 0, 0), (255, 0, 0), (0, 0, 255)
STYLE_SOLID, STYLE_DASH, STYLE_DOT, STYLE_DASHDOT, STYLE_SHORTDASH = 0, 1, 2, 3, 5   # ``set -d`` / ``draw -d`` index
STYLE_NAME = {0: 'solid', 1: 'dash', 2: 'dot', 3: 'dash-dot', 5: 'short dash'}
SIGMA_TITLE = 'Cross-web 2-sigma (%)'   # U+03C3 makes this Origin build emit a Type 3 font, so "sigma" is spelled out
MICRO = '\u00b5'
LETTERS = 'abcdefg'
# tick length / thickness of all four axes (bottom/left and the opposite axes that draw the top/right edges of the box)
TICK_LT = ('layer.x.ticklength = %g; layer.x.mticklength = %g; layer.y.ticklength = %g; layer.y.mticklength = %g;'
           ' layer.x.tickthickness = %g; layer.y.tickthickness = %g; layer.x.mtickthickness = %g; layer.y.mtickthickness = %g;'
           ' layer.x2.ticklength = %g; layer.x2.mticklength = %g; layer.y2.ticklength = %g; layer.y2.mticklength = %g;'
           ' layer.x2.tickthickness = %g; layer.y2.tickthickness = %g; layer.x2.mtickthickness = %g; layer.y2.mtickthickness = %g;'
           % ((TICK_MAJOR, TICK_MINOR) * 2 + (LW_FRAME,) * 4 + (TICK_MAJOR, TICK_MINOR) * 2 + (LW_FRAME,) * 4))


def log(msg):
    print(msg if isinstance(msg, str) else ascii(msg), flush=True)


def origin_pids():
    """PIDs of running Origin processes (only used to wait for our own instance to disappear; nothing is ever killed)"""
    try:
        out = subprocess.run(['tasklist', '/FI', 'IMAGENAME eq Origin64.exe', '/FO', 'CSV', '/NH'],
                             capture_output=True, text=True, timeout=20).stdout
        return {int(m.group(1)) for m in re.finditer(r'"Origin64\.exe","(\d+)"', out)}
    except Exception:  # noqa
        return set()


def wait_origin_exit(before, timeout=120):
    """block until every Origin process that was NOT running before we started has gone"""
    t0 = time.time()
    while time.time() - t0 < timeout:
        if not (origin_pids() - before):
            return []
        time.sleep(0.5)
    return sorted(origin_pids() - before)


# --------------------------------------------------------------------------------------------------
# data
def fnum(s):
    s = (s or '').strip()
    if s in ('', 'None', 'nan', 'NaN', 'NA'):
        return float('nan')
    try:
        return float(s)
    except ValueError:
        return float('nan')


def read_csv(path):
    with open(path, encoding='utf-8', newline='') as f:
        return list(csv.DictReader(f))


def col(rows, key):
    return [fnum(r.get(key, '')) for r in rows]


def finite(vals):
    return [v for v in vals if v == v]


def nice_leq(x):
    """largest number of the form 1, 2, 2.5, 5 x 10^k that is <= x"""
    e = math.floor(math.log10(x)) if x > 0 else 0
    best = 1.0
    for k in range(e - 1, e + 2):
        for m in (1, 2, 2.5, 5):
            v = m * 10 ** k
            if v <= x * (1 + 1e-9) and v > best:
                best = v
    return best


def nice_range(lo, hi, max_intervals=5):
    """round [lo, hi] outward to nice increments with a 5 % margin; returns (from, to, inc, decimals)"""
    if not (lo <= hi):
        lo, hi = (lo - 1, hi + 1) if lo == hi else (hi, lo)
    span = hi - lo
    pad = 0.05 * span if span > 0 else 1.0
    lo_p, hi_p = lo - pad, hi + pad
    # smallest step of the ladder 1, 2, 2.5, 5 x 10^k giving at most max_intervals intervals
    e = math.floor(math.log10((hi_p - lo_p) / max_intervals)) if hi_p > lo_p else 0
    step = None
    for k in range(e - 1, e + 3):
        for m in (1, 2, 2.5, 5):
            v = m * 10 ** k
            if math.ceil((hi_p - lo_p) / v - 1e-9) <= max_intervals and (step is None or v < step):
                step = v
    fo = math.floor(lo_p / step + 1e-9) * step
    to = math.ceil(hi_p / step - 1e-9) * step
    dec = 0 if step >= 1 else int(math.ceil(-math.log10(step) - 1e-9))
    if abs(step * 10 ** dec - round(step * 10 ** dec)) > 1e-6:
        dec += 1
    return round(fo, 10), round(to, 10), step, dec


def load_data(root):
    D = root / 'data'
    ex = read_csv(D / 'experiment.csv')
    wr = read_csv(D / 'writes.csv')
    pr = read_csv(D / 'profiles.csv')
    summary = json.loads((D / 'summary.json').read_text(encoding='utf-8'))
    t = col(ex, 't_wall_s')
    keys = ('line_pv', 'line_sp', 'pump_pv', 'pump_sp', 'thickness_pv', 'thickness_sp', 'usl_um', 'lsl_um',
            'sigma2_pct', 'throughput_kg_h', 'specific_kwh_t')
    series = {k: col(ex, k) for k in keys}
    usl, lsl = finite(series['usl_um']), finite(series['lsl_um'])
    limits = summary.get('limits', {}) if isinstance(summary.get('limits'), dict) else {}
    usl = usl[0] if usl else float(limits.get('usl_um', 'nan'))
    lsl = lsl[0] if lsl else float(limits.get('lsl_um', 'nan'))
    # events: every write; the approved AgentWorkShop dispatch is the write on side 'agentworkshop-recipe', all others
    # (plant HMI, operator console) are operator / local-HMI writes
    events = []
    for r in wr:
        tw = fnum(r.get('t_wall_s', ''))
        side = (r.get('side') or '').strip()
        if tw != tw:
            continue
        kind = 'approved dispatch' if side.lower().startswith('agentworkshop-recipe') else 'operator HMI'
        events.append({'t_s': tw, 'side': side, 'phase': r.get('phase', ''), 'node': r.get('node', ''), 'tag': r.get('tag', ''),
                       'from': r.get('from', ''), 'to': r.get('to', ''), 'kind': kind})
    events.sort(key=lambda e: e['t_s'])
    t_app = [e['t_s'] for e in events if e['kind'] == 'approved dispatch']
    t_app = t_app[0] if t_app else float('nan')
    # profiles: (phase, kind) pairs; the mean profile over a phase is 'window_mean' when present
    pairs = sorted({(r.get('phase', ''), r.get('kind', '')) for r in pr})
    kinds = sorted({k for _, k in pairs})
    kind = 'window_mean' if 'window_mean' in kinds else (kinds[0] if kinds else '')
    prof = {}
    for ph, kd in pairs:
        if kd != kind:
            continue
        pts = sorted((int(fnum(r['point'])), fnum(r['thickness_um'])) for r in pr if r.get('phase') == ph and r.get('kind') == kd)
        if pts:
            prof[ph] = pts
    windows = summary.get('windows_s', {}) if isinstance(summary.get('windows_s'), dict) else {}
    phases = [r.get('phase', '') for r in ex]

    def phase_start(ph):
        w = windows.get(ph)
        if isinstance(w, (list, tuple)) and w:
            return float(w[0])
        for tt, phn in zip(t, phases):
            if phn == ph and tt == tt:
                return tt
        return float('nan')

    means = {ph: sum(v for _, v in pts) / len(pts) for ph, pts in prof.items()}
    in_spec = {ph: (lsl <= means[ph] <= usl) for ph in prof}
    names = sorted(prof, key=lambda ph: (phase_start(ph), ph))
    baseline = 'baseline' if 'baseline' in prof else (names[0] if names else None)
    before = next((ph for ph in names if not in_spec[ph] and (t_app != t_app or phase_start(ph) <= t_app)), None)
    if before is None:
        before = next((ph for ph in names if not in_spec[ph]), None)
    after = next((ph for ph in names if in_spec[ph] and ph != baseline and phase_start(ph) > t_app), None)
    if after is None:
        after = next((ph for ph in names if in_spec[ph] and ph != baseline and ph != before), None)
    if baseline is None or before is None or after is None or len(prof) < 3:
        raise RuntimeError('profiles.csv: cannot identify baseline / before / after regulation phases: %s' % sorted(prof))
    curves = {'baseline': [v for _, v in prof[baseline]], 'before': [v for _, v in prof[before]], 'after': [v for _, v in prof[after]]}
    return {
        't': t, 'series': series, 'usl': usl, 'lsl': lsl, 'events': events, 't_approved': t_app,
        'profile_phases': {'baseline': baseline, 'before': before, 'after': after}, 'profile_kind': kind, 'profile_pairs': pairs,
        'pts': [p for p, _ in prof[baseline]], 'curves': curves, 'profile_means': {k: sum(v) / len(v) for k, v in curves.items()},
    }


# --------------------------------------------------------------------------------------------------
# text metrics (Arial) and layout
def text_length_pt(s, size, bold=False):
    """advance width of a string in Arial (pt) measured with the Windows font file"""
    try:
        from PIL import ImageFont
        f = ImageFont.truetype('C:/Windows/Fonts/%s' % ('arialbd.ttf' if bold else 'arial.ttf'), 200)
        return f.getlength(s) * size / 200.0
    except Exception:  # noqa
        return 0.5 * size * len(s)


class Layout:
    def __init__(self, titles):
        self.W = PAGE_W
        self.L_x0 = M_LEFT
        self.L_x1 = M_LEFT + FRAME_L_W
        self.R_x0 = self.L_x1 + COL_GAP
        self.R_x1 = self.R_x0 + FRAME_R_W
        self.right_margin = self.W - self.R_x1
        if self.right_margin < M_RIGHT_MIN:
            raise RuntimeError('right margin %.3f in < %.2f in' % (self.right_margin, M_RIGHT_MIN))
        # vertical gaps: the rotated Y titles are centred on their frames; titles longer than the frame overlap the gap
        left = ['abcd'[i] for i in range(4)]
        frame_h_pt = FRAME_S_H * 72
        over = {k: max(0.0, (text_length_pt(titles[k][1], FS_TITLE) - frame_h_pt) / 2.0) for k in left}
        self.title_len_pt = {k: text_length_pt(titles[k][1], FS_TITLE) for k in titles}
        gaps = [max(ROW_GAP_MIN, (over[left[i]] + over[left[i + 1]] + TITLE_CLEARANCE_PT) / 72.0) for i in range(3)]
        self.row_gaps = gaps
        tops = [M_TOP]
        for g in gaps:
            tops.append(tops[-1] + FRAME_S_H + g)
        self.tops = tops
        self.frames = {}
        for i, k in enumerate(left):
            self.frames[k] = (self.L_x0, tops[i], FRAME_L_W, FRAME_S_H)
        self.frames['e'] = (self.R_x0, tops[0], FRAME_R_W, FRAME_S_H)
        self.frames['f'] = (self.R_x0, tops[1], FRAME_R_W, FRAME_S_H)
        self.frames['g'] = (self.R_x0, tops[2], FRAME_R_W, FRAME_G_H)
        self.x_block = (X_LABEL_TOP_PT + X_LABEL_H_PT + GAP_LABEL_TITLE_PT + X_TITLE_H_PT) / 72.0   # frame bottom -> title bottom
        self.legend_block = (GAP_TITLE_LEGEND_PT + LEGEND_LINES * LEGEND_LINE_PT) / 72.0         # title bottom -> legend bottom
        bottom_left = tops[3] + FRAME_S_H
        bottom_right = tops[2] + FRAME_G_H
        self.H = max(bottom_left + self.x_block, bottom_right + self.x_block + self.legend_block) + M_BOTTOM


# --------------------------------------------------------------------------------------------------
# Origin helpers
class Origin:
    def __init__(self):
        if not op.oext:
            raise RuntimeError('OriginExt (private Origin instance) is not available; refusing to continue')
        self.font_arial = int(op.lt_int('font(arial)'))
        if self.font_arial <= 0:
            raise RuntimeError('Arial font not found by Origin')

    @staticmethod
    def layer_geometry(gl, rect):
        l, t, w, h = rect
        gl.lt_exec('layer.fixed = 1; layer.unit = 2; layer.left = %.6f; layer.top = %.6f; layer.width = %.6f; layer.height = %.6f;'
                   % (l, t, w, h))
        got = (gl.get_float('left'), gl.get_float('top'), gl.get_float('width'), gl.get_float('height'))
        if max(abs(a - b) for a, b in zip(got, (l, t, w, h))) > 0.004:
            raise RuntimeError('layer geometry not applied: %r vs %r' % (got, (l, t, w, h)))

    def axes_box(self, gl, xr, yr, xlabels):
        """closed box, inward ticks, labels only bottom/left (X labels optional), no grids, Arial"""
        fx, tx, ix, xdec = xr
        fy, ty, iy, ydec = yr
        gl.set_xlim(fx, tx, ix)
        gl.set_ylim(fy, ty, iy)
        gl.lt_exec(
            'layer.x.showAxes = 3; layer.y.showAxes = 3; layer.x.showLabels = %d; layer.y.showLabels = 1;'
            ' layer.x.ticks = 1|4; layer.y.ticks = 1|4; layer.x.minorTicks = 1; layer.y.minorTicks = 1;'
            ' layer.x.thickness = %g; layer.y.thickness = %g;'
            ' layer.x.rescale = 1; layer.y.rescale = 1; layer.x.showGrids = 0; layer.y.showGrids = 0;'
            ' layer.x.color = 1; layer.y.color = 1;'
            ' layer.x.label.type = 1; layer.y.label.type = 1; layer.x.labelSubtype = 1; layer.y.labelSubtype = 1;'
            ' layer.x.label.numFormat = 1; layer.y.label.numFormat = 1;'
            ' layer.x.label.decPlaces = %d; layer.y.label.decPlaces = %d;'
            ' layer.x.label.font = %d; layer.y.label.font = %d; layer.x.label.pt = %g; layer.y.label.pt = %g;'
            ' layer.x.label.color = 1; layer.y.label.color = 1;'
            ' layer.x.label.offsetH = 0; layer.x.label.offsetV = %g; layer.y.label.offsetH = %g; layer.y.label.offsetV = 0;'
            # the opposite axes draw the top and right edges of the box: same line and tick properties.  (showAxes and
            # showLabels are NOT set here: "axis and axis2 are the same" for those two properties)
            ' layer.x2.ticks = 1|4; layer.y2.ticks = 1|4; layer.x2.minorTicks = 1; layer.y2.minorTicks = 1;'
            ' layer.x2.thickness = %g; layer.y2.thickness = %g; layer.x2.color = 1; layer.y2.color = 1;'
            ' layer.x2.showGrids = 0; layer.y2.showGrids = 0;'
            % (1 if xlabels else 0, LW_FRAME, LW_FRAME, xdec, ydec, self.font_arial, self.font_arial, FS_TICK, FS_TICK, LABEL_OFFSET, LABEL_OFFSET,
               LW_FRAME, LW_FRAME))
        chk = {p: gl.get_float(p) for p in ('x.showAxes', 'y.showAxes', 'x.ticks', 'x.thickness', 'x.rescale', 'x.label.pt', 'y.label.pt',
                                            'x.label.font', 'x.label.offsetV', 'y.label.offsetH', 'x2.thickness', 'y2.thickness',
                                            'x.minorTicks', 'x.showGrids', 'x.label.decPlaces', 'x2.ticks')}
        if chk['x.showAxes'] != 3.0 or chk['y.showAxes'] != 3.0 or chk['x.ticks'] != 5.0 or abs(chk['x.thickness'] - LW_FRAME) > 1e-6 \
                or abs(chk['x2.thickness'] - LW_FRAME) > 1e-6 or abs(chk['x.label.pt'] - FS_TICK) > 1e-6 \
                or int(chk['x.label.font']) != self.font_arial or chk['x.rescale'] != 1.0:
            raise RuntimeError('axis styling not applied: %r' % (chk,))
        return chk

    def title(self, gl, which, text):
        gl.axis(which).title = text
        lb = gl.label('xb' if which == 'x' else 'yl')
        if lb is None:
            raise RuntimeError('axis title object missing')
        lb.set_int('font', self.font_arial)
        lb.set_float('fsize', FS_TITLE)
        lb.set_int('color', 1)
        lb.set_int('background', 0)
        return lb          # positions are left at Origin's defaults (X title ~18 pt, Y title ~4 pt from the tick labels)

    @staticmethod
    def drop(gl, *names):
        for n in names:
            if gl.label(n) is not None:
                gl.remove_label(n)

    @staticmethod
    def style_plot(pl, rgb, width, style):
        pl.color = rgb
        pl.set_cmd('-w %d' % int(round(width * 500)), '-d %d' % style)
        if max(abs(a - b) for a, b in zip(pl.color, rgb)) > 0:
            raise RuntimeError('plot colour not applied %r' % (pl.color,))

    @staticmethod
    def event_line(gl, name, t, rgb, style):
        gl.lt_exec('draw -n %s -c 1 -d %d -w %g -l -v %.10g;' % (name, style, LW_EVENT, t))
        ln = gl.label(name)
        if ln is None:
            raise RuntimeError('event line %s not created' % name)
        ln.color = rgb
        return {'object': name, 'color': list(ln.color), 'style_index': int(ln.get_float('linetype')), 'width': ln.get_float('linewidth')}

    def panel_letter(self, gl, name, lt_text, cx_units, cy_units):
        gl.lt_exec('label -p 0 0 -n %s %s;' % (name, lt_text))
        lb = gl.label(name)
        if lb is None:
            raise RuntimeError('panel label %s not created' % name)
        lb.set_int('font', self.font_arial)
        lb.set_float('fsize', FS_PANEL)
        lb.set_int('color', 1)
        lb.set_int('background', 0)
        lb.set_int('attach', 2)
        lb.set_float('x', cx_units)
        lb.set_float('y', cy_units)
        return lb


# --------------------------------------------------------------------------------------------------
# Origin build
def build_in_origin(data, lay, outdir, rawdir, titles):
    t = data['t']
    S = data['series']
    page_w_px = int(round(lay.W * PAGE_DPI))
    page_h_px = int(round(lay.H * PAGE_DPI))
    # ---- axis ranges (data driven)
    t_end = finite(t)[-1]
    # "0 to the end of the run, nice round limits": major step ~ 1/4.5 of the run, upper limit rounded up to step/5
    x_step = nice_leq(t_end / 4.5)
    x_sub = nice_leq(x_step / 5.0)
    x_to = math.ceil(t_end / x_sub - 1e-9) * x_sub
    while math.ceil(x_to / x_step - 1e-9) > 5:
        x_step = nice_leq(x_step * 2.5 + 1e-9)
    xr = (0.0, float(x_to), float(x_step), 0)
    yr = {}
    yr['a'] = nice_range(min(finite(S['line_pv'] + S['line_sp'])), max(finite(S['line_pv'] + S['line_sp'])))
    yr['b'] = nice_range(min(finite(S['pump_pv'] + S['pump_sp'])), max(finite(S['pump_pv'] + S['pump_sp'])))
    yr['c'] = nice_range(min(finite(S['thickness_pv'] + [data['lsl']])), max(finite(S['thickness_pv'] + [data['usl']])))
    yr['d'] = nice_range(min(finite(S['sigma2_pct'])), max(finite(S['sigma2_pct'])))
    yr['e'] = nice_range(min(finite(S['throughput_kg_h'])), max(finite(S['throughput_kg_h'])))
    yr['f'] = nice_range(min(finite(S['specific_kwh_t'])), max(finite(S['specific_kwh_t'])))
    allprof = [v for k in data['curves'] for v in data['curves'][k]] + [data['usl'], data['lsl']]
    yr['g'] = nice_range(min(allprof), max(allprof))
    npts = len(data['pts'])
    gr = (0.0, float(npts), float(nice_leq(npts / 4.0)), 0)
    log('X range %s' % (xr,))
    for k in LETTERS:
        log('Y range (%s) %s' % (k, yr[k]))

    # ---- workbooks
    wb = op.new_book('w', lname='Figure 8 data')
    wks = wb[0]
    wks.lname = 'TimeSeries'
    wks.from_list(0, t, lname='Time', axis='X')
    cols = [('line_pv', 'Line speed PV'), ('line_sp', 'Line speed SP'), ('pump_pv', 'Melt-pump speed PV'), ('pump_sp', 'Melt-pump speed SP'),
            ('thickness_pv', 'Mean thickness PV'), ('thickness_sp', 'Mean thickness target'), ('usl_um', 'USL'), ('lsl_um', 'LSL'),
            ('sigma2_pct', 'Cross-web 2-sigma'), ('throughput_kg_h', 'Throughput'), ('specific_kwh_t', 'Specific energy')]
    ci = {'Time': 0}
    for j, (key, nm) in enumerate(cols):
        wks.from_list(1 + j, S[key], lname=nm, axis='Y')
        ci[key] = 1 + j
    wks2 = wb.add_sheet('Profiles')
    wks2.from_list(0, [float(p) for p in data['pts']], lname='Cross-web point', axis='X')
    pi = {}
    for j, key in enumerate(('baseline', 'before', 'after')):
        wks2.from_list(1 + j, data['curves'][key], lname={'baseline': 'Baseline', 'before': 'Before regulation', 'after': 'After regulation'}[key], axis='Y')
        pi[key] = 1 + j
    wks2.from_list(4, [data['usl']] * npts, lname='USL', axis='Y')
    wks2.from_list(5, [data['lsl']] * npts, lname='LSL', axis='Y')
    pi['usl'], pi['lsl'] = 4, 5
    wks3 = wb.add_sheet('Events')
    wks3.from_list(0, [e['t_s'] for e in data['events']], lname='Write time', axis='X')
    wks3.from_list(1, [1.0 if e['kind'] == 'approved dispatch' else 0.0 for e in data['events']], lname='Approved dispatch (1) / operator HMI (0)', axis='Y')
    wks3.from_list(2, [float(i + 1) for i in range(len(data['events']))], lname='Write #', axis='Y')
    wks3.shape = (max(1, len(data['events'])), 3)

    # ---- graph page
    gp = op.new_graph(lname='Figure 8', template='line')
    gp.activate()
    gp.lt_exec('page.kar = 0; page.unit = 4; page.width = %d; page.height = %d; page.updatetoprinter = 0;' % (page_w_px, page_h_px))
    got = (gp.get_float('width'), gp.get_float('height'), gp.get_float('resx'), gp.get_float('resy'))
    if max(abs(got[0] - page_w_px), abs(got[1] - page_h_px), abs(got[2] - PAGE_DPI), abs(got[3] - PAGE_DPI)) > 0.5:
        raise RuntimeError('page size not applied: %r' % (got,))
    for _ in range(6):
        op.lt_exec('layadd type:=normal;')
    if len(gp) != 7:
        raise RuntimeError('expected 7 layers, got %d' % len(gp))
    org = Origin()
    layers = {k: gp[i] for i, k in enumerate(LETTERS)}
    for k in LETTERS:
        org.layer_geometry(layers[k], lay.frames[k])

    # ---- time-series layers
    series_spec = {
        'a': [('line_pv', COL_PV, LW_DATA, STYLE_SOLID), ('line_sp', COL_SP, LW_REF, STYLE_DASH)],
        'b': [('pump_pv', COL_PV, LW_DATA, STYLE_SOLID), ('pump_sp', COL_SP, LW_REF, STYLE_DASH)],
        'c': [('thickness_pv', COL_PV, LW_DATA, STYLE_SOLID), ('thickness_sp', COL_TARGET, LW_REF, STYLE_DASHDOT),
              ('usl_um', COL_LIMIT, LW_REF, STYLE_DOT), ('lsl_um', COL_LIMIT, LW_REF, STYLE_DOT)],
        'd': [('sigma2_pct', COL_PV, LW_DATA, STYLE_SOLID)],
        'e': [('throughput_kg_h', COL_PV, LW_DATA, STYLE_SOLID)],
        'f': [('specific_kwh_t', COL_PV, LW_DATA, STYLE_SOLID)],
    }
    manifest_series, event_info, axis_chk = {}, {}, {}
    for k in 'abcdef':
        gl = layers[k]
        plots = []
        for key, rgb, w, st in series_spec[k]:
            org.style_plot(gl.add_plot(wks, coly=ci[key], colx=ci['Time'], type='line'), rgb, w, st)
            plots.append({'column': key, 'color': list(rgb), 'width_pt': w, 'style': STYLE_NAME[st]})
        manifest_series[k] = plots
        axis_chk[k] = org.axes_box(gl, xr, yr[k], xlabels=(k == 'd'))
        gl.lt_exec(TICK_LT)
        org.drop(gl, 'legend', 'XT', 'YR')
        xt, yt = titles[k]
        org.title(gl, 'y', yt)
        if xt:
            org.title(gl, 'x', xt)
        else:
            org.drop(gl, 'XB')
        evs = []
        for i, e in enumerate(data['events']):
            approved = e['kind'] == 'approved dispatch'
            info = org.event_line(gl, 'Ev%s%d' % (k.upper(), i + 1), e['t_s'], COL_EV_APP if approved else COL_EV_OP,
                                  STYLE_DASH if approved else STYLE_SHORTDASH)
            evs.append(dict(info, t_s=e['t_s'], kind=e['kind']))
        event_info[k] = evs
    # ---- profile layer (g)
    g = layers['g']
    gplots = []
    for key, rgb, w, st in (('baseline', COL_BASE, LW_DATA, STYLE_DASH), ('before', COL_BEFORE, LW_DATA, STYLE_SOLID),
                            ('after', COL_AFTER, LW_DATA, STYLE_SOLID), ('usl', COL_LIMIT, LW_REF, STYLE_DOT), ('lsl', COL_LIMIT, LW_REF, STYLE_DOT)):
        org.style_plot(g.add_plot(wks2, coly=pi[key], colx=0, type='line'), rgb, w, st)
        gplots.append({'column': key, 'color': list(rgb), 'width_pt': w, 'style': STYLE_NAME[st]})
    manifest_series['g'] = gplots
    axis_chk['g'] = org.axes_box(g, gr, yr['g'], xlabels=True)
    g.lt_exec(TICK_LT)
    org.drop(g, 'legend', 'XT', 'YR')
    org.title(g, 'x', 'Cross-web measurement point')
    org.title(g, 'y', 'Thickness (%sm)' % MICRO)
    # ---- panel letters (centre in scale units, outside the top-left corner); created before the legend text so that the
    #      legend is the last text that is set
    letter_info = {}
    for k in LETTERS:
        gl = layers[k]
        fl, ft, fw, fh = lay.frames[k]
        xr_, yr_ = (gr, yr[k]) if k == 'g' else (xr, yr[k])
        ux, uy = (xr_[1] - xr_[0]) / fw, (yr_[1] - yr_[0]) / fh
        txt = '(%s)' % k
        hbox = text_length_pt(txt, FS_PANEL, bold=True) / 72.0
        cx_in = fl - PANEL_DX_IN + hbox / 2.0
        cy_in = ft - PANEL_DY_IN - (FS_PANEL * 1.008 / 72.0) / 2.0 - 0.0126
        lb = org.panel_letter(gl, 'Pan%s' % k.upper(), '\\b(%s)' % txt, xr_[0] + (cx_in - fl) * ux, yr_[0] + (ft + fh - cy_in) * uy)
        letter_info[k] = {'text': txt, 'object': lb.name}
    # ---- legend of (g): create, switch auto-update off, then set the text (three curve entries only)
    g.lt_exec('legend;')
    lg = g.label('legend')
    if lg is None:
        raise RuntimeError('legend not created')
    gp.lt_exec('page.legendupdatemode = 2;')
    legend_text = '\\l(%d) Baseline     \\l(%d) Before regulation\r\n\\l(%d) After regulation' % (pi['baseline'], pi['before'], pi['after'])
    lg.text = legend_text
    lg.set_int('font', org.font_arial)
    lg.set_float('fsize', FS_LEGEND)
    lg.set_int('color', 1)
    lg.set_int('background', 0)
    lg.set_float('linewidth', 0.5)
    if lg.text.replace('\r\n', '\n').replace('\r', '\n') != legend_text.replace('\r\n', '\n'):
        raise RuntimeError('legend text not kept: %r' % lg.text)
    gl_, gt_, gw_, gh_ = lay.frames['g']
    uy = (yr['g'][1] - yr['g'][0]) / gh_
    lg.set_float('x1', gr[0])
    lg.set_float('y1', yr['g'][0] - (lay.x_block + GAP_TITLE_LEGEND_PT / 72.0 + 0.012) * uy)
    # ---- read back geometry / titles for the manifest
    frames_out = {}
    for k in LETTERS:
        gl = layers[k]
        frames_out[k] = {'left': gl.get_float('left'), 'top': gl.get_float('top'), 'width': gl.get_float('width'), 'height': gl.get_float('height'),
                         'x_range': list(gl.xlim), 'y_range': list(gl.ylim), 'factor': gl.get_float('factor')}
    # ---- exports (whole page)
    outdir.mkdir(parents=True, exist_ok=True)
    stem = 'Figure_8'
    gp.activate()
    if lg.text.replace('\r\n', '\n').replace('\r', '\n') != legend_text.replace('\r\n', '\n'):
        raise RuntimeError('legend text was regenerated before the export: %r' % lg.text)
    common = 'filename:="%s" overwrite:=replace path:="%s" tr.Margin:=2 ' % (stem, str(outdir))
    res = {}
    gp.lt_exec('expgraph -sw type:=pdf ' + common + 'tr2.PDF.Fonts.Embed:=1 tr.Advanced.Resolution:=0 tr.Advanced.DPI:=600;')
    res['pdf'] = (outdir / (stem + '.pdf')).exists()
    gp.lt_exec('expgraph -sw type:=eps ' + common + 'tr2.EPS.Fonts.FontType:=42 tr2.EPS.Fonts.Embed:=1 tr.Advanced.Resolution:=0 tr.Advanced.DPI:=600;')
    res['eps'] = (outdir / (stem + '.eps')).exists()
    gp.lt_exec('expgraph -sw type:=tif ' + common + 'tr2.TIF.dotsperinch:=600 tr2.TIF.ColorSpace:=RGB tr2.TIF.Compression:=LZW;')
    res['tif'] = (outdir / (stem + '.tif')).exists()
    if rawdir:
        rawdir.mkdir(parents=True, exist_ok=True)
        for ext in ('.pdf', '.eps', '.tif'):
            src = outdir / (stem + ext)
            if src.exists():
                shutil.copy2(src, rawdir / (stem + '.origin-export' + ext))
    os.replace(outdir / (stem + '.tif'), outdir / (stem + '.origin-tiff.tmp'))
    saved = op.save(str(outdir / (stem + '.opju')))
    res['opju'] = bool(saved) and (outdir / (stem + '.opju')).exists()
    if not all(res.values()):
        raise RuntimeError('export failed: %r' % (res,))
    info = {'page_px': [page_w_px, page_h_px], 'page_dpi': PAGE_DPI, 'x_range': list(xr), 'y_ranges': {k: list(v) for k, v in yr.items()},
            'g_x_range': list(gr), 'frames': frames_out, 'series': manifest_series, 'events': event_info, 'letters': letter_info,
            'legend': {'entries': ['Baseline', 'Before regulation', 'After regulation'], 'origin_text': legend_text, 'font_size': FS_LEGEND},
            'titles': titles, 'g_titles': ['Cross-web measurement point', 'Thickness (%sm)' % MICRO],
            'font_arial_index': org.font_arial, 'graph_name': gp.name, 'book_name': wb.name, 'exports': res,
            'profile_phases': data['profile_phases'], 'origin_version': op.org_ver(),
            'axis_check': {k: {p: (round(v, 3) if v == v else None) for p, v in c.items()} for k, c in axis_chk.items()},
            'tick_props': {p: g.get_float(p) for p in ('x.ticklength', 'x.mticklength', 'x.tickthickness', 'x.mtickthickness', 'y.ticklength', 'y.mticklength',
                                                        'x2.thickness', 'y2.thickness', 'x2.tickthickness', 'x2.ticklength')}}
    return info


# --------------------------------------------------------------------------------------------------
# post-export clean-up of the Origin "hovering line" defect and verification (PyMuPDF)
BAR_PDF = re.compile(rb"ET\nQ\n((?:\d+ w\n)|(?:\d+ J\n)|(?:[-0-9.]+ [-0-9.]+ [-0-9.]+ [sS][cC]\n))*"
                     rb"([-0-9.]+) ([-0-9.]+) m\n([-0-9.]+) ([-0-9.]+) l\nS\n")


def pdf_bars(page):
    """stray segments: the single straight stroke that follows each text run (seqno = span seqno + 1)"""
    spans = page.get_texttrace()
    paths = {p["seqno"]: p for p in page.get_drawings()}
    bars = []
    for sp in spans:
        p = paths.get(sp["seqno"] + 1)
        if p is None or len(p["items"]) != 1 or p["items"][0][0] != "l":
            continue
        b = sp["bbox"]
        r = p["rect"]
        w = p.get("width") or 0.0
        horiz = abs(r.y1 - r.y0) < 1.5 and r.x0 < b[2] + 1 and r.x1 > b[0] - 1 and b[1] - 4 < r.y0 < b[1] + 2
        vert = abs(r.x1 - r.x0) < 1.5 and r.y0 < b[3] + 1 and r.y1 > b[1] - 1 and b[0] - 4 < r.x0 < b[0] + 2
        if horiz or vert:
            bars.append({'text': ''.join(chr(c[0]) for c in sp["chars"]), 'font': sp['font'], 'horizontal': bool(horiz)})
    return bars


def clean_pdf(path):
    """remove the stray segments (only strokes emitted directly after a text run); returns (removed, left)"""
    import pymupdf
    doc = pymupdf.open(str(path))
    n = 0
    for page in doc:
        for xref in page.get_contents():
            data = doc.xref_stream(xref)
            new, k = BAR_PDF.subn(b"ET\nQ\n", data)
            if k:
                doc.update_stream(xref, new, compress=True)
                n += k
    tmp = Path(str(path) + '.tmp')
    doc.save(str(tmp), garbage=3, deflate=True)
    doc.close()
    os.replace(tmp, path)
    doc = pymupdf.open(str(path))
    left = sum(len(pdf_bars(p)) for p in doc)
    doc.close()
    return n, left


def clean_eps(path):
    """EPS: the same segment is the 'm / l / [N sw] [/ r g b rgb] / st' block directly after an 'xs' text run"""
    raw = Path(path).read_bytes()
    eol = b'\r\n' if b'\r\n' in raw else b'\n'
    lines = raw.split(eol)
    num = rb'[-0-9.]+'
    out, i, n = [], 0, 0
    while i < len(lines):
        ln = lines[i]
        out.append(ln)
        if ln.rstrip().endswith(b']xs'):
            j = i + 1
            while j < len(lines) and lines[j].strip() in (b'1 -1 sc', b'gr'):   # un-flip / end of the rotation block
                j += 1
            grp = lines[j:j + 5]
            if (len(grp) >= 3 and re.match(rb'^' + num + rb' ' + num + rb' m$', grp[0].strip())
                    and re.match(rb'^' + num + rb' ' + num + rb' l$', grp[1].strip())):
                k = 2
                if len(grp) > k and re.match(rb'^' + num + rb' sw$', grp[k].strip()):
                    k += 1
                if len(grp) > k and re.match(rb'^' + num + rb' ' + num + rb' ' + num + rb' rgb$', grp[k].strip()):
                    k += 1
                if len(grp) > k and grp[k].strip() == b'st':
                    a, b = grp[0].split(), grp[1].split()
                    if a[1] == b[1] or a[0] == b[0]:      # horizontal or vertical, like the text-box top edge
                        n += 1
                        out.extend(lines[i + 1:j])         # keep the '1 -1 sc' flips
                        i = j + k + 1
                        continue
        i += 1
    Path(path).write_bytes(eol.join(out))
    return n


def rasterise_pdf(pdf_path, tiff_path, dpi=600):
    from PIL import Image
    import pymupdf
    doc = pymupdf.open(str(pdf_path))
    pix = doc[0].get_pixmap(dpi=dpi, alpha=False)
    im = Image.frombytes('RGB', (pix.width, pix.height), pix.samples)
    im.save(str(tiff_path), compression='tiff_lzw', dpi=(dpi, dpi))
    w, h = im.size
    doc.close()
    return [w, h]


def verify_pdf(path, frames_in, page_h_range=(4.9, 5.6)):   # 5.6 in: room for 1.08-in frames whose Y titles clear the panel letters
    import pymupdf
    doc = pymupdf.open(str(path))
    page = doc[0]
    r = page.rect
    fonts = []
    for f in page.get_fonts(full=True):
        xref, ext, typ, base, name, enc = f[:6]
        obj = doc.xref_object(xref).replace('\n', ' ')
        emb = False
        m = re.search(r'/FontDescriptor (\d+) 0 R', obj)
        if m:
            emb = bool(re.search(r'/FontFile[23]?\s', doc.xref_object(int(m.group(1)))))
        fonts.append({'type': typ, 'basefont': base, 'encoding': enc, 'embedded': emb, 'ext': ext})
    drawings = page.get_drawings()
    frames = {}
    for k, fr in frames_in.items():
        fl, ft, fw, fh = fr[:4]
        want = pymupdf.Rect(fl * 72, ft * 72, (fl + fw) * 72, (ft + fh) * 72)
        edges = {'top': None, 'bottom': None, 'left': None, 'right': None}
        for p in drawings:
            if len(p['items']) != 1 or p['items'][0][0] != 'l':
                continue
            q = p['rect']
            if abs(q.y0 - q.y1) < 0.6 and abs(q.x0 - want.x0) < 1.2 and abs(q.x1 - want.x1) < 1.2:
                if abs(q.y0 - want.y0) < 1.2 and edges['top'] is None:
                    edges['top'] = [round(q.x0, 2), round(q.y0, 2), round(q.x1, 2)]
                if abs(q.y0 - want.y1) < 1.2 and edges['bottom'] is None:
                    edges['bottom'] = [round(q.x0, 2), round(q.y0, 2), round(q.x1, 2)]
            if abs(q.x0 - q.x1) < 0.6 and abs(q.y0 - want.y0) < 1.2 and abs(q.y1 - want.y1) < 1.2:
                if abs(q.x0 - want.x0) < 1.2 and edges['left'] is None:
                    edges['left'] = [round(q.x0, 2), round(q.y0, 2), round(q.y1, 2)]
                if abs(q.x0 - want.x1) < 1.2 and edges['right'] is None:
                    edges['right'] = [round(q.x0, 2), round(q.y0, 2), round(q.y1, 2)]
        frames[k] = {'origin_in': [fl, ft, fw, fh], 'pdf_frame_pt': [round(want.x0, 2), round(want.y0, 2), round(want.x1, 2), round(want.y1, 2)],
                     'pdf_edges_found': edges}
    items, inside = [], 0
    tol = 1.0
    for sp in page.get_texttrace():
        b = sp['bbox']
        txt = ''.join(chr(c[0]) for c in sp['chars'])
        if not txt.strip():
            continue
        rec = {'bbox_in': [round(b[0] / 72, 4), round(b[1] / 72, 4), round(b[2] / 72, 4), round(b[3] / 72, 4)], 'font': sp['font'],
               'size_pt': round(sp['size'], 2), 'text': txt}
        hit = []
        for k, fr in frames_in.items():
            fl, ft, fw, fh = fr[:4]
            x0, y0, x1, y1 = fl * 72, ft * 72, (fl + fw) * 72, (ft + fh) * 72
            if b[2] > x0 + tol and b[0] < x1 - tol and b[3] > y0 + tol and b[1] < y1 - tol:
                hit.append(k)
        rec['inside_frame'] = hit
        inside += 1 if hit else 0
        items.append(rec)
    # tick lengths at the bottom edge of frame (a), measured from the drawn frame edge, black strokes only
    fl, ft, fw, fh = frames_in['a'][:4]
    xm, yb = fl * 72, (ft + fh) * 72
    edge = frames['a']['pdf_edges_found']['bottom']
    y_edge = edge[1] if edge else yb
    majors, minors, widths = [], [], set()
    for p in drawings:
        if p.get('width'):
            widths.add(round(p['width'], 2))
        q = p['rect']
        if len(p['items']) == 1 and p['items'][0][0] == 'l' and abs(q.x1 - q.x0) < 0.8 and xm + 1 < q.x0 < xm + fw * 72 - 1 \
                and abs(q.y1 - y_edge) < 1.0 and 0 < y_edge - q.y0 < 12 \
                and tuple(round(float(v), 2) for v in (p.get('color') or ())) == (0.0, 0.0, 0.0):
            (majors if (y_edge - q.y0) > 2.8 else minors).append(round(y_edge - q.y0, 2))
    out = {'page_pt': [round(r.width, 3), round(r.height, 3)], 'page_in': [round(r.width / 72, 4), round(r.height / 72, 4)],
           'page_width_target_pt': 6.84 * 72, 'page_width_ok': abs(r.width - 6.84 * 72) <= 0.5,
           'page_height_ok': page_h_range[0] <= r.height / 72 <= page_h_range[1], 'fonts': fonts,
           'font_types': sorted({f['type'] for f in fonts}), 'all_fonts_embedded': all(f['embedded'] for f in fonts),
           'no_type3': all(f['type'] != 'Type3' for f in fonts), 'font_names': sorted({f['basefont'] for f in fonts}),
           'text_items_checked': len(items), 'text_items_inside_frames': inside, 'frames': frames, 'text_items': items,
           'tick_lengths_pt': {'major': sorted(set(majors)), 'minor': sorted(set(minors))}, 'stroke_widths_pt': sorted(widths)}
    doc.close()
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('root', nargs='?', default=None)
    ap.add_argument('--outdir', default=None)
    ap.add_argument('--raw-dir', default=None)
    ap.add_argument('--preview-dpi', type=int, default=200)
    args = ap.parse_args()
    root = Path(args.root).resolve() if args.root else Path(__file__).resolve().parent.parent
    outdir = Path(args.outdir).resolve() if args.outdir else root / 'figures'
    rawdir = Path(args.raw_dir).resolve() if args.raw_dir else None
    t0 = time.time()
    data = load_data(root)
    log('events: %s' % [(round(e['t_s'], 3), e['kind']) for e in data['events']])
    log('profile phases: %s (kind %s); pairs %s' % (data['profile_phases'], data['profile_kind'], data['profile_pairs']))
    titles = {
        'a': ('', 'Line speed (m/min)'), 'b': ('', 'Melt-pump speed (rpm)'), 'c': ('', 'Mean thickness (%sm)' % MICRO),
        'd': ('Time (s)', SIGMA_TITLE), 'e': ('', 'Throughput (kg/h)'), 'f': ('', 'Specific energy (kWh/t)'),
    }
    lay = Layout(titles)
    log('page %.3f x %.3f in (%.0f x %.1f pt); row gaps %s; Y title lengths %s' % (
        lay.W, lay.H, lay.W * 72, lay.H * 72, [round(g, 3) for g in lay.row_gaps], {k: round(v, 1) for k, v in lay.title_len_pt.items()}))
    log('frames %s' % {k: [round(v, 3) for v in f] for k, f in lay.frames.items()})
    stem = outdir / 'Figure_8'
    info, error = None, None
    pids_before = origin_pids()
    try:
        info = build_in_origin(data, lay, outdir, rawdir, titles)
    except Exception as e:  # noqa
        error = e
        log('BUILD ERROR: %s' % ascii('%s: %s' % (type(e).__name__, e)))
    finally:
        op.exit()          # always close the private instance
    leftover = wait_origin_exit(pids_before)
    if leftover:
        log('WARNING: Origin process(es) %s started by this script are still running after op.exit(); nothing was killed' % leftover)
    if error is not None:
        raise error
    log('tick props read back: %s' % {k: round(v, 3) for k, v in info['tick_props'].items()})
    # ---------- post-export: remove the stray segments of the known Origin defect, rasterise, verify
    import pymupdf
    pdf = Path(str(stem) + '.pdf')
    doc = pymupdf.open(str(pdf))
    bars_before = len(pdf_bars(doc[0]))
    doc.close()
    removed_pdf, left_pdf = clean_pdf(pdf)
    removed_eps = clean_eps(str(stem) + '.eps') if Path(str(stem) + '.eps').exists() else -1
    tif_tmp = outdir / 'Figure_8.origin-tiff.tmp'
    tiff_px = rasterise_pdf(pdf, Path(str(stem) + '.tiff'), dpi=600)
    if tif_tmp.exists():
        if rawdir:      # keep Origin's own raster export only when a raw dir was given
            shutil.move(str(tif_tmp), str(rawdir / 'Figure_8.origin-export.tif'))
        else:
            tif_tmp.unlink()
    ver = verify_pdf(pdf, lay.frames)
    doc = pymupdf.open(str(pdf))
    pix = doc[0].get_pixmap(dpi=args.preview_dpi, alpha=False)
    png = outdir / 'Figure_8.origin-preview.png'
    pix.save(str(png))
    doc.close()
    cleanup = {'defect': 'OriginLab FAQ-1203 "Lines that appear hovering over text of graphs" (Origin 2024 SR1, 10.1.0.178): a stray '
                         'segment along the top edge of every text object in every export; removed after the export, nothing else changed',
               'segments_detected_in_origin_pdf': bars_before, 'segments_removed_pdf': removed_pdf, 'segments_left_pdf': left_pdf,
               'segments_removed_eps': removed_eps,
               'tiff': '600 dpi rasterisation of the cleaned Origin PDF (Origin raster export uses slightly different text positions)'}
    manifest = {
        'figure': 'Figure 8', 'generator': 'tools/make_fig8_origin.py', 'origin_version': info['origin_version'],
        'page_size_in': [round(lay.W, 4), round(lay.H, 4)], 'page_size_pt': [round(lay.W * 72, 2), round(lay.H * 72, 2)],
        'page_note': 'Origin rounds the PDF MediaBox up to whole points: the Origin page is 6.83 in (4098 dots at 600 dpi = 491.8 pt) and is '
                     'exported as 492 pt, the closest whole point to 6.84 in = 492.48 pt (6.84 in itself would be exported as 493 pt)',
        'page_dpi_origin': PAGE_DPI,
        'coordinate_note': 'all rectangles in inches, origin at the top-left corner of the page, y downwards',
        'frames_in': {k: {'letter': k, 'rect_in': [round(v, 4) for v in lay.frames[k]],
                          'frame_rect_in': [round(lay.frames[k][0], 4), round(lay.frames[k][1], 4),
                                            round(lay.frames[k][0] + lay.frames[k][2], 4), round(lay.frames[k][1] + lay.frames[k][3], 4)],
                          'x_range': info['frames'][k]['x_range'], 'y_range': info['frames'][k]['y_range'],
                          'layer_factor': info['frames'][k]['factor']} for k in LETTERS},
        'x_range_time_series': info['x_range'], 'y_ranges': info['y_ranges'], 'x_range_profile': info['g_x_range'],
        'titles': info['titles'], 'profile_titles': info['g_titles'],
        'sigma_note': 'sigma (U+03C3) is written "sigma" in the 2-sigma title because this Origin build exports it as a Type 3 font',
        'panel_letters': info['letters'],
        'fonts': {'family': 'Arial', 'tick_labels_pt': FS_TICK, 'axis_titles_pt': FS_TITLE, 'panel_letters_pt': FS_PANEL, 'legend_pt': FS_LEGEND,
                  'panel_letters_bold': True, 'origin_font_index': info['font_arial_index']},
        'series': info['series'], 'line_styles_origin_index': STYLE_NAME,
        'event_lines': info['events'],
        'event_line_styles': {'operator HMI': {'color': list(COL_EV_OP), 'dash': 'short dash', 'width_pt': LW_EVENT},
                              'approved dispatch': {'color': list(COL_EV_APP), 'dash': 'long dash', 'width_pt': LW_EVENT}},
        'legend': dict(info['legend'], position='below the X title of (g), left aligned with the frame of (g)'),
        'profile_means_um': data['profile_means'], 'profile_phases': data['profile_phases'], 'profile_kind': data['profile_kind'],
        'usl_lsl_um': [data['usl'], data['lsl']], 'write_times_s': [e['t_s'] for e in data['events']],
        'origin_project': {'graph_page': info['graph_name'], 'workbook': info['book_name'], 'layers': list(LETTERS)},
        'export_settings': {'expgraph': 'tr.Margin:=2 (whole page); PDF: tr2.PDF.Fonts.Embed:=1; tr.Advanced.Resolution:=0 tr.Advanced.DPI:=600',
                            'tiff': 'PyMuPDF render of the cleaned PDF at 600 dpi, LZW', 'eps': 'tr2.EPS.Fonts.FontType:=42 Embed:=1 (fonts referenced by name)'},
        'axis_properties_read_back': info['axis_check'], 'post_export_cleanup': cleanup, 'tiff_pixels': tiff_px,
        'verification': {k: v for k, v in ver.items() if k != 'text_items'}, 'text_items': ver['text_items'],
    }
    (outdir / 'Figure_8.manifest.json').write_text(json.dumps(manifest, indent=1, ensure_ascii=True), encoding='utf-8')
    log('cleanup: %s' % cleanup)
    log('page %.3f x %.3f pt (target %.2f) width_ok=%s height_ok=%s' % (ver['page_pt'][0], ver['page_pt'][1], ver['page_width_target_pt'], ver['page_width_ok'], ver['page_height_ok']))
    log('fonts: %s' % [(f['type'], f['basefont'], 'embedded' if f['embedded'] else 'NOT-EMBEDDED') for f in ver['fonts']])
    log('all embedded=%s no Type3=%s | text items checked=%d inside frames=%d | ticks %s | stroke widths %s' % (
        ver['all_fonts_embedded'], ver['no_type3'], ver['text_items_checked'], ver['text_items_inside_frames'], ver['tick_lengths_pt'], ver['stroke_widths_pt']))
    for k, f in ver['frames'].items():
        log('  frame (%s) origin %s pdf %s edges %s' % (k, [round(v, 3) for v in f['origin_in']], f['pdf_frame_pt'], f['pdf_edges_found']))
    log('done in %.1f s -> %s' % (time.time() - t0, outdir))


if __name__ == '__main__':
    main()
