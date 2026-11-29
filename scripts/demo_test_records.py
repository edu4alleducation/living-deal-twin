"""Original bench-record detail for the fictional supplier's retained test points."""

from __future__ import annotations

from demo_pdf import CONTENT_WIDTH, table
from reportlab.graphics.shapes import Circle, Drawing, Line, Polygon, Rect, String
from reportlab.lib.colors import HexColor

RECORDS = {
    "E100": {
        "unit": "gpm",
        "axis": "Net pressure / psi",
        "serial": "E160-100",
        "points": [(267, 85), (258, 100)],
        "speed": "1475 rpm",
        "bench": "A1",
        "date": "2026-11-12",
        "flow": "FM-20",
        "pressure": "PT-07",
        "log": "E100-LOG-261112",
        "times": [
            "10:16:00",
            "10:16:30",
            "10:17:00",
            "10:24:00",
            "10:24:30",
            "10:25:00",
        ],
        "raw": [
            (266.7, 84.9),
            (267.3, 85.1),
            (267.0, 85.0),
            (257.8, 99.9),
            (258.1, 100.1),
            (258.1, 100.0),
        ],
    },
    "D62": {
        "unit": "gpm",
        "axis": "Net pressure / psi",
        "serial": "D160-062",
        "points": [(271, 110)],
        "speed": "1800 rpm",
        "bench": "B3",
        "date": "2026-10-05",
        "flow": "FM-24",
        "pressure": "PT-11",
        "log": "D62-RUN-261005",
        "times": ["09:33:00", "09:33:30", "09:34:00"],
        "raw": [(270.7, 109.9), (271.3, 110.1), (271.0, 110.0)],
    },
    "DT96": {
        "unit": "m3/h",
        "axis": "Head / m",
        "serial": "DT96-077",
        "points": [(119, 24), (107, 30)],
        "speed": "2950 rpm",
        "bench": "A2",
        "date": "2026-11-09",
        "flow": "FM-22",
        "pressure": "PT-08",
        "log": "DT96-LOG-261109",
        "times": [
            "14:08:00",
            "14:08:30",
            "14:09:00",
            "14:15:00",
            "14:15:30",
            "14:16:00",
        ],
        "raw": [
            (118.8, 23.9),
            (119.1, 24.1),
            (119.1, 24.0),
            (106.8, 29.9),
            (107.2, 30.1),
            (107.0, 30.0),
        ],
    },
    "E90": {
        "unit": "gpm",
        "axis": "Net pressure / psi",
        "serial": "E160-090",
        "points": [(276, 90)],
        "speed": "1475 rpm",
        "bench": "A1",
        "date": "2026-11-07",
        "flow": "FM-20",
        "pressure": "PT-07",
        "log": "E90-LOG-261107",
        "times": ["11:02:00", "11:02:30", "11:03:00"],
        "raw": [(275.8, 89.9), (276.1, 90.1), (276.1, 90.0)],
    },
    "E110": {
        "unit": "gpm",
        "axis": "Net pressure / psi",
        "serial": "E160-110",
        "points": [(268, 110)],
        "speed": "1475 rpm",
        "bench": "A1",
        "date": "2026-11-26",
        "flow": "FM-20",
        "pressure": "PT-07",
        "log": "E110-LOG-261126",
        "times": ["15:12:00", "15:12:30", "15:13:00"],
        "raw": [(267.7, 109.9), (268.3, 110.1), (268.0, 110.0)],
    },
}


def recorded_points(record):
    """Plot only recorded observations, with no inferred or extrapolated curve."""
    points = record["points"]
    d = Drawing(CONTENT_WIDTH, 176)
    ink = HexColor("#273B4A")
    light = HexColor("#D6DDE2")
    x0, y0, width, height = 54, 32, CONTENT_WIDTH - 85, 110
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    xmin, xmax = min(xs) - 8, max(xs) + 8
    ymin, ymax = min(ys) - 5, max(ys) + 5
    for i in range(5):
        x = x0 + width * i / 4
        y = y0 + height * i / 4
        d.add(Line(x, y0, x, y0 + height, strokeColor=light, strokeWidth=0.4))
        d.add(Line(x0, y, x0 + width, y, strokeColor=light, strokeWidth=0.4))
        d.add(
            String(
                x,
                y0 - 13,
                f"{xmin + (xmax - xmin) * i / 4:g}",
                fontSize=7,
                textAnchor="middle",
                fillColor=ink,
            )
        )
        d.add(
            String(
                x0 - 7,
                y - 2,
                f"{ymin + (ymax - ymin) * i / 4:g}",
                fontSize=7,
                textAnchor="end",
                fillColor=ink,
            )
        )
    d.add(Line(x0, y0, x0 + width, y0, strokeColor=ink))
    d.add(Line(x0, y0, x0, y0 + height, strokeColor=ink))
    for flow, pressure in points:
        x = x0 + (flow - xmin) / (xmax - xmin) * width
        y = y0 + (pressure - ymin) / (ymax - ymin) * height
        d.add(Circle(x, y, 3, fillColor=ink, strokeColor=ink))
        d.add(
            String(x + 7, y + 4, f"{flow:g} / {pressure:g}", fontSize=8, fillColor=ink)
        )
    d.add(
        String(
            x0,
            160,
            record["axis"] + " - retained test observations",
            fontSize=8,
            fillColor=ink,
        )
    )
    d.add(
        String(
            x0 + width / 2,
            5,
            "Water flow / " + record["unit"] + " (display range only; no curve fit)",
            fontSize=8,
            textAnchor="middle",
            fillColor=ink,
        )
    )
    return d


