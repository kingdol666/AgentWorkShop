"""ARCHIVED: the 2026-11-29 LibreOffice Draw version of Figure 7.

The current Figure 7 is the draw.io composition built by
``tools/make_fig7_drawio.py`` from the four archived twin frames. This script
and the ODG master are kept only for provenance; they are not part of the
submission build.
"""
from __future__ import annotations

import csv
import importlib.util
import json
import math
from pathlib import Path
from statistics import mean

FIGURES = Path(__file__).resolve().parent
PACKAGE = FIGURES.parent
RECONSTRUCTION = PACKAGE.parent / 'journal-of-manufacturing-systems-bopet-figures-reconstruction-20261129'
REFERENCE = RECONSTRUCTION / 'Figure_7_circle_options/A_refined/Figure_7.manifest.json'
helper_spec = importlib.util.spec_from_file_location(
    'fig7_circle', RECONSTRUCTION / 'tools/make_fig7_circle_options.py'
)
circle = importlib.util.module_from_spec(helper_spec)
helper_spec.loader.exec_module(circle)

WIDTH, HEIGHT = 492.48, 264.0
MARGIN, SIDE, GAUGE = 8.0, 132.0, 58.0
RIGHT = WIDTH - MARGIN - SIDE
EXTRUDER_Y, GAUGE_Y = 43.0, 158.0
INK, MUTED, RULE = '#15232D', '#44535F', '#B9C5CB'
FLOW, FEEDBACK, TINT = '#176174', '#526873', '#F1F7F8'
PUMP_MARK = '#D9F7F6'
CAPTURE_KEYS = circle.base.CAPTURE_KEYS
build_native = circle.build_one


def csv_rows(name):
    with (PACKAGE / 'data' / name).open(encoding='utf-8', newline='') as stream:
        return list(csv.DictReader(stream))


def read_evidence():
    summary = json.loads((PACKAGE / 'data/summary.json').read_text(encoding='utf-8'))
    capture = {row['name']: row for row in csv_rows('captures.csv') if row['name'] in CAPTURE_KEYS}
    time = {key: float(row['t_wall_s']) for key, row in capture.items()}
    disturbance, pump, *band = csv_rows('writes.csv')
    samples = csv_rows('experiment.csv')
    recovery = summary['transients']['back_in_spec']
    pump_time = float(pump['t_wall_s'])
    band_time = [float(row['t_wall_s']) for row in band]
    pump_from, pump_to = (int(pump[key]) for key in ('from', 'to'))
    lsl = summary['limits']['lsl_um']

    assert len(band) == 3 and set(time) == set(CAPTURE_KEYS)
    assert float(disturbance['t_wall_s']) < time['D-s2-en'] < time['D-s5-en'] < pump_time
    assert pump_time < time['P-s2-en'] < recovery['t_s'] < time['P-s5-en'] < band_time[0]
    assert pump['ack'] == 'readback-verified' and int(pump['readback']) == pump_to
    assert [int(capture[key]['pump_sp_rpm']) for key in ('D-s2-en', 'P-s2-en')] == [pump_from, pump_to]
    assert all(row['ack'] == 'transport-ack' and not row['readback'] for row in band)
    assert summary['stats']['disturbed']['thickness_um']['mean'] < lsl
    assert band_time == summary['marks_s']['band_steps']
    first_recovered = next(
        float(row['t_wall_s']) for row in samples
        if float(row['t_wall_s']) >= pump_time and int(row['active_alarms']) == 0
        and abs(float(row['thickness_pv']) - summary['limits']['target_um']) <= .02
    )
    assert first_recovered == recovery['t_s']
    assert math.isclose(first_recovered - pump_time, recovery['after_dispatch_s'])
    for window in ('disturbed', 'recovered'):
        start, end = summary['windows_s'][window]
        values = [float(row['thickness_pv']) for row in samples if start <= float(row['t_wall_s']) <= end]
        assert math.isclose(mean(values), summary['stats'][window]['thickness_um']['mean'])
    steps = {
        1: (int(disturbance['from']), int(disturbance['to']), float(disturbance['t_wall_s'])),
        2: (summary['stats']['disturbed']['thickness_um']['mean'], lsl),
        3: (pump_from, pump_to),
        4: pump['card_id'],
        5: (int(pump['readback']), pump_time),
        6: recovery['after_dispatch_s'],
        7: (float(band[0]['from']), *(float(row['to']) for row in band), band_time[0], band_time[-1]),
    }
    return summary['run'], summary, capture, time, steps