def bench_arrangement(record):
    """Functional bench layout, with the actual instrument identifiers."""
    d = Drawing(CONTENT_WIDTH, 110)
    ink = HexColor("#273B4A")
    for x, width, label in [
        (5, 66, "Flooded tank"),
        (112, 67, "Pump under test"),
        (266, 64, record["flow"]),
        (394, 91, "Throttle / return"),
    ]:
        d.add(Rect(x, 39, width, 31, strokeColor=ink, fillColor=None, strokeWidth=0.8))
        d.add(
            String(
                x + width / 2, 51, label, textAnchor="middle", fontSize=7, fillColor=ink
            )
        )
    for x1, x2 in [(71, 112), (179, 266), (330, 394)]:
        d.add(Line(x1, 54, x2, 54, strokeColor=ink, strokeWidth=0.8))
        d.add(Polygon([x2 - 5, 51, x2, 54, x2 - 5, 57], fillColor=ink, strokeColor=ink))
    d.add(Line(221, 54, 221, 81, strokeColor=ink, strokeWidth=0.6))
    d.add(Circle(221, 88, 7, strokeColor=ink, fillColor=None, strokeWidth=0.6))
    d.add(
        Line(95, 54, 95, 88, strokeColor=ink, strokeWidth=0.6, strokeDashArray=[3, 2])
    )
    d.add(
        Line(95, 88, 214, 88, strokeColor=ink, strokeWidth=0.6, strokeDashArray=[3, 2])
    )
    d.add(
        String(
            234,
            86,
            record["pressure"] + " / differential taps",
            fontSize=7,
            fillColor=ink,
        )
    )
    d.add(Line(440, 39, 440, 17, strokeColor=ink, strokeWidth=0.8))
    d.add(Line(440, 17, 38, 17, strokeColor=ink, strokeWidth=0.8))
    d.add(Line(38, 17, 38, 39, strokeColor=ink, strokeWidth=0.8))
    d.add(
        String(
            7,
            99,
            "Bench flow path - functional arrangement, not to scale",
            fontSize=8,
            fillColor=ink,
        )
    )
    return d


def enrich_report(pages, key):
    """Keep the accepted measurement statements on physical page two."""
    record = RECORDS[key]
    first_title, first_items = pages[0]
    second_title, second_items = pages[1]
    method = (
        f"Method / log {record['log']}: circulate clean water until pressure and flow are steady; "
        "set the outlet restriction at each recorded point and retain three readings at 30-second intervals. "
        "The pump remains at the stated speed throughout the sample group. Check instrument zero before and after the run.",
        "Report convention: the result is the arithmetic mean of each three-reading group, rounded to the displayed whole flow and pressure/head unit. "
        "No acceptance tolerance is applied to increase the reported result. Pressure/head and flow belong to the same stabilized point.",
    )
    rows = [
        (time, f"{flow:.1f}", f"{pressure:.1f}", record["speed"])
        for time, (flow, pressure) in zip(record["times"], record["raw"], strict=True)
    ]
    log = [
        f"Bench {record['bench']} / serial {record['serial']} / {record['date']} / log {record['log']}. Times are China Standard Time.",
        table(
            ("Time", f"Flow / {record['unit']}", record["axis"], "Speed set point"),
            rows,
            widths=(1, 1, 1, 1.4),
        ),
        table(
            ("Instrument register", "Retained trace"),
            (
                (
                    "Flow meter",
                    f"{record['flow']} / CAL-{record['flow'].replace('-', '')}-260715; internal register, 2026-07-15 to 2027-07-15",
                ),
                (
                    "Pressure instrument",
                    f"{record['pressure']} / CAL-{record['pressure'].replace('-', '')}-260715; internal register, 2026-07-15 to 2027-07-15",
                ),
                (
                    "Readout resolution",
                    f"Flow 0.1 {record['unit']}; {'head 0.1 m' if record['unit'] == 'm3/h' else 'pressure 0.1 psi'}",
                ),
                (
                    "Set-up",
                    "Taps referenced to the bench datum; hoses vented; suction path flooded. Clean water at 20 C.",
                ),
                (
                    "Calibration attachments",
                    "Calibration records retained in the instrument register; certificates are not reproduced in this report.",
                ),
            ),
            widths=(1.2, 3),
        ),
        "Review: sample grouping, units, serial and transcription checked against the bench log. "
        "No reading outside the listed operating points is certified by this record.",
    ]
    if len(pages) > 2:
        log.extend(pages[2][1])
    else:
        log.append(
            f"Prepared: Q07, test operator / Reviewed: Mei Zhou, QA / {record['date']} (typed internal release record)."
        )
    # Avoid duplicating calibration/review tables: keep the existing signed review
    # entries while the measurement page owns the rounded result.
    return [
        (first_title, (*first_items, *method, bench_arrangement(record))),
        (second_title, (*second_items, recorded_points(record))),
        ("Bench log and quality review", log),
    ]