def stage_text(d, x, y, title, subtitle, *, width=75):
    d.label(x, y, width, title, 9.15, bold=True, color=INK)
    d.label(x, y + 12.0, width, subtitle, 8.5, color=MUTED)


def capture_panels(d, evidence):
    _, summary, captures, times, steps = evidence
    d.layer('01 | Panel headings')
    headings = (
        (MARGIN, SIDE, '(a)  Before pump write'),
        (151, 190, '(b)  Governed pump correction'),
        (RIGHT, SIDE, '(c)  After pump write'),
    )
    for x, width, title in headings:
        d.label(x, 5.7, width, title, 10.2, bold=True, color=INK)
        d.line(x, 21.5, x + width, 21.5, color=RULE, w=.55, name=f'{title} rule')

    d.layer('02 | Four original twin equipment captures')
    for x, phase, suffix in ((MARGIN, 'D', 'before'), (RIGHT, 'P', 'after')):
        d.image(f's2-{suffix}.png', f'{phase}-s2-en', x, EXTRUDER_Y, SIDE, SIDE * 1205 / 1827)
        d.image(f's5-{suffix}.png', f'{phase}-s5-en', x, GAUGE_Y, GAUGE, GAUGE * 877 / 891)

    d.layer('03 | Pump locator overlays')
    for x, phase in ((MARGIN, 'Before'), (RIGHT, 'After')):
        left, right = (x + SIDE * coordinate / 1827 for coordinate in (1283, 1495))
        top, bottom = (EXTRUDER_Y + SIDE * coordinate / 1827 for coordinate in (379, 633))
        corners = ((left, top, 1, 1), (right, top, -1, 1), (left, bottom, 1, -1), (right, bottom, -1, -1))
        for index, (xx, yy, dx, dy) in enumerate(corners, 1):
            d.stroke(f'{phase} melt pump locator corner {index}',
                     [(xx, yy + dy * 3), (xx, yy), (xx + dx * 3, yy)], PUMP_MARK, .8)

    d.layer('04 | Frame times and window-mean annotations')
    for x, phase, window in ((MARGIN, 'D', 'disturbed'), (RIGHT, 'P', 'recovered')):
        extruder, gauge = f'{phase}-s2-en', f'{phase}-s5-en'
        rpm = int(captures[extruder]['pump_sp_rpm'])
        mean = summary['stats'][window]['thickness_um']['mean']
        d.label(x, 28.0, 78, 'Pump setpoint', 9.1, color=MUTED)
        d.label(x + 77, 24.1, 55, f'{rpm:d} rpm', 13.0, bold=True, color=INK, align='RIGHT')
        d.label(x, 133.0, SIDE, f'S2 extruder frame  ·  {times[extruder]:.1f} s', 8.6, color=MUTED)
        d.line(x, 149.0, x + SIDE, 149.0, color=RULE, w=.5, name=f'{phase} frame separator')
        tx = x + GAUGE + 6.0
        d.label(tx, 157.5, 68, 'S5 gauge frame', 8.6, color=MUTED)
        d.label(tx, 169.0, 68, f'{times[gauge]:.1f} s', 8.6, color=MUTED)
        d.label(tx, 183.0, 68, f'{mean:.2f} µm', 12.0, bold=True, color=INK)
        d.label(tx, 199.0, 68, 'Window mean', 8.6, color=MUTED)
        if phase == 'D':
            d.label(tx, 211.0, 68, f'LSL {steps[2][1]:.2f} µm', 8.5, color=MUTED)


def correction_orbit(d, steps):
    points = d.orbit(119.0, 63.0, (180, 252, 324, 396, 468), 11.0, color=FLOW, width=1.12)
    d.layer('06 | Links to the observation panels')
    x, y = points[0]
    d.elbow('Disturbed-window evidence to scripted proposal',
            [(144, 183), (155, 183), (155, y), (x - 11, y)], color=FLOW)
    x, y = points[-1]
    d.elbow('Recovery observation to later gauge frame',
            [(x + 8, y + 8), (331, y + 8), (331, 183), (RIGHT - 4, 183)], color=FLOW)

    d.layer('07 | Numbered steps and dispatch timestamp')
    d.center_label(WIDTH / 2, 28.0, f'Dispatch result logged at {steps[5][1]:.1f} s',
                   190, 8.8, False, MUTED)
    for index, (x, y) in enumerate(points, 1):
        d.chip(f'Step {index} outline', x, y, 17.5, fill=TINT, line=FLOW)
        d.center_label(x, y - 5.5, str(index), 16, 9.4, True, FLOW)
    stage_text(d, 197.5, 106.7, 'Propose', f'{steps[3][0]} → {steps[3][1]} rpm')
    stage_text(d, 204.0, 74.0, 'Proxy approval', 'Scripted')
    stage_text(d, 254.0, 93.0, 'Write', 'Modbus TCP', width=58)
    stage_text(d, 255.0, 130.0, 'Readback', f'{steps[5][0]:.0f} rpm')
    stage_text(d, 182.0, 190.0, 'Recovery observed', f'+{steps[6]:.1f} s from result', width=125)
    d.label(197.5, 130.7, 54, 'Scripted', 8.5, color=MUTED)


def context_and_key(d, steps, _variant):
    d.layer('08 | Path key and other run events')
    d.stroke('Recorded path sample', [(152, 221.1), (165, 221.1)], FLOW, 1.12)
    d.label(170, 215.6, 66, 'Recorded path', 8.5, color=INK)
    d.curve('Dashed return sample', [(240, 221.1), (244, 221.1), (249, 221.1), (253, 221.1)],
            dashed=True, color=FEEDBACK, width=.9)
    d.label(258, 215.6, 83, 'Design-only return', 8.5, color=INK)
    d.line(MARGIN, 231.0, WIDTH - MARGIN, 231.0, color=RULE, w=.55, name='Other run events rule')
    sp0, sp1, hmi_time = steps[1]
    band = ' → '.join(f'{value:.1f}' for value in steps[7][:4])
    d.label(MARGIN, 236.0, 91, 'HMI disturbance', 8.7, bold=True, color=INK)
    d.label(103, 236.0, 235, f'{sp0} → {sp1} m/min at {hmi_time:.1f} s', 8.7, color=MUTED)
    d.label(MARGIN, 249.0, 91, 'Later ADC band', 8.7, bold=True, color=INK)
    d.label(103, 249.0, 263, f'{band} µm at {steps[7][4]:.1f}–{steps[7][5]:.1f} s', 8.7, color=MUTED)
    d.label(347, 249.0, WIDTH - MARGIN - 347, 'Transport acknowledgment only', 8.7, color=MUTED,
            align='RIGHT')


def build_one(desktop, provider, output, variant, evidence):
    build_native(desktop, provider, output, variant, evidence)
    path = output / 'Figure_7.manifest.json'
    meta = json.loads(path.read_text(encoding='utf-8'))
    reference = json.loads(REFERENCE.read_text(encoding='utf-8'))
    assert {image['capture']: image['sha256'] for image in meta['rasters']} == {
        image['capture']: image['sha256'] for image in reference['rasters']
    }
    meta['selected_base'] = 'Figure_7_circle_options/A_refined'
    meta['base_pdf_sha256'] = reference['files_sha256']['Figure_7.pdf']
    meta['notes'] = [
        'One recorded trajectory on a software twin. The dashed return describes the design.',
        'The proposal and proxy approval in the central path were scripted.',
        '48.1 s denotes the logged dispatch result. A single device readback matched 261 rpm.',
        '+20.7 s denotes the first retained sample within 0.02 µm of target without an active alarm, '
        'measured from the logged dispatch result.',
        'The four images are separate original frames, with unchanged crop pixels. '
        'The highlighted pump is marked by removable vector overlays.',
        'The 24.41 and 25.01 µm annotations are disturbed and recovered window means. '
        'The recovered gauge frame precedes the first later band write.',
        'The later automatic die control (ADC) band writes had transport acknowledgment only.',
        'Coordinates, callouts, arrows and labels are native LibreOffice Draw objects. '
        'The four screenshot crops are embedded as separate editable placements. '
        'Codex (GPT-6) assisted the vector layout and scripted export.',
    ]
    path.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    circle.W, circle.H = WIDTH, HEIGHT
    circle.base.W, circle.base.H = WIDTH, HEIGHT
    circle.base.ROOT = FIGURES
    circle.FLOW, circle.FEEDBACK = FLOW, FEEDBACK
    circle.VARIANTS = {'A': ('Figure_7_JMS', 'Paired equipment frames with an indexed correction orbit')}
    circle.read_evidence = read_evidence
    circle.common, circle.fine_loop, circle.footer = capture_panels, correction_orbit, context_and_key
    circle.build_one = build_one
    circle.main()
