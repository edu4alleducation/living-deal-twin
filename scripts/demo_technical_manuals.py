"""Original technical manuals for the synthetic Hualan pump document set.

The functions in this module intentionally return the small ``(section, content)``
interface consumed by :mod:`demo_pdf`.  They are written as useful installation
and service manuals rather than as catalogue filler: every model has a controlled
scope, a nameplate trail, installation decisions, operating limits, records, and
an explicit boundary between reference data and a serial-specific result.

All products, measurements, drawings, serials, and document numbers are fictional.
The diagrams are original ReportLab line drawings.  Dimensions printed on them are
nominal planning references only and are not fabrication or approval drawings.
"""

from __future__ import annotations

from demo_pdf import CONTENT_WIDTH, pump_schematic, table
from reportlab.graphics.shapes import Circle, Drawing, Line, Polygon, Rect, String
from reportlab.lib.colors import HexColor, white

INK = HexColor("#113044")
ACCENT = HexColor("#137968")
MUTED = HexColor("#526870")
PALE = HexColor("#E6F2EF")
ORANGE = HexColor("#B46B2A")
WIRE = HexColor("#385E67")


def _control(document: str, revision: str, issue: str, status: str, scope: str):
    return table(
        ("Document control", "Recorded value"),
        (
            ("Document number", document),
            ("Revision / issue date", f"{revision} / {issue}"),
            ("Status", status),
            ("Equipment scope", scope),
            ("Issuer", "Hualan Pump Systems Ltd."),
            (
                "Use of this copy",
                "Reference manual; match the supplied nameplate and issued drawing",
            ),
        ),
        widths=(1.18, 2.22),
    )


def _contents(rows):
    return table(
        ("Section", "Subject", "Use this section for"), rows, widths=(0.55, 1.25, 1.6)
    )


def _checklist(rows):
    return table(
        ("Check / field", "Entry or instruction", "Status"),
        rows,
        widths=(1.12, 1.78, 0.5),
    )


def _callout(drawing, number, x, y, label, label_x, label_y):
    """Draw a compact numbered callout without relying on external artwork."""

    drawing.add(Circle(x, y, 8, fillColor=white, strokeColor=ACCENT, strokeWidth=1.0))
    drawing.add(
        String(
            x - 2.7,
            y - 3.1,
            str(number),
            fontName="Helvetica-Bold",
            fontSize=7,
            fillColor=INK,
        )
    )
    drawing.add(
        Line(x + 8, y, label_x - 3, label_y + 2, strokeColor=ACCENT, strokeWidth=0.65)
    )
    drawing.add(
        String(
            label_x, label_y, label, fontName="Helvetica", fontSize=7.4, fillColor=INK
        )
    )


def _arrow(drawing, x1, y1, x2, y2, color=WIRE):
    drawing.add(Line(x1, y1, x2, y2, strokeColor=color, strokeWidth=1.35))
    if x2 >= x1:
        points = [x2, y2, x2 - 8, y2 + 4, x2 - 8, y2 - 4]
    else:
        points = [x2, y2, x2 + 8, y2 + 4, x2 + 8, y2 - 4]
    drawing.add(Polygon(points, fillColor=color, strokeColor=color))


def _dimension_line(drawing, x1, y1, x2, y2, label):
    drawing.add(Line(x1, y1, x2, y2, strokeColor=ORANGE, strokeWidth=0.7))
    if x1 == x2:
        drawing.add(Line(x1 - 4, y1, x1 + 4, y1, strokeColor=ORANGE, strokeWidth=0.7))
        drawing.add(Line(x2 - 4, y2, x2 + 4, y2, strokeColor=ORANGE, strokeWidth=0.7))
    else:
        drawing.add(Line(x1, y1 - 4, x1, y1 + 4, strokeColor=ORANGE, strokeWidth=0.7))
        drawing.add(Line(x2, y2 - 4, x2, y2 + 4, strokeColor=ORANGE, strokeWidth=0.7))
    drawing.add(
        String(
            (x1 + x2) / 2 - (len(label) * 1.7),
            y1 + 4,
            label,
            fontName="Helvetica",
            fontSize=7,
            fillColor=ORANGE,
        )
    )


def _horizontal_pump_outline(model, close_coupled):
    """Numbered longitudinal reference section with axial inlet and radial outlet."""
    d = Drawing(CONTENT_WIDTH, 240)
    d.add(
        String(
            4,
            226,
            f"{model} longitudinal arrangement - numbered service reference",
            fontName="Helvetica-Bold",
            fontSize=9,
            fillColor=INK,
        )
    )
    d.add(
        String(
            4,
            212,
            "Nominal component arrangement, not to scale. Dimensions are planning references.",
            fontSize=7.4,
            fillColor=MUTED,
        )
    )
    d.add(Rect(44, 49, 356, 8, fillColor=HexColor("#D5E2E4"), strokeColor=WIRE))
    d.add(Rect(53, 67, 94, 57, fillColor=PALE, strokeColor=WIRE))
    for x in range(61, 141, 9):
        d.add(Line(x, 71, x, 120, strokeColor=WIRE, strokeWidth=0.4))
    d.add(Rect(69, 85, 62, 22, fillColor=white, strokeColor=None))
    d.add(String(78, 93, "MOTOR", fontSize=8, fontName="Helvetica-Bold", fillColor=INK))
    d.add(Rect(150, 82, 51, 26, fillColor=HexColor("#F3E4D5"), strokeColor=ORANGE))
    d.add(Rect(203, 77, 31, 36, fillColor=PALE, strokeColor=WIRE))
    d.add(Circle(282, 96, 46, fillColor=PALE, strokeColor=WIRE, strokeWidth=1.2))
    d.add(Circle(282, 96, 28, fillColor=HexColor("#A9CDC4"), strokeColor=WIRE))
    d.add(Line(147, 96, 286, 96, strokeColor=WIRE, strokeWidth=2))
    for points in (
        [282, 96, 293, 112, 303, 109],
        [282, 96, 267, 108, 264, 99],
        [282, 96, 279, 77, 288, 76],
    ):
        d.add(Polygon(points, fillColor=white, strokeColor=WIRE, strokeWidth=0.6))
    d.add(Rect(328, 85, 63, 22, fillColor=PALE, strokeColor=WIRE))
    _arrow(d, 475, 96, 391, 96)
    d.add(String(419, 110, "SUCTION", fontSize=7.2, fillColor=INK))
    d.add(Rect(274, 138, 17, 26, fillColor=PALE, strokeColor=WIRE))
    d.add(Rect(265, 160, 35, 7, fillColor=PALE, strokeColor=WIRE))
    d.add(Line(282, 167, 282, 186, strokeColor=WIRE))
    d.add(Polygon([279, 181, 282, 188, 285, 181], fillColor=WIRE, strokeColor=WIRE))
    d.add(String(303, 181, "DISCHARGE", fontSize=7.2, fillColor=INK))
    _callout(d, 1, 86, 137, "electric driver", 25, 155)
    _callout(
        d,
        2,
        173,
        123,
        "rigid adapter / key" if close_coupled else "coupling / shaft",
        108,
        149,
    )
    _callout(d, 3, 332, 141, "casing / impeller", 355, 158)
    _callout(d, 4, 215, 122, "seal housing", 201, 178)
    _callout(d, 5, 381, 121, "suction nozzle", 403, 139)
    _dimension_line(
        d, 53, 30, 391, 30, "L ref 780 mm" if close_coupled else "L ref 760 mm"
    )
    _dimension_line(
        d,
        236,
        16,
        328,
        16,
        "casing ref 310 mm" if close_coupled else "volute ref 305 mm",
    )
    return d


def _dt96_cutaway():
    return _horizontal_pump_outline("DT-96", True)


def _dt96_connection_diagram() -> Drawing:
    d = Drawing(CONTENT_WIDTH, 146)
    d.add(
        String(
            4,
            132,
            "DT-96 connection concept - field pipework and auxiliary points",
            fontName="Helvetica-Bold",
            fontSize=9,
            fillColor=INK,
        )
    )
    d.add(Rect(205, 48, 108, 50, fillColor=PALE, strokeColor=WIRE, strokeWidth=1.0))
    d.add(String(234, 71, "PUMP", fontName="Helvetica-Bold", fontSize=9, fillColor=INK))
    d.add(Line(205, 73, 118, 73, strokeColor=WIRE, strokeWidth=4))
    d.add(Line(313, 73, 411, 73, strokeColor=WIRE, strokeWidth=4))
    _arrow(d, 62, 73, 118, 73)
    _arrow(d, 411, 73, 470, 73)
    d.add(
        String(
            56, 83, "suction line", fontName="Helvetica", fontSize=7.5, fillColor=INK
        )
    )
    d.add(
        String(
            414, 83, "discharge line", fontName="Helvetica", fontSize=7.5, fillColor=INK
        )
    )
    d.add(
        Rect(
            151,
            63,
            25,
            20,
            fillColor=HexColor("#F3E4D5"),
            strokeColor=ORANGE,
            strokeWidth=0.8,
        )
    )
    d.add(
        String(151, 53, "isolation", fontName="Helvetica", fontSize=7, fillColor=ORANGE)
    )
    d.add(
        Rect(
            347,
            63,
            25,
            20,
            fillColor=HexColor("#F3E4D5"),
            strokeColor=ORANGE,
            strokeWidth=0.8,
        )
    )
    d.add(String(346, 53, "check", fontName="Helvetica", fontSize=7, fillColor=ORANGE))
    d.add(Line(259, 48, 259, 23, strokeColor=ACCENT, strokeWidth=1.0))
    d.add(
        String(
            215,
            13,
            "drain / vent as issued",
            fontName="Helvetica",
            fontSize=7,
            fillColor=ACCENT,
        )
    )
    d.add(Line(304, 98, 350, 119, strokeColor=ACCENT, strokeWidth=1.0))
    d.add(
        String(
            352,
            117,
            "seal flush / cooling",
            fontName="Helvetica",
            fontSize=7,
            fillColor=ACCENT,
        )
    )
    d.add(
        String(
            4,
            115,
            "Flow arrows show intended direction only.",
            fontName="Helvetica",
            fontSize=7.2,
            fillColor=MUTED,
        )
    )
    d.add(
        String(
            4,
            103,
            "Valve, strainer, minimum-flow and drain details belong to the project piping drawing.",
            fontName="Helvetica",
            fontSize=7.2,
            fillColor=MUTED,
        )
    )
    _dimension_line(d, 205, 35, 313, 35, "pump body ref 265 mm")
    return d


def _hlf160_cutaway() -> Drawing:
    d = Drawing(CONTENT_WIDTH, 214)
    d.add(
        String(
            4,
            201,
            "HL-F160 assembly - vertical turbine service reference",
            fontName="Helvetica-Bold",
            fontSize=9,
            fillColor=INK,
        )
    )
    d.add(
        String(
            4,
            188,
            "Nominal arrangement; bowl count, column length, flange and foundation are order-specific.",
            fontName="Helvetica",
            fontSize=7.4,
            fillColor=MUTED,
        )
    )
    # Motor, discharge head, column and bowls.
    d.add(Rect(222, 143, 66, 26, fillColor=PALE, strokeColor=WIRE, strokeWidth=1.0))
    d.add(
        String(237, 153, "MOTOR", fontName="Helvetica-Bold", fontSize=8, fillColor=INK)
    )
    d.add(
        Rect(
            205,
            114,
            101,
            29,
            fillColor=HexColor("#DDEAE7"),
            strokeColor=WIRE,
            strokeWidth=1.0,
        )
    )
    d.add(
        String(
            222,
            124,
            "discharge head",
            fontName="Helvetica",
            fontSize=7.2,
            fillColor=INK,
        )
    )
    d.add(Rect(244, 47, 24, 68, fillColor=PALE, strokeColor=WIRE, strokeWidth=1.0))
    d.add(Line(256, 145, 256, 20, strokeColor=WIRE, strokeWidth=1.6))
    for y in (31, 47, 63):
        d.add(
            Polygon(
                [229, y, 283, y, 273, y + 14, 239, y + 14],
                fillColor=HexColor("#A9CDC4"),
                strokeColor=WIRE,
                strokeWidth=0.8,
            )
        )
    d.add(
        Rect(
            220,
            18,
            72,
            10,
            fillColor=HexColor("#D5E2E4"),
            strokeColor=WIRE,
            strokeWidth=0.8,
        )
    )
    d.add(Line(220, 23, 98, 23, strokeColor=WIRE, strokeWidth=2.4))
    d.add(Line(306, 128, 417, 128, strokeColor=WIRE, strokeWidth=3.0))
    _arrow(d, 417, 128, 473, 128)
    d.add(
        String(
            418, 117, "top discharge", fontName="Helvetica", fontSize=7.2, fillColor=INK
        )
    )
    d.add(
        String(
            73,
            8,
            "suction bell / wet well",
            fontName="Helvetica",
            fontSize=7.2,
            fillColor=INK,
        )
    )
    _callout(d, 1, 289, 160, "electric driver", 335, 163)
    _callout(d, 2, 297, 129, "discharge head", 335, 145)
    _callout(d, 3, 276, 89, "line shaft / column", 335, 111)
    _callout(d, 4, 275, 54, "bowl stages", 335, 80)
    _callout(d, 5, 218, 24, "suction bell", 145, 38)
    _dimension_line(d, 205, 5, 306, 5, "head ref 410 mm")
    _dimension_line(d, 180, 75, 180, 154, "column ref 1,850 mm")
    return d


def _hlf160_wetwell_diagram() -> Drawing:
    d = Drawing(CONTENT_WIDTH, 156)
    d.add(
        String(
            4,
            142,
            "HL-F160 installation interfaces - wet well and foundation reference",
            fontName="Helvetica-Bold",
            fontSize=9,
            fillColor=INK,
        )
    )
    d.add(Line(80, 112, 448, 112, strokeColor=WIRE, strokeWidth=2))
    d.add(
        String(
            84,
            119,
            "foundation / sole plate",
            fontName="Helvetica",
            fontSize=7.2,
            fillColor=INK,
        )
    )
    d.add(Line(226, 112, 226, 35, strokeColor=WIRE, strokeWidth=2))
    d.add(Rect(210, 88, 32, 24, fillColor=PALE, strokeColor=WIRE, strokeWidth=0.8))
    d.add(
        Rect(
            197,
            28,
            58,
            10,
            fillColor=HexColor("#A9CDC4"),
            strokeColor=WIRE,
            strokeWidth=0.8,
        )
    )
    d.add(Line(90, 68, 438, 68, strokeColor=HexColor("#6EA6A5"), strokeWidth=3))
    d.add(
        String(
            91,
            76,
            "minimum operating liquid level",
            fontName="Helvetica",
            fontSize=7.2,
            fillColor=ACCENT,
        )
    )
    d.add(
        Polygon(
            [197, 28, 255, 28, 247, 17, 205, 17],
            fillColor=HexColor("#DDEAE7"),
            strokeColor=WIRE,
            strokeWidth=0.8,
        )
    )
    d.add(
        String(
            160,
            4,
            "suction bell / bowl entry",
            fontName="Helvetica",
            fontSize=7.2,
            fillColor=INK,
        )
    )
    d.add(Line(338, 112, 338, 78, strokeColor=ACCENT, strokeWidth=1.0))
    d.add(Line(338, 78, 391, 78, strokeColor=ACCENT, strokeWidth=1.0))
    d.add(
        String(
            394,
            75,
            "discharge header",
            fontName="Helvetica",
            fontSize=7.2,
            fillColor=ACCENT,
        )
    )
    d.add(Line(226, 17, 274, 17, strokeColor=ORANGE, strokeWidth=0.8))
    _dimension_line(d, 274, 17, 274, 68, "submergence")
    d.add(
        String(
            4,
            128,
            "Do not use this schematic to set pump elevation, submergence, or bolt locations.",
            fontName="Helvetica",
            fontSize=7.2,
            fillColor=MUTED,
        )
    )
    return d


def _controller_mounting_diagram() -> Drawing:
    d = Drawing(CONTENT_WIDTH, 180)
    d.add(
        String(
            4,
            166,
            "HL-C90 cabinet envelope and mounting reference",
            fontName="Helvetica-Bold",
            fontSize=9,
            fillColor=INK,
        )
    )
    d.add(
        String(
            4,
            153,
            "Reference dimensions are for layout planning only; use the supplied outline drawing and nameplate.",
            fontName="Helvetica",
            fontSize=7.4,
            fillColor=MUTED,
        )
    )
    d.add(Rect(183, 28, 144, 111, fillColor=PALE, strokeColor=WIRE, strokeWidth=1.2))
    d.add(Rect(196, 41, 118, 85, fillColor=white, strokeColor=WIRE, strokeWidth=0.7))
    d.add(
        Rect(
            216,
            96,
            78,
            20,
            fillColor=HexColor("#DDEAE7"),
            strokeColor=ACCENT,
            strokeWidth=0.7,
        )
    )
    d.add(
        String(
            234,
            103,
            "DISPLAY / KEYS",
            fontName="Helvetica-Bold",
            fontSize=7.2,
            fillColor=INK,
        )
    )
    d.add(
        Rect(
            211,
            55,
            37,
            25,
            fillColor=HexColor("#F3E4D5"),
            strokeColor=ORANGE,
            strokeWidth=0.7,
        )
    )
    d.add(
        Rect(
            261,
            55,
            37,
            25,
            fillColor=HexColor("#F3E4D5"),
            strokeColor=ORANGE,
            strokeWidth=0.7,
        )
    )
    d.add(String(215, 65, "TB1", fontName="Helvetica-Bold", fontSize=7, fillColor=INK))
    d.add(String(270, 65, "TB4", fontName="Helvetica-Bold", fontSize=7, fillColor=INK))
    d.add(
        Rect(
            176,
            124,
            13,
            8,
            fillColor=HexColor("#D5E2E4"),
            strokeColor=WIRE,
            strokeWidth=0.7,
        )
    )
    d.add(
        Rect(
            321,
            124,
            13,
            8,
            fillColor=HexColor("#D5E2E4"),
            strokeColor=WIRE,
            strokeWidth=0.7,
        )
    )
    d.add(
        Rect(
            176,
            35,
            13,
            8,
            fillColor=HexColor("#D5E2E4"),
            strokeColor=WIRE,
            strokeWidth=0.7,
        )
    )
    d.add(
        Rect(
            321,
            35,
            13,
            8,
            fillColor=HexColor("#D5E2E4"),
            strokeColor=WIRE,
            strokeWidth=0.7,
        )
    )
    _callout(d, 1, 182, 128, "upper mounting bracket", 41, 137)
    _callout(d, 2, 327, 128, "cable gland zone", 345, 141)
    _callout(d, 3, 310, 85, "terminal field", 346, 80)
    _callout(d, 4, 182, 39, "lower mounting bracket", 37, 30)
    _dimension_line(d, 183, 19, 327, 19, "W ref 600 mm")
    _dimension_line(d, 154, 28, 154, 139, "H ref 900 mm")
    d.add(
        String(
            349,
            45,
            "D ref 300 mm",
            fontName="Helvetica",
            fontSize=7.2,
            fillColor=ORANGE,
        )
    )
    return d


def _controller_one_line() -> Drawing:
    d = Drawing(CONTENT_WIDTH, 198)
    d.add(
        String(
            4,
            184,
            "HL-C90 functional one-line and signal boundary",
            fontName="Helvetica-Bold",
            fontSize=9,
            fillColor=INK,
        )
    )
    d.add(
        String(
            4,
            171,
            "The drawing identifies function, not a field wiring approval. Verify the issued schedule before termination.",
            fontName="Helvetica",
            fontSize=7.4,
            fillColor=MUTED,
        )
    )
    # Power path.
    d.add(
        Rect(
            32,
            114,
            74,
            26,
            fillColor=HexColor("#F3E4D5"),
            strokeColor=ORANGE,
            strokeWidth=0.9,
        )
    )
    d.add(
        String(
            46,
            124,
            "400 V / 50 Hz",
            fontName="Helvetica-Bold",
            fontSize=7.5,
            fillColor=INK,
        )
    )
    d.add(Line(106, 127, 167, 127, strokeColor=WIRE, strokeWidth=2.2))
    d.add(Rect(167, 113, 71, 28, fillColor=PALE, strokeColor=WIRE, strokeWidth=0.9))
    d.add(
        String(
            181,
            124,
            "disconnect",
            fontName="Helvetica-Bold",
            fontSize=7.5,
            fillColor=INK,
        )
    )
    d.add(Line(238, 127, 300, 127, strokeColor=WIRE, strokeWidth=2.2))
    d.add(Rect(300, 113, 78, 28, fillColor=PALE, strokeColor=WIRE, strokeWidth=0.9))
    d.add(
        String(
            313,
            124,
            "starter / panel",
            fontName="Helvetica-Bold",
            fontSize=7.5,
            fillColor=INK,
        )
    )
    d.add(Line(378, 127, 448, 127, strokeColor=WIRE, strokeWidth=2.2))
    d.add(
        Rect(
            448,
            113,
            42,
            28,
            fillColor=HexColor("#DDEAE7"),
            strokeColor=WIRE,
            strokeWidth=0.9,
        )
    )
    d.add(
        String(
            452, 124, "MOTOR", fontName="Helvetica-Bold", fontSize=7.2, fillColor=INK
        )
    )
    # Control signals.
    d.add(Rect(132, 53, 111, 28, fillColor=PALE, strokeColor=ACCENT, strokeWidth=0.9))
    d.add(
        String(
            153,
            64,
            "pressure logic / CPU",
            fontName="Helvetica-Bold",
            fontSize=7.5,
            fillColor=INK,
        )
    )
    d.add(Line(188, 81, 188, 113, strokeColor=ACCENT, strokeWidth=1.0))
    d.add(Line(188, 53, 188, 31, strokeColor=ACCENT, strokeWidth=1.0))
    d.add(
        String(
            135,
            21,
            "manual start / stop and permissives",
            fontName="Helvetica",
            fontSize=7.1,
            fillColor=ACCENT,
        )
    )
    d.add(Line(92, 67, 132, 67, strokeColor=ACCENT, strokeWidth=1.0))
    d.add(
        String(
            33, 61, "remote start", fontName="Helvetica", fontSize=7.1, fillColor=ACCENT
        )
    )
    d.add(Line(243, 67, 330, 67, strokeColor=ACCENT, strokeWidth=1.0))
    d.add(
        String(
            334,
            83,
            "TB4 changeover relay",
            fontName="Helvetica",
            fontSize=7.1,
            fillColor=ACCENT,
        )
    )
    d.add(Line(286, 53, 286, 31, strokeColor=ACCENT, strokeWidth=1.0))
    d.add(
        String(
            255,
            21,
            "COM / NO / NC",
            fontName="Helvetica",
            fontSize=7.1,
            fillColor=ACCENT,
        )
    )
    d.add(Line(382, 67, 450, 67, strokeColor=ACCENT, strokeWidth=1.0))
    d.add(
        String(
            399, 58, "BMS input", fontName="Helvetica", fontSize=7.1, fillColor=ACCENT
        )
    )
    d.add(Line(92, 48, 132, 48, strokeColor=ORANGE, strokeWidth=1.0))
    d.add(
        String(
            29,
            39,
            "loss-of-power input",
            fontName="Helvetica",
            fontSize=7.1,
            fillColor=ORANGE,
        )
    )
    d.add(
        String(
            4,
            5,
            "Relay contacts are dry; the external monitoring circuit supplies its own sensing voltage.",
            fontName="Helvetica",
            fontSize=7.2,
            fillColor=MUTED,
        )
    )
    return d


def _controller_contact_diagram() -> Drawing:
    d = Drawing(CONTENT_WIDTH, 138)
    d.add(
        String(
            4,
            124,
            "TB4 dry-contact concept",
            fontName="Helvetica-Bold",
            fontSize=9,
            fillColor=INK,
        )
    )
    d.add(
        String(
            4,
            111,
            "Use one contact path selected by the approved input logic. Do not inject panel voltage into TB4.",
            fontName="Helvetica",
            fontSize=7.4,
            fillColor=MUTED,
        )
    )
    d.add(Rect(208, 43, 89, 45, fillColor=PALE, strokeColor=ACCENT, strokeWidth=1.0))
    d.add(
        String(
            223, 64, "TB4 RELAY", fontName="Helvetica-Bold", fontSize=8, fillColor=INK
        )
    )
    d.add(Line(208, 66, 130, 66, strokeColor=WIRE, strokeWidth=1.2))
    d.add(Line(297, 77, 365, 77, strokeColor=WIRE, strokeWidth=1.2))
    d.add(Line(297, 54, 365, 54, strokeColor=WIRE, strokeWidth=1.2))
    d.add(
        String(
            104,
            70,
            "TB4.01 COM",
            fontName="Helvetica-Bold",
            fontSize=7.5,
            fillColor=INK,
        )
    )
    d.add(
        String(
            369, 81, "TB4.02 NO", fontName="Helvetica-Bold", fontSize=7.5, fillColor=INK
        )
    )
    d.add(
        String(
            369, 48, "TB4.03 NC", fontName="Helvetica-Bold", fontSize=7.5, fillColor=INK
        )
    )
    d.add(Line(365, 77, 365, 101, strokeColor=WIRE, strokeWidth=0.8))
    d.add(Line(365, 54, 365, 28, strokeColor=WIRE, strokeWidth=0.8))
    d.add(
        String(
            373,
            100,
            "customer 24 V DC +",
            fontName="Helvetica",
            fontSize=7,
            fillColor=ORANGE,
        )
    )
    d.add(
        String(
            373,
            20,
            "customer input return",
            fontName="Helvetica",
            fontSize=7,
            fillColor=ORANGE,
        )
    )
    d.add(
        String(
            101,
            20,
            "max 1 A at 24 V DC resistive",
            fontName="Helvetica",
            fontSize=7.2,
            fillColor=ORANGE,
        )
    )
    d.add(
        String(
            4,
            4,
            "NC is closed in the healthy contact state; actual alarm convention is a site logic choice.",
            fontName="Helvetica",
            fontSize=7.2,
            fillColor=MUTED,
        )
    )
    return d


def _p100_cutaway():
    return _horizontal_pump_outline("P100", False)


def _hlf160d_cutaway() -> Drawing:
    """Connected diesel drive, right-angle gearhead and vertical pump reference."""

    d = Drawing(CONTENT_WIDTH, 190)
    d.add(
        String(
            4,
            176,
            "HL-F160D assembly - diesel vertical turbine reference",
            fontName="Helvetica-Bold",
            fontSize=9,
            fillColor=INK,
        )
    )
    d.add(
        String(
            4,
            163,
            "Nominal arrangement; engine, gearhead, column, and fuel interfaces are order-specific.",
            fontName="Helvetica",
            fontSize=7.4,
            fillColor=MUTED,
        )
    )

    # The horizontal engine drive connects to the gearhead; its output shaft
    # turns down through the discharge head and column into the bowl assembly.
    d.add(
        Rect(
            40,
            72,
            145,
            54,
            fillColor=HexColor("#F3E4D5"),
            strokeColor=ORANGE,
            strokeWidth=1,
        )
    )
    d.add(
        String(
            112.5,
            96,
            "DIESEL ENGINE",
            textAnchor="middle",
            fontName="Helvetica-Bold",
            fontSize=8,
            fillColor=INK,
        )
    )
    d.add(
        Rect(
            206,
            90,
            35,
            12,
            fillColor=HexColor("#F3E4D5"),
            strokeColor=ORANGE,
            strokeWidth=0.8,
        )
    )
    d.add(Line(185, 96, 260, 96, strokeColor=WIRE, strokeWidth=2))
    d.add(
        String(
            197,
            78,
            "drive / coupling",
            fontName="Helvetica",
            fontSize=7,
            fillColor=MUTED,
        )
    )

    d.add(Rect(260, 84, 55, 42, fillColor=PALE, strokeColor=WIRE, strokeWidth=1))
    d.add(
        String(
            287.5,
            112,
            "GEARHEAD",
            textAnchor="middle",
            fontName="Helvetica-Bold",
            fontSize=7.3,
            fillColor=INK,
        )
    )
    d.add(Rect(270, 64, 35, 20, fillColor=PALE, strokeColor=WIRE, strokeWidth=1))
    d.add(Rect(279, 31, 17, 33, fillColor=PALE, strokeColor=WIRE, strokeWidth=1))
    for y in (19, 29):
        d.add(
            Polygon(
                [267, y, 308, y, 300, y + 9, 275, y + 9],
                fillColor=HexColor("#A9CDC4"),
                strokeColor=WIRE,
                strokeWidth=0.8,
            )
        )
    d.add(
        Polygon(
            [263, 8, 312, 8, 302, 18, 273, 18],
            fillColor=HexColor("#D5E2E4"),
            strokeColor=WIRE,
            strokeWidth=0.8,
        )
    )
    d.add(
        Line(
            260,
            96,
            287.5,
            96,
            strokeColor=WIRE,
            strokeWidth=1.2,
            strokeDashArray=[3, 2],
        )
    )
    d.add(
        Line(
            287.5,
            96,
            287.5,
            18,
            strokeColor=WIRE,
            strokeWidth=1.2,
            strokeDashArray=[3, 2],
        )
    )
    d.add(Line(305, 73, 430, 73, strokeColor=WIRE, strokeWidth=2.8))
    _arrow(d, 430, 73, 480, 73)
    d.add(
        String(
            432, 83, "top discharge", fontName="Helvetica", fontSize=7, fillColor=INK
        )
    )

    # Keep service leaders, component callouts and dimensions in separate bands.
    d.add(Line(75, 126, 75, 146, strokeColor=ORANGE, strokeWidth=0.8))
    d.add(
        String(
            84,
            142,
            "fuel / cooling service",
            fontName="Helvetica",
            fontSize=7,
            fillColor=ORANGE,
        )
    )
    d.add(Line(112, 72, 112, 58, strokeColor=ACCENT, strokeWidth=0.8))
    d.add(
        String(
            65,
            48,
            "exhaust / air path",
            fontName="Helvetica",
            fontSize=7,
            fillColor=ACCENT,
        )
    )
    _dimension_line(d, 40, 32, 185, 32, "engine ref 520 mm")
    _callout(d, 1, 181, 127, "diesel driver", 202, 142)
    _callout(d, 2, 315, 127, "right-angle gearhead", 345, 142)
    _callout(d, 3, 306, 52, "vertical shaft / column", 345, 55)
    _callout(d, 4, 310, 29, "bowl stages", 345, 32)
    _callout(d, 5, 314, 9, "suction bell", 345, 11)
    return d


def general_arrangement(model: str, vertical: bool = False) -> Drawing:
    """Return a reusable original outline drawing for a catalogue or manual.

    ``model`` is deliberately small and explicit so a builder cannot silently
    reuse a drawing for the wrong equipment family.  Unknown labels fall back to
    the shared simple pump schematic, retaining the caller's label and orientation.
    Every drawing is a nominal/reference arrangement, not a fabrication drawing.
    """

    key = str(model).strip().upper().replace("_", "-")
    if key in {"DT96", "DT-96"}:
        return _dt96_cutaway()
    if key in {"P100", "P-100"}:
        return _p100_cutaway()
    if key in {"HLF160", "HL-F160", "HL-F160E"}:
        return _hlf160_cutaway()
    if key in {"HLF160D", "HL-F160D", "HL-F160-D"}:
        return _hlf160d_cutaway()
    if key in {"HLC90", "HL-C90", "CONTROLLER", "CONTROLLER-HL-C90"}:
        return _controller_mounting_diagram()
    return pump_schematic(
        f"{model} general arrangement / nominal reference", vertical=vertical
    )


def _service_form(rows, title="Service / commissioning record"):
    return table((title, "Entry"), rows, widths=(1.52, 1.88))


def _dt96_pages():
    return [
        (
            "Document control, contents, and safety",
            (
                _control(
                    "HPS-OM-DT96",
                    "Rev C",
                    "2026-11-11",
                    "Installation and operation manual",
                    "DT-96 horizontal centrifugal pump",
                ),
                "This manual covers the DT-96 horizontal pump package from receipt through service close-out. It is written for the installer, commissioning lead, operator, and maintenance technician. The supplied nameplate, order acknowledgement, approved outline drawing, piping drawing, motor instructions, and site safety procedure govern where they differ from this reference manual.",
                _contents(
                    (
                        (
                            "1",
                            "Identity and nameplate",
                            "Match the pump and driver before work",
                        ),
                        (
                            "2",
                            "Equipment limits and design basis",
                            "Separate nominal data from evidence",
                        ),
                        (
                            "3",
                            "Receipt, storage, and rigging",
                            "Protect the shaft and casing",
                        ),
                        (
                            "4",
                            "Foundation and alignment",
                            "Set the mechanical reference",
                        ),
                        (
                            "5",
                            "Piping and electrical connections",
                            "Prevent strain and dry running",
                        ),
                        (
                            "6",
                            "Commissioning and initial start",
                            "Record a controlled first run",
                        ),
                        (
                            "7",
                            "Operation, inspection, and maintenance",
                            "Use trends before disassembly",
                        ),
                        (
                            "8",
                            "Troubleshooting matrix",
                            "Investigate before changing parts",
                        ),
                        (
                            "9",
                            "Spares and service handover",
                            "Close the equipment record",
                        ),
                    )
                ),
                "Safety boundary: isolate electrical supply, lock out hydraulic energy, drain and vent the casing before removing a guard, seal, plug, or casing fastener. Only trained personnel may rig the package, terminate the motor, or change a protection setting. Never use the motor eye bolt as the sole lifting point for the complete pump set, and never lift from a nozzle or shaft.",
                "The manual does not declare a shipped unit commissioned, tested, accepted, or certified. A blank field is an open action. A reference reading is not a site pass.",
            ),
        ),
        (
            "1. Product identity and nameplate",
            (
                _dt96_cutaway(),
                table(
                    ("Nameplate field", "Required entry", "Why it matters"),
                    (
                        ("Model", "DT-96", "Confirms the manual family"),
                        (
                            "Serial",
                            "________________",
                            "Controls traceability and spares",
                        ),
                        (
                            "Impeller diameter",
                            "________________ mm",
                            "Affects the hydraulic result",
                        ),
                        (
                            "Driver",
                            "________________ kW / rpm",
                            "Controls electrical and speed checks",
                        ),
                        (
                            "Supply",
                            "________________ V / Hz / phase",
                            "Controls motor termination",
                        ),
                        (
                            "Nozzle arrangement",
                            "________________",
                            "Controls pipe fit-up",
                        ),
                        (
                            "Rotation arrow",
                            "________________",
                            "Controls bump-test disposition",
                        ),
                    ),
                    widths=(1.2, 1.2, 1.4),
                ),
                "Record the full model and serial before removing preservation material. For any impeller, seal, bearing, or coupling enquiry, quote the serial and the measured impeller diameter. A visually similar pump can have a different trim, shaft, seal, or motor and must not be substituted by appearance.",
                "The DT-96 is a horizontal, close-coupled industrial centrifugal pump intended for clean, compatible liquid within the ordered temperature, solids, pressure, and speed envelope. Confirm liquid chemistry, density, viscosity, temperature, suction condition, minimum flow, and required starts per hour in the project data sheet before release.",
            ),
        ),
        (
            "2. Equipment limits and design basis",
            (
                table(
                    ("Declared item", "Reference value", "Interpretation"),
                    (
                        (
                            "Rated flow:",
                            "105 m3/h",
                            "Nominal selection at the stated head",
                        ),
                        ("Rated head:", "30 m head", "Nominal selection point"),
                        (
                            "Rated power:",
                            "15 kW",
                            "Confirm ordered motor and service factor",
                        ),
                        (
                            "Voltage:",
                            "400 V / 50 Hz, three-phase",
                            "Confirm nameplate and local supply",
                        ),
                        (
                            "Reference impeller",
                            "202 mm",
                            "Reference configuration used in library test",
                        ),
                        (
                            "Reference result",
                            "See serial-specific factory report",
                            "Do not transfer between trims",
                        ),
                        (
                            "Production configuration",
                            "198 mm trim requires its own record",
                            "Do not infer acceptance",
                        ),
                        (
                            "Material:",
                            "Ductile-iron casing; stainless shaft; cartridge seal",
                            "Confirm wetted materials",
                        ),
                        (
                            "Pressure boundary",
                            "16 bar nominal planning reference",
                            "Check casing and flange plate",
                        ),
                        (
                            "Liquid range",
                            "5 to 80 C clean compatible liquid reference",
                            "Confirm seal and process limits",
                        ),
                        (
                            "Flange / clearance",
                            "DN100 suction, DN80 discharge; 600 mm service zone reference",
                            "Use outline and access survey",
                        ),
                    ),
                    widths=(1.3, 1.25, 1.25),
                ),
                "The nominal selection is 105 m3/h at 30 m head with a 15 kW, 400 V, 50 Hz reference driver and a 202 mm reference impeller. Serial-specific reference and production readings belong to their own factory or release reports; a 198 mm trim must never be compared to the 202 mm reference without an engineering review. Neither a reference reading nor a production observation closes a project requirement for an unreferenced supplied serial.",
                "Do not increase speed, enlarge the impeller, or throttle below the approved minimum-flow condition to chase a target. Check the pump curve, motor current, available NPSH, seal limits, bearing temperature, casing pressure, and liquid compatibility as a set. The maximum internal pressure, including suction pressure and pump differential, must remain within the casing and flange rating on the issued drawing.",
                "Operating envelope notes: keep the pump flooded or fully primed before start, avoid prolonged closed-discharge operation, protect against freezing and crystallization, and stop if vibration, temperature, leakage, noise, or current changes materially from the accepted trend. The field team must define alarm thresholds using the project risk assessment and the actual driver data.",
            ),
        ),
        (
            "3. Receipt, storage, preservation, and rigging",
            (
                table(
                    ("Stage", "Procedure", "Record"),
                    (
                        (
                            "Crate receipt",
                            "Photograph crate, shock marks, wetting, and seal; compare packing list.",
                            "Photo / date",
                        ),
                        (
                            "Uncrate",
                            "Use a level work area; protect machined faces and coupling surfaces.",
                            "Damage log",
                        ),
                        (
                            "Shaft check",
                            "Turn by hand only after confirming the driver is isolated; note free movement.",
                            "Initials",
                        ),
                        (
                            "Preservation",
                            "Keep ports capped and apply the specified corrosion protection to exposed steel.",
                            "Product / date",
                        ),
                        (
                            "Storage",
                            "Covered, dry, ventilated, level, above standing water; rotate shaft monthly if instructed.",
                            "Monthly log",
                        ),
                        (
                            "Loose parts",
                            "Bag and identify bolts, seal parts, guard, drain fittings, and documents.",
                            "Count",
                        ),
                        (
                            "Disposition",
                            "Do not repair impact, corrosion, or missing parts without a written decision.",
                            "Release",
                        ),
                    ),
                    widths=(0.9, 2.2, 0.7),
                ),
                "Rigging: identify the marked lifting points and confirm the package weight from the packing record. Use a spreader or slings that keep load clear of the shaft, coupling, guard, pipe flanges, and small-bore connections. Lift the driver and pump as separate items where the outline drawing requires it. Keep hands clear while lowering onto the base, and chock the package before removing slings.",
                "Storage is not an idle state. Inspect for condensation, pests, rust bloom, seal hardening, and lost caps at each monthly visit. Rotate the shaft only with the correct method for the ordered seal and bearing arrangement. Record the date, rotation observation, preservative condition, and corrective action. Before installation, remove preservation from wetted passages and verify that no cloth, plug, or packing remains inside the casing.",
            ),
        ),
        (
            "4. Foundation, baseplate, coupling, and alignment",
            (
                table(
                    ("Step", "Installation detail", "Evidence"),
                    (
                        (
                            "Foundation",
                            "Verify cured concrete, level bearing surfaces, anchor locations, and access for a torque tool.",
                            "Survey",
                        ),
                        (
                            "Set",
                            "Lower the baseplate without forcing anchors; use shims close to anchor bolts.",
                            "Shim map",
                        ),
                        (
                            "Level",
                            "Check across the shaft and across the base; correct soft foot before grout.",
                            "Level",
                        ),
                        (
                            "Grout",
                            "Use the approved non-shrink material; leave no void under load paths.",
                            "Batch / date",
                        ),
                        (
                            "Motor adapter",
                            "Install the rigid adapter and shaft key with the ordered fit; never hammer a hub onto the shaft.",
                            "Fit record",
                        ),
                        (
                            "Align",
                            "Measure angular and parallel condition at four clock positions; record cold condition.",
                            "Alignment",
                        ),
                        (
                            "Pipe recheck",
                            "Repeat alignment after supported pipework is connected and after thermal stabilization if required.",
                            "Final alignment",
                        ),
                        (
                            "Guard",
                            "Install and secure the coupling guard before bumping or running.",
                            "Guard check",
                        ),
                    ),
                    widths=(0.65, 2.45, 0.7),
                ),
                "Set the base so the pump shaft is not forced into alignment by the piping. Use a short straightedge and feeler gauge for the initial check, then use the approved laser or dial method for the final record. Record the instrument, datum, temperature, coupling gap, soft-foot observations, and each correction. The acceptance tolerance belongs to the approved coupling or project drawing; this manual does not invent a universal value.",
                "After grouting and pipe connection, check the coupling again. Thermal movement, pipe supports, gasket compression, and base distortion can move the shaft after a satisfactory cold reading. A guard is a safety component, not a cosmetic cover: do not run the pump with the guard removed for convenience.",
                "Reference dimensions below support layout discussion only. Do not scale, dimension, drill, or fabricate from the drawing in this manual.",
            ),
        ),
        (
            "5. Piping and electrical connections",
            (
                _dt96_connection_diagram(),
                table(
                    ("Connection", "Field requirement", "Verification"),
                    (
                        (
                            "Suction",
                            "Keep the line short and supported; avoid high points that trap air; fit the ordered isolation arrangement.",
                            "Flush / vent",
                        ),
                        (
                            "Discharge",
                            "Support independently; install check and isolation devices as the project design requires.",
                            "Valve list",
                        ),
                        (
                            "Minimum flow",
                            "Provide the approved bypass or operating control where a closed-discharge condition is possible.",
                            "Functional check",
                        ),
                        (
                            "Drain / vent",
                            "Route to a safe collection point and confirm plugs are accessible.",
                            "Walkdown",
                        ),
                        (
                            "Seal service",
                            "Connect flush or cooling only when specified for the ordered seal; use clean compatible liquid.",
                            "Flow check",
                        ),
                        (
                            "Motor",
                            "Terminate to the motor nameplate and approved schematic; verify earth and phase sequence.",
                            "Electrician sign",
                        ),
                    ),
                    widths=(0.85, 2.25, 0.7),
                ),
                "Never use the pump nozzle as a pipe anchor and never draw a misaligned pipe into place with flange bolts. Clean, flush, and blow through new piping before opening the pump to the system. Remove temporary strainers after the commissioning debris inspection if the approved design permits. Check that the suction line rises or falls continuously as appropriate to the source and does not create an air pocket at the pump.",
                "Before energizing, verify motor insulation, protective earth, phase sequence, overload setting, rotation arrow, cable gland sealing, and the emergency stop or isolation arrangement. The motor supplier's instructions and the project electrical schedule govern conductor size and protection. Do not assume the 400 V / 50 Hz reference value is the ordered supply.",
            ),
        ),
        (
            "6. Commissioning and initial start",
            (
                table(
                    ("Order", "Action", "Record before moving on"),
                    (
                        (
                            "1",
                            "Confirm nameplate, impeller, motor, coupling, guard, valves, vents, drain, and instrument IDs.",
                            "Configuration",
                        ),
                        (
                            "2",
                            "Flush the system, fill the casing and suction line, and remove trapped air.",
                            "Liquid / vent",
                        ),
                        (
                            "3",
                            "Confirm suction valve open, discharge valve in approved start position, and minimum-flow path available.",
                            "Valve state",
                        ),
                        (
                            "4",
                            "Bump the driver briefly with the guard fitted; compare rotation with the arrow.",
                            "Rotation",
                        ),
                        (
                            "5",
                            "Start under the approved procedure; observe pressure, current, seal leakage, vibration, and noise.",
                            "Time / readings",
                        ),
                        (
                            "6",
                            "Adjust discharge gradually to the approved operating point; do not chase flow by unsafe throttling.",
                            "Flow / head",
                        ),
                        (
                            "7",
                            "Stop in a controlled manner, check run-down, and inspect for leaks or movement.",
                            "Stop record",
                        ),
                        (
                            "8",
                            "Restart once the cause of any abnormal result is understood and documented.",
                            "Disposition",
                        ),
                    ),
                    widths=(0.45, 2.1, 1.25),
                ),
                _service_form(
                    (
                        (
                            "Equipment serial / impeller",
                            "________________________________________",
                        ),
                        (
                            "Liquid / temperature",
                            "________________________________________",
                        ),
                        (
                            "Suction / discharge pressure",
                            "________________________________________",
                        ),
                        (
                            "Flow / instrument ID",
                            "________________________________________",
                        ),
                        (
                            "Motor current L1 / L2 / L3",
                            "________________________________________",
                        ),
                        (
                            "Vibration / bearing temperature",
                            "________________________________________",
                        ),
                        (
                            "Start / stop time and witness",
                            "________________________________________",
                        ),
                        (
                            "Exceptions and disposition",
                            "________________________________________",
                        ),
                    )
                ),
                "A field result is useful only when units, instrument identity, model, serial, impeller, liquid, speed, and measured head are written together. A library or production reading is not evidence that this installation passed unless the serial-specific report and approved acceptance method say so. Preserve a raw trace or photograph when an instrument or operating point is disputed.",
            ),
        ),
        (
            "7. Operation, inspection, and maintenance",
            (
                table(
                    ("Interval", "Inspect / measure", "Response"),
                    (
                        (
                            "Every start",
                            "Suction availability, discharge response, leakage, unusual noise, and rotation.",
                            "Stop for an unsafe change.",
                        ),
                        (
                            "Each shift",
                            "Pressure, flow where installed, current, seal condition, vibration, and temperature trend.",
                            "Log value and compare trend.",
                        ),
                        (
                            "Weekly",
                            "Guard, base bolts, pipe supports, drain path, cooling or seal service, and panel indications.",
                            "Open a work order.",
                        ),
                        (
                            "Monthly",
                            "Adapter, shaft-key fit, alignment trend, motor bearings, and preservation of spare parts.",
                            "Qualified review.",
                        ),
                        (
                            "After trip",
                            "Trip code, valve state, current, pressure, vibration, and restart cause.",
                            "Lock out until cause is clear.",
                        ),
                        (
                            "After repair",
                            "Torque, alignment, seal, guard, rotation, and a witnessed test point.",
                            "Sign service close-out.",
                        ),
                    ),
                    widths=(0.85, 2.05, 0.9),
                ),
                "Do not add grease, change a seal, or open a bearing housing by calendar alone. Use the ordered bearing and seal instructions, the actual operating temperature, and the service history. Keep the casing full only when the liquid is compatible and freezing or corrosion cannot damage the equipment. For a prolonged stop, isolate, drain or preserve as the liquid and site conditions require, and protect exposed machined surfaces.",
                "Maintenance work starts with isolation and a zero-energy check. Drain to a controlled location, verify no pressure remains, and support the casing or driver before loosening fasteners. After opening, protect clean fits from dirt, mark orientation, measure wear rather than relying on appearance, and replace gaskets, locking devices, and damaged fasteners as specified. Record removed part numbers and final clearances in the service file.",
                "If vibration rises after pipework work, check pipe strain and alignment before replacing bearings. If current rises, check voltage balance, liquid density, impeller trim, discharge restriction, bearing drag, and seal condition. If flow falls, check air, suction blockage, valve position, rotation, impeller condition, and meter validity before changing the impeller.",
            ),
        ),
        (
            "8. Troubleshooting matrix",
            (
                table(
                    ("Observation", "First checks", "Disposition"),
                    (
                        (
                            "Pump will not prime",
                            "Suction valve, air leaks, casing vent, source level, and suction line high point.",
                            "Do not start dry; correct and re-prime.",
                        ),
                        (
                            "Low flow / low head",
                            "Rotation, valve position, air, clogged strainer, impeller diameter, and pressure instrument.",
                            "Record evidence before intervention.",
                        ),
                        (
                            "High current",
                            "Supply balance, liquid density, impeller trim, discharge condition, bearing and seal drag.",
                            "Stop if protection approaches trip.",
                        ),
                        (
                            "Excess vibration",
                            "Alignment, soft foot, pipe strain, cavitation, bearing condition, foundation and coupling.",
                            "Isolate before guard removal.",
                        ),
                        (
                            "Seal leakage",
                            "Pressure isolated, seal faces, flush quality, sleeve condition, and installation orientation.",
                            "Never tighten a pressurized seal.",
                        ),
                        (
                            "Casing temperature rises",
                            "Closed discharge, low flow, trapped air, bearing lubrication, and liquid temperature.",
                            "Restore minimum flow or stop.",
                        ),
                        (
                            "Repeated trip",
                            "Trip code, current trend, phase loss, starts per hour, and process condition.",
                            "Qualified electrical/mechanical review.",
                        ),
                    ),
                    widths=(1.05, 1.95, 0.8),
                ),
                "Troubleshooting is a controlled investigation, not a sequence of resets. Capture the state immediately before stopping: valve positions, pressures, flow, current by phase, vibration, temperatures, alarm code, and operator observation. Compare to the last accepted trend and to the ordered configuration. Do not compare a 198 mm production trim to the 202 mm reference unless the equipment record proves which impeller is installed and the engineering review permits the comparison.",
                _service_form(
                    (
                        (
                            "Fault / date / operating state",
                            "________________________________________",
                        ),
                        (
                            "Readings and instrument IDs",
                            "________________________________________",
                        ),
                        (
                            "Likely cause and evidence",
                            "________________________________________",
                        ),
                        (
                            "Corrective action / parts",
                            "________________________________________",
                        ),
                        (
                            "Retest result / witness",
                            "________________________________________",
                        ),
                    ),
                    title="Troubleshooting disposition",
                ),
            ),
        ),
        (
            "9. Spare-parts schedule and service handover",
            (
                table(
                    ("Part family", "Recommended identification", "Stock decision"),
                    (
                        (
                            "DT96-SL01 seal",
                            "Position 4; suffix follows shaft diameter, face material, and liquid temperature.",
                            "One complete set.",
                        ),
                        (
                            "DT96-GK01 gasket kit",
                            "Positions 3-5; match casing, drain, flange, and seal materials.",
                            "One kit.",
                        ),
                        (
                            "DT96-MA01 adapter",
                            "Position 2; rigid motor adapter bore and shaft-key slot are serial-specific.",
                            "One assembly if fitted.",
                        ),
                        (
                            "DT96-IM-198 / -202",
                            "Position 3; diameter suffix is the ordered trim, not a field assumption.",
                            "One approved impeller.",
                        ),
                        (
                            "DT96-BR01 bearing family",
                            "Motor bearing designation and lubrication arrangement control the suffix.",
                            "Condition-based set.",
                        ),
                        (
                            "DT96-KY01 key / retainer",
                            "Position 2; match key section, length, and retaining hardware.",
                            "One controlled kit.",
                        ),
                    ),
                    widths=(1.15, 1.75, 0.9),
                ),
                "The DT-96 family uses the position references in the sectional drawing: position 2 is the rigid motor adapter and shaft key, position 3 is the casing and impeller, position 4 is the seal housing, and position 5 is the nozzle and associated gasket boundary. Codes such as DT96-SL01, DT96-GK01, DT96-MA01, DT96-IM-198, DT96-IM-202, DT96-BR01, and DT96-KY01 are ordering families, not shipment-specific part numbers. Confirm the suffix, serial, material, bore, and measured clearance before release. Keep elastomers sealed, bearings dry, and machined parts wrapped with a compatible inhibitor.",
                _service_form(
                    (
                        (
                            "Serial / site / equipment tag",
                            "________________________________________",
                        ),
                        (
                            "Installation completion date",
                            "________________________________________",
                        ),
                        (
                            "Final alignment / torque record",
                            "________________________________________",
                        ),
                        (
                            "Commissioning record reference",
                            "________________________________________",
                        ),
                        (
                            "Open actions and owner",
                            "________________________________________",
                        ),
                        (
                            "Service manager / date",
                            "________________________________________",
                        ),
                    ),
                    title="Handover record",
                ),
                "Close-out requires the nameplate photograph, approved drawings, alignment sheet, instrument IDs, commissioning form, trip history, preservation record, spare-parts list, and signed owner handover. Keep the reference test and any production observation in the evidence file with their serial and impeller configuration; do not merge them into a generic pass statement.",
            ),
        ),
    ]


def _hlf160_pages():
    return [
        (
            "Document control, contents, and safety",
            (
                _control(
                    "HPS-OM-160",
                    "Rev B",
                    "2026-08-18",
                    "Installation and handover manual",
                    "HL-F160 electric vertical turbine fire pump",
                ),
                "HL-F160 English installation and operating manual",
                "This manual describes the HL-F160 electric vertical turbine assembly used for a dedicated fire-water installation. It covers the pump bowl, column and line shaft, discharge head, electric driver, controller interface, and field records. The approved project hydraulic calculation, foundation drawing, motor data, controller schedule, local fire-system requirements, and the supplied nameplate govern the final installation.",
                _contents(
                    (
                        (
                            "1",
                            "Identity and nameplate",
                            "Match pump, driver, bowl, and controller",
                        ),
                        (
                            "2",
                            "Hydraulic limits and evidence",
                            "Read library points correctly",
                        ),
                        (
                            "3",
                            "Receipt, storage, and rigging",
                            "Protect long shaft components",
                        ),
                        (
                            "4",
                            "Wet well, foundation, and mounting",
                            "Set elevation and plumbness",
                        ),
                        (
                            "5",
                            "Column, discharge, and electrical",
                            "Complete field interfaces",
                        ),
                        (
                            "6",
                            "Commissioning and operation",
                            "Run under a controlled sequence",
                        ),
                        ("7", "Maintenance and inspection", "Trend before dismantling"),
                        (
                            "8",
                            "Troubleshooting matrix",
                            "Investigate before changing trim",
                        ),
                        ("9", "Spares and handover", "Retain the serial record"),
                    )
                ),
                "Safety boundary: isolate the 400 V supply, prevent automatic start, close and lock hydraulic valves, and verify no pressure or stored lift remains before entering a wet well boundary or removing a guard. A vertical turbine contains suspended and rotating components; use certified site lifting equipment and a lifting plan. Do not improvise a support from the line shaft or lift the driver through the motor eye when the complete assembly weight is unknown.",
                "This manual is not a certificate, a factory test, a fire-system approval, or a declaration that a supplied unit has been commissioned. Record the exact serial and issued drawing at every handover.",
            ),
        ),
        (
            "1. Product identity and nameplate",
            (
                _hlf160_cutaway(),
                table(
                    ("Nameplate / drawing field", "Entry", "Control purpose"),
                    (
                        ("Model", "HL-F160", "Confirms product family"),
                        (
                            "Pump serial",
                            "________________",
                            "Controls bowl and shaft parts",
                        ),
                        (
                            "Driver serial / rating",
                            "________________",
                            "Controls current and start method",
                        ),
                        (
                            "Bowl stages / impeller trim",
                            "________________",
                            "Controls hydraulic selection",
                        ),
                        (
                            "Controller serial / revision",
                            "________________",
                            "Controls wiring and settings",
                        ),
                        (
                            "Discharge flange",
                            "________________",
                            "Controls header connection",
                        ),
                        (
                            "Rotation / shaft direction",
                            "________________",
                            "Controls bump check",
                        ),
                    ),
                    widths=(1.35, 1.1, 1.35),
                ),
                "Before lifting, photograph every nameplate and mark each column section, shaft section, coupling, fastener bag, and bowl stage against the packing list. Do not mix sections between a reference assembly and a supplied unit. A change in bowl count, impeller trim, shaft length, driver, or discharge head can change both the installation and the hydraulic result.",
                "The HL-F160 is configured here as an electric vertical turbine fire-pump assembly with a nominal 250 gpm at 100 psi selection point, a 22 kW driver reference, and 400 V / 50 Hz three-phase supply reference. Confirm the ordered motor, controller, frequency, starting method, and short-circuit protection on the nameplate and approved electrical schedule.",
            ),
        ),
        (
            "2. Hydraulic limits and evidence",
            (
                table(
                    ("Record", "Value", "How to use it"),
                    (
                        (
                            "Nominal selection point",
                            "250 gpm at 100 psi",
                            "Sizing reference for the HL-F160",
                        ),
                        (
                            "Driver reference",
                            "22 kW",
                            "Confirm ordered motor and starting current",
                        ),
                        (
                            "Electrical reference",
                            "400 V / 50 Hz",
                            "Confirm nameplate and site supply",
                        ),
                        (
                            "Library reading A",
                            "267 gpm at 85 psi",
                            "Reference library test point",
                        ),
                        (
                            "Library reading B",
                            "258 gpm at 100 psi",
                            "Reference library test point",
                        ),
                        (
                            "Electric 110 psi result",
                            "Not present in this manual",
                            "Do not infer a measured point",
                        ),
                        (
                            "Reference construction",
                            "Cast-iron bowls / head; stainless line shaft",
                            "Confirm ordered materials",
                        ),
                        (
                            "Pressure boundary",
                            "16 bar nominal planning reference",
                            "Check head, column, and flange plate",
                        ),
                        (
                            "Water temperature",
                            "5 to 40 C fire-water reference",
                            "Confirm project and seal limits",
                        ),
                        (
                            "Access clearance",
                            "1,000 mm around head; motor lift path above",
                            "Verify room and lift plan",
                        ),
                    ),
                    widths=(1.35, 1.2, 1.25),
                ),
                "The nominal HL-F160 selection is 250 gpm at 100 psi with a 22 kW, 400 V, 50 Hz electric reference. The library contains a 267 gpm at 85 psi reading and a 258 gpm at 100 psi reading. Those records are reference points, not a serial-specific acceptance report for the supplied unit. No measured 110 psi electric result is stated here; do not create one by interpolation, memory, or a marketing summary.",
                "Hydraulic limits include available suction submergence, vortex control, bowl and column pressure, driver current, minimum flow, discharge header pressure, water temperature, and the approved fire-system test arrangement. Confirm that the well can provide the required submergence at the lowest operating level and that the discharge head, column, and flange loads are within the issued drawing.",
                "Do not run a vertical turbine with the suction bell exposed, with a vortex drawing air into the bowl, or against an unverified closed discharge. The operating range and automatic start logic belong to the project fire-system procedure. If the operating point is outside the agreed curve, preserve readings and stop for engineering review rather than changing trim in the field.",
            ),
        ),
        (
            "3. Receipt, storage, preservation, and rigging",
            (
                table(
                    ("Item", "Receipt / storage instruction", "Record"),
                    (
                        (
                            "Crate and weather",
                            "Inspect for impact, wetting, leaning, broken bands, and missing caps before opening.",
                            "Photos",
                        ),
                        (
                            "Column sections",
                            "Keep on padded supports, capped, labelled, and protected from bending.",
                            "Section IDs",
                        ),
                        (
                            "Line shafts",
                            "Keep straight, clean, wrapped, and separated from abrasive material.",
                            "Shaft IDs",
                        ),
                        (
                            "Bowl assembly",
                            "Support on the designated cradle; do not lift from a flange or shaft.",
                            "Weight / lift",
                        ),
                        (
                            "Motor",
                            "Store dry and level; protect the shaft extension and terminal box.",
                            "Insulation log",
                        ),
                        (
                            "Preservation",
                            "Maintain inhibitor and desiccant; inspect monthly for condensation or rust.",
                            "Monthly sign-off",
                        ),
                        (
                            "Loose parts",
                            "Count couplings, keys, gaskets, bolts, screens, and instruments against the list.",
                            "Count / variance",
                        ),
                    ),
                    widths=(1.05, 2.05, 0.7),
                ),
                "Rigging requires a lift plan that distinguishes the bowl, individual column sections, line shafts, discharge head, and motor. Use the marked lifting points and tag lines. Keep each section horizontal until it is supported in the installation fixture; do not let a line shaft rest on a threaded end or use the shaft as a sling point. Confirm the lift radius, center of gravity, weather limit, exclusion zone, and communications before the first lift.",
                "During storage, keep machined faces capped and prevent water from entering the column or bowl. Inspect desiccant, shaft coating, flange protection, and coupling bags monthly. For a motor stored beyond the supplier interval, record insulation resistance only under the motor supplier's method; do not energize a damp winding. Before installation, clean preservation from fits and verify that every O-ring, key, lock washer, and gasket is present.",
            ),
        ),
        (
            "4. Wet well, foundation, and mounting",
            (
                _hlf160_wetwell_diagram(),
                table(
                    ("Installation decision", "Detail to verify", "Evidence"),
                    (
                        (
                            "Foundation",
                            "Cured, level, load-bearing, and drilled to the issued bolt pattern.",
                            "Survey / drawing",
                        ),
                        (
                            "Elevation",
                            "Suction bell, bowl, column, and discharge head match the operating level and header height.",
                            "Elevation log",
                        ),
                        (
                            "Plumbness",
                            "Centerline is vertical through foundation, well opening, and discharge head.",
                            "Plumb check",
                        ),
                        (
                            "Well condition",
                            "Clean, screened, free of debris, and safe for the planned access method.",
                            "Inspection",
                        ),
                        (
                            "Submergence",
                            "Lowest operating level keeps the bell submerged by the approved margin.",
                            "Hydraulic review",
                        ),
                        (
                            "Anchor and gasket",
                            "Use the approved grade, torque sequence, gasket, and sealing method.",
                            "Torque sheet",
                        ),
                        (
                            "Access",
                            "Reserve clearance to remove motor, head, shaft, and column sections.",
                            "Layout sign-off",
                        ),
                    ),
                    widths=(1.1, 2.0, 0.7),
                ),
                "Set the foundation against the issued outline drawing, not against this schematic. Check level in two axes, verify the well opening is concentric, and mark the equipment centerline before lowering the bowl. If a base ring or sole plate is used, shim uniformly and grout only after the elevation, plumbness, and bolt positions are accepted. A vertical pump can appear to run while being loaded by a misaligned or stressed head; the installation record must therefore include the measured centerline.",
                "The nominal/reference dimensions in the drawing are for planning conversations only. They do not define submergence, foundation thickness, bolt pitch, column length, discharge nozzle height, or minimum clearance. Those values are order-specific and belong to the approved project drawing. Do not scale the diagram or use a generic dimension to set a wet-well level.",
                "Keep the well clean through installation. Protect the suction bell from dropped tools and remove temporary screens, wood, tape, and lifting debris before the first run. Confirm that drains, overflow paths, access covers, and guarding prevent an operator from entering the wet-well hazard zone during automatic operation.",
            ),
        ),
        (
            "5. Column, discharge, and electrical",
            (
                table(
                    ("Assembly", "Installation detail", "Record"),
                    (
                        (
                            "Bowl and bell",
                            "Lower square, keep flange faces clean, and verify the bowl screen or inlet condition.",
                            "Section / torque",
                        ),
                        (
                            "Column",
                            "Join in marked order; support each section and protect the shaft from thread damage.",
                            "Length / plumb",
                        ),
                        (
                            "Line shaft",
                            "Install clean and straight; measure coupling engagement and shaft float as specified.",
                            "Shaft check",
                        ),
                        (
                            "Discharge head",
                            "Lower without side load; align the outlet to the header and verify access for seal service.",
                            "Flange / level",
                        ),
                        (
                            "Motor coupling",
                            "Set the ordered axial gap and lock the coupling; record rotation direction.",
                            "Coupling sheet",
                        ),
                        (
                            "Electrical",
                            "Terminate motor, earth, controller, sensing, and remote points to the issued schedule.",
                            "Electrician sign",
                        ),
                    ),
                    widths=(0.95, 2.2, 0.65),
                ),
                "Assemble the column from the bowl upward with the designated lifting fixture. Keep every shaft coupling clean; a burr or dropped washer can create end float, heat, and vibration after startup. Measure the assembled shaft length, record each joint, and check that the column remains plumb as sections are added. Do not use the discharge header to pull the head into alignment.",
                "Connect the discharge pipe only after the head is supported and the outlet orientation is accepted. Provide independent pipe supports, flexible allowance where specified, a check arrangement, drain path, and test connection. The pump must not carry the header weight. After the pipe is supported, repeat the centerline and coupling checks because connection loads can move a vertical assembly.",
                "The motor and controller are a configured set. Verify 400 V / 50 Hz only against the ordered nameplate, phase sequence, earth continuity, insulation, protection settings, remote start permissive, alarm contacts, and loss-of-power supervision. The controller's terminal schedule controls the field wires; do not infer a terminal by label from another model.",
            ),
        ),
        (
            "6. Commissioning and controlled operation",
            (
                table(
                    ("Step", "Action", "Required record"),
                    (
                        (
                            "1",
                            "Confirm serials, trim, bowl count, motor, controller, valves, guards, well level, and instruments.",
                            "Configuration",
                        ),
                        (
                            "2",
                            "Check suction submergence, clean the well, vent as required, and confirm the discharge path.",
                            "Hydraulic state",
                        ),
                        (
                            "3",
                            "Check motor insulation, earth, phase sequence, rotation, protective settings, and remote inhibits.",
                            "Electrical sheet",
                        ),
                        (
                            "4",
                            "Use the approved manual or automatic start method; keep personnel clear of rotating and wet-well hazards.",
                            "Start command",
                        ),
                        (
                            "5",
                            "Observe discharge pressure, flow, current, vibration, bearing temperature, seal leakage, and sound.",
                            "Time / readings",
                        ),
                        (
                            "6",
                            "Record the point with units and instrument IDs; do not label a library reading as a site result.",
                            "Witness form",
                        ),
                        (
                            "7",
                            "Stop only by the approved fire-system procedure; verify run-down and alarm reset behavior.",
                            "Stop / reset",
                        ),
                    ),
                    widths=(0.45, 2.2, 1.15),
                ),
                _service_form(
                    (
                        (
                            "Pump / motor / controller serials",
                            "________________________________________",
                        ),
                        (
                            "Water level / submergence",
                            "________________________________________",
                        ),
                        (
                            "Pressure / flow / instrument IDs",
                            "________________________________________",
                        ),
                        (
                            "Current L1 / L2 / L3",
                            "________________________________________",
                        ),
                        (
                            "Vibration / temperature",
                            "________________________________________",
                        ),
                        (
                            "Start mode / stop mode",
                            "________________________________________",
                        ),
                        (
                            "Alarm and remote status checks",
                            "________________________________________",
                        ),
                        (
                            "Witness / date / open action",
                            "________________________________________",
                        ),
                    )
                ),
                "For context only, the library records 267 gpm at 85 psi and 258 gpm at 100 psi. Neither value is a measured result for a supplied HL-F160 unit unless the equipment serial, configuration, liquid, instruments, and witness record match. This manual contains no measured 110 psi electric result. Preserve raw readings when the target is not reached.",
                "During operation, watch for vortexing, air ingestion, pressure oscillation, column or head vibration, seal leakage, bearing heat, current imbalance, and unexpected starts. Automatic operation must remain under the approved fire-system sequence. Never defeat an interlock, bypass a trip, or force an automatic start for convenience.",
            ),
        ),
        (
            "7. Maintenance and inspection",
            (
                table(
                    ("Interval", "Inspection", "Action"),
                    (
                        (
                            "Each start",
                            "Well level, suction condition, discharge response, alarms, and unusual sound.",
                            "Stop for unsafe condition.",
                        ),
                        (
                            "Each weekly test",
                            "Current, pressure, flow, vibration, bearing temperature, seal, and run time.",
                            "Trend and sign.",
                        ),
                        (
                            "Monthly",
                            "Motor and controller enclosure, coupling guard, bolts, drain path, and access protection.",
                            "Qualified inspection.",
                        ),
                        (
                            "Quarterly",
                            "Shaft/coupling trend, plumbness, pipe support, screen condition, and instrument status.",
                            "Plan corrective work.",
                        ),
                        (
                            "Annual",
                            "Full fire-system test, protection review, alignment, and spare-parts condition.",
                            "Project owner approval.",
                        ),
                        (
                            "After trip",
                            "Trip code, water level, valves, current, pressure, vibration, and restart cause.",
                            "Lock out until review.",
                        ),
                    ),
                    widths=(0.8, 2.0, 1.0),
                ),
                "Keep a trend, not just a tick mark. A gradual rise in current, vibration, bearing temperature, or start time can identify a blocked screen, worn bowl, misaligned shaft, water-level change, pipe strain, or electrical problem before the pump fails to start. The operator may observe and record; dismantling, coupling work, motor opening, and wet-well entry require the responsible qualified team.",
                "Before service, prevent automatic start, isolate the controller and motor, close and lock hydraulic valves, drain pressure, and confirm the well is safe. Support the motor and head before loosening the coupling. When lifting a column or shaft, use the fixture specified for that section. Protect each removed shaft from bending and cap every open passage.",
                "After reassembly, check shaft float, coupling gap, guard, rotation, earth continuity, protection settings, seal condition, and a witnessed run. Replace damaged gaskets, keys, locking devices, and fasteners according to the ordered parts schedule. Record final torque and the serial of every replacement part.",
            ),
        ),
        (
            "8. Troubleshooting matrix",
            (
                table(
                    ("Observation", "Likely checks", "Safe disposition"),
                    (
                        (
                            "Pump does not start",
                            "Supply, controller permissive, water level, automatic inhibit, phase loss, and protection code.",
                            "Keep out of service until cause is clear.",
                        ),
                        (
                            "Low pressure / flow",
                            "Submergence, vortex, bowl screen, rotation, valve state, air, trim, and instrument validity.",
                            "Capture readings before changing trim.",
                        ),
                        (
                            "Pressure oscillates",
                            "Air ingestion, low water level, unstable valve, check valve action, and instrument location.",
                            "Use approved operating window.",
                        ),
                        (
                            "High current",
                            "Voltage, phase balance, hydraulic load, bearing drag, shaft alignment, and driver settings.",
                            "Stop before overload trip.",
                        ),
                        (
                            "Column vibration",
                            "Plumbness, shaft coupling, bowl wear, pipe load, foundation, and loose fasteners.",
                            "Isolate before access.",
                        ),
                        (
                            "Seal leakage",
                            "Seal arrangement, flush, shaft sleeve, pressure, and installation orientation.",
                            "Isolate and drain first.",
                        ),
                        (
                            "Unexpected auto start",
                            "Remote command, pressure logic, reset state, and alarm history.",
                            "Use lockout and review logic.",
                        ),
                    ),
                    widths=(1.0, 2.0, 0.8),
                ),
                "Do not interpret a low pressure result by comparing it to a library point from a different bowl, trim, well level, or instrument. Write down water level, suction condition, pressure, flow, current, vibration, temperature, command source, and alarm state. The first corrective step is often to restore a safe and known configuration, not to adjust the controller.",
                _service_form(
                    (
                        (
                            "Fault / command source / date",
                            "________________________________________",
                        ),
                        (
                            "Configuration and readings",
                            "________________________________________",
                        ),
                        ("Cause evidence", "________________________________________"),
                        (
                            "Corrective action / parts",
                            "________________________________________",
                        ),
                        (
                            "Retest / witness / disposition",
                            "________________________________________",
                        ),
                    ),
                    title="Fault investigation record",
                ),
            ),
        ),
        (
            "9. Spare-parts schedule and handover",
            (
                table(
                    ("Part family", "Identification required", "Planning stock"),
                    (
                        (
                            "HLF160-BW01 wear set",
                            "Position 4; match bowl stage, material, and measured clearance.",
                            "One set per approved stage.",
                        ),
                        (
                            "HLF160-SH01 shaft coupling",
                            "Position 3; match shaft diameter, key, thread, length, and joint position.",
                            "One controlled set per joint.",
                        ),
                        (
                            "HLF160-GD01 guide set",
                            "Position 3; column position, guide material, and wear measurement control suffix.",
                            "Condition-based stock.",
                        ),
                        (
                            "HLF160-SL01 head seal",
                            "Position 2; match sleeve, liquid, temperature, and seal code.",
                            "One complete set.",
                        ),
                        (
                            "HLF160-GK01 gasket kit",
                            "Positions 2-5; match joint location, O-ring material, and temperature.",
                            "One installation set.",
                        ),
                        (
                            "HLF160-BL01 bell screen",
                            "Position 5; match inlet geometry and ordered screen material.",
                            "One spare if fitted.",
                        ),
                        (
                            "HLF160-EC01 motor/controller kit",
                            "Position 1; match motor nameplate, panel revision, contactor, relay, and setting file.",
                            "Project-specific list.",
                        ),
                    ),
                    widths=(1.15, 1.8, 0.85),
                ),
                "The HL-F160 family uses the numbered drawing positions: position 1 is the electric driver, position 2 is the discharge head, position 3 is the line-shaft and column assembly, position 4 is the bowl stages, and position 5 is the suction bell. Codes such as HLF160-BW01, HLF160-SH01, HLF160-GD01, HLF160-SL01, HLF160-GK01, HLF160-BL01, and HLF160-EC01 are ordering families, not shipment-specific part numbers. Quote the pump serial, bowl count, shaft and column position, impeller trim, discharge head, seal arrangement, driver, controller revision, and marked part number before release. Store elastomers sealed, shafts straight and wrapped, bearings dry, and electronic parts in the temperature and humidity range stated by their supplier.",
                _service_form(
                    (
                        (
                            "Pump / motor / controller serials",
                            "________________________________________",
                        ),
                        (
                            "Foundation and plumbness record",
                            "________________________________________",
                        ),
                        (
                            "Shaft / coupling / torque record",
                            "________________________________________",
                        ),
                        (
                            "Commissioning and fire-system test",
                            "________________________________________",
                        ),
                        (
                            "Open actions / responsible owner",
                            "________________________________________",
                        ),
                        (
                            "Handover signature / date",
                            "________________________________________",
                        ),
                    ),
                    title="HL-F160 handover record",
                ),
                "The equipment file should retain the nameplate photographs, approved outline and piping drawings, lift plan, foundation survey, shaft and coupling measurements, motor and controller settings, instrument IDs, commissioning form, test trend, alarm history, and spare-parts record. A reference value remains a reference after handover; it is never converted into an unqualified acceptance statement.",
            ),
        ),
    ]


def _hlc90_pages():
    return [
        (
            "Document control, contents, and electrical safety",
            (
                _control(
                    "HPS-C90-M-EN",
                    "Rev A",
                    "2026-11-18",
                    "English operating manual",
                    "HL-C90 electric fire-pump controller",
                ),
                "This manual describes the HL-C90 control panel configured for a connected electric motor and a 400 V / 50 Hz supply. It explains cabinet installation, terminal functions, start and stop logic, alarm contacts, commissioning checks, loss-of-power behavior, and service records. The approved wiring diagram, motor nameplate, project fire-system sequence, protective-device schedule, and local electrical requirements govern the final installation.",
                _contents(
                    (
                        (
                            "1",
                            "Panel identity and limits",
                            "Match configuration before wiring",
                        ),
                        (
                            "2",
                            "Receipt, environment, and mounting",
                            "Protect enclosure and access",
                        ),
                        (
                            "3",
                            "One-line and field connections",
                            "Understand power and signals",
                        ),
                        (
                            "4",
                            "Terminal schedule and contacts",
                            "Wire COM/NO/NC correctly",
                        ),
                        (
                            "5",
                            "Start, stop, alarm, and settings",
                            "Test the logic safely",
                        ),
                        ("6", "Commissioning and operation", "Record each function"),
                        (
                            "7",
                            "Operation, maintenance, and settings control",
                            "Preserve settings and evidence",
                        ),
                        ("8", "Troubleshooting matrix", "Investigate before resetting"),
                        ("9", "Spares and service handover", "Close the panel record"),
                    )
                ),
                "Electrical safety boundary: a qualified electrician must isolate all incoming and stored energy, lock the disconnect, prove dead at the work point, and control any remote or automatic start command before opening the enclosure. The panel may have more than one source, including the motor circuit, control supply, external sensing circuit, and loss-of-power input. A dark display is not proof of isolation.",
                "This manual does not claim a certification, a field approval, a factory test, or a commissioned shipped unit. Record the exact cabinet nameplate, connected motor, wiring revision, and measured result for every installation.",
            ),
        ),
        (
            "1. Panel identity and limits",
            (
                _controller_mounting_diagram(),
                table(
                    ("Nameplate / setting", "Required entry", "Control purpose"),
                    (
                        ("Controller model", "HL-C90", "Confirms panel family"),
                        (
                            "Controller serial / revision",
                            "________________",
                            "Controls wiring and service",
                        ),
                        (
                            "Connected motor",
                            "________________ kW / A",
                            "Controls starter and protection",
                        ),
                        (
                            "Supply",
                            "400 V / 50 Hz / ______ phase",
                            "Confirm against field source",
                        ),
                        (
                            "Enclosure / location",
                            "________________",
                            "Controls environment and access",
                        ),
                        (
                            "Pressure / start input",
                            "________________",
                            "Controls automatic command",
                        ),
                        (
                            "Approved wiring revision",
                            "________________",
                            "Controls terminals",
                        ),
                        (
                            "Reference enclosure",
                            "Powder-coated steel; 600 x 900 x 300 mm nominal",
                            "Confirm ordered enclosure",
                        ),
                        (
                            "Reference environment",
                            "5 to 40 C; indoor dry installation",
                            "Confirm site conditions",
                        ),
                        (
                            "Reference clearance",
                            "800 mm front working zone; 150 mm side ventilation",
                            "Verify local rules",
                        ),
                    ),
                    widths=(1.35, 1.1, 1.35),
                ),
                "The HL-C90 is shown here with a connected electric motor and a 400 V / 50 Hz reference supply. Motor full-load current, starting method, overload setting, short-circuit protection, enclosure arrangement, and sensing devices remain project-specific. Do not set a motor protection value from the nominal controller family or from another pump's nameplate.",
                "The reference envelope drawing shows a cabinet approximately 600 mm wide, 900 mm high, and 300 mm deep. These dimensions are nominal planning references only, not fabrication or approval dimensions. Use the supplied outline drawing to place anchors, cable glands, clearances, door swing, heat dissipation, and service access.",
                "Keep current-carrying parts above the site flood level, protect the panel from pump leakage and spray, and reserve working space required by the project electrical rules. Do not mount the enclosure on vibrating pipework or where a door cannot open fully. The panel must remain visible and accessible to the operator while protected from unauthorized adjustment.",
            ),
        ),
        (
            "2. Receipt, storage, environment, and mounting",
            (
                table(
                    ("Stage", "Instruction", "Record"),
                    (
                        (
                            "Receipt",
                            "Inspect cabinet, door, hinge, gasket, window, gland plate, terminal labels, and shock damage.",
                            "Photos / variance",
                        ),
                        (
                            "Storage",
                            "Keep upright, dry, clean, and protected from condensation, dust, and impact.",
                            "Location / date",
                        ),
                        (
                            "Environment",
                            "Confirm ambient, humidity, altitude, pollution, water, and heat conditions against the ordered enclosure.",
                            "Survey",
                        ),
                        (
                            "Mounting",
                            "Use all specified brackets or feet on a rigid, level, non-combustible support.",
                            "Anchor record",
                        ),
                        (
                            "Cable entry",
                            "Use the approved gland zone and preserve the enclosure sealing method.",
                            "Gland list",
                        ),
                        (
                            "Clearance",
                            "Maintain door swing, front access, heat dissipation, and safe isolation space.",
                            "Walkdown",
                        ),
                        (
                            "Internal check",
                            "Remove packing, verify no loose hardware, and inspect terminal torque before wiring.",
                            "Initials",
                        ),
                    ),
                    widths=(0.9, 2.2, 0.7),
                ),
                "Move the panel upright with the marked handling points and a lift suitable for its center of gravity. Do not drag it by a door, handle, conduit, cable, or pressure connection. If condensation has formed, keep the cabinet isolated and allow the qualified team to assess and dry it using the component supplier's method before any insulation or energization check.",
                "Mount the enclosure without twisting it. Mark the lower and upper anchor centers from the issued drawing, drill the support, install approved hardware, shim only as designed, and confirm the rear is flat enough that the door gasket seals uniformly. Check that the door opens freely, the latches operate, and the panel remains stable when cables are dressed.",
                "Cable routes must separate incoming power, motor conductors, low-voltage signals, and remote contacts according to the approved wiring schedule. Use strain relief and glands that suit the enclosure. Do not share a gland or route a field wire across a live terminal barrier unless the drawing explicitly allows it. Retain spare gland openings with the specified blanking method.",
            ),
        ),
        (
            "3. One-line and field connections",
            (
                _controller_one_line(),
                table(
                    ("Interface", "Function", "Field action"),
                    (
                        (
                            "Incoming power",
                            "400 V / 50 Hz reference supply to disconnect and starter.",
                            "Verify source, phase sequence, protection, and earth.",
                        ),
                        (
                            "Motor circuit",
                            "Starter or switching path to the configured electric motor.",
                            "Match motor nameplate and cable schedule.",
                        ),
                        (
                            "Pressure logic",
                            "Pressure input and configured threshold initiate an automatic start sequence.",
                            "Use approved sensor and setpoint.",
                        ),
                        (
                            "Remote start / permissive",
                            "External command or permissive input to control logic.",
                            "Confirm dry-contact convention and fail state.",
                        ),
                        (
                            "Common alarm",
                            "Isolated changeover contact for external monitoring.",
                            "Use TB4 schedule; external circuit supplies sensing voltage.",
                        ),
                        (
                            "Loss of power",
                            "Separate input used to report controller supply loss.",
                            "Wire and test independently of TB4.",
                        ),
                    ),
                    widths=(1.05, 1.8, 0.95),
                ),
                "The one-line diagram separates motor power from control and monitoring signals. A start command may come from the local control, pressure logic, remote input, or an approved fire-system sequence. The panel must resolve permissives, trips, and reset state before energizing the motor. A stop command must follow the project sequence; do not make an automatic stop assumption from this generic manual.",
                "The common alarm relay is an interface, not a power supply. The external monitoring circuit supplies its own sensing voltage, selects the approved normally-open or normally-closed convention, and stays within the stated contact limit. Loss-of-power supervision is a separate input and must be tested as a separate function. Do not assume a healthy relay contact proves that controller supply, motor supply, and the remote circuit are all healthy.",
            ),
        ),
        (
            "4. Terminal schedule and dry-contact circuit",
            (
                _controller_contact_diagram(),
                table(
                    ("Terminal", "Function", "Normal / alarm behavior"),
                    (
                        (
                            "TB4.01",
                            "Common alarm relay COM",
                            "Common contact; no sourced voltage",
                        ),
                        (
                            "TB4.02",
                            "Common alarm relay NO",
                            "Open in healthy state; closes on common alarm when selected",
                        ),
                        (
                            "TB4.03",
                            "Common alarm relay NC",
                            "Closed in healthy state; opens on common alarm when selected",
                        ),
                        (
                            "TB4 rating",
                            "1 A at 24 V DC resistive",
                            "Dry contact; no sourced voltage",
                        ),
                        (
                            "TB3.01 / TB3.02",
                            "Remote run or status reference",
                            "Use the approved project schedule",
                        ),
                        (
                            "TB3.03 / TB3.04",
                            "Remote start / permissive reference",
                            "Use the approved project schedule",
                        ),
                        (
                            "TB1",
                            "Incoming power reference",
                            "Verify phase, torque, and protective device",
                        ),
                        ("PE bar", "Protective earth", "Continuity and torque record"),
                    ),
                    widths=(1.05, 1.7, 1.05),
                ),
                "Terminal pair TB4.01 and TB4.02 provides a volt-free common alarm output.",
                "TB4.01 is COM, TB4.02 is NO, and TB4.03 is NC. The changeover contact is rated at a maximum of 1 A at 24 V DC resistive and is a dry contact: the panel does not source voltage on these terminals. The building-management or fire-system input supplies its own sensing voltage and must be protected and wired to the approved input logic.",
                "A common alarm may include a controller trip, open permissive, pressure-sensing fault, motor protection event, or another configured condition. The exact cause must be read at the panel or event record. Do not treat COM-NO continuity alone as proof of a particular alarm, and do not bridge TB4 to force a run or clear a fault.",
                "Loss-of-power supervision is a separate input. Test it by the approved isolation method with the motor safe and the remote monitoring party present. The TB4 relay alone must not be assumed to report every loss of controller supply or every open field conductor.",
            ),
        ),
        (
            "5. Start, stop, alarm logic, and settings",
            (
                table(
                    ("Condition", "Controller response", "Setting / evidence"),
                    (
                        (
                            "Healthy standby",
                            "Supply present, no trip, permissive ready, motor stopped.",
                            "Record display and status.",
                        ),
                        (
                            "Pressure below threshold",
                            "Automatic start request after configured filtering or delay.",
                            "Pressure input / threshold.",
                        ),
                        (
                            "Local manual start",
                            "Operator command starts motor when permitted.",
                            "Key / selector test.",
                        ),
                        (
                            "Remote start",
                            "Approved external command requests start when permissive is valid.",
                            "TB3 mapping and witness.",
                        ),
                        (
                            "Stop request",
                            "Stops only under the configured and approved stop sequence.",
                            "Mode / timer / authority.",
                        ),
                        (
                            "Trip or alarm",
                            "Motor command is inhibited or removed according to protection logic; common alarm may change state.",
                            "Code, time, reset state.",
                        ),
                        (
                            "Power loss",
                            "Controller de-energizes; separate loss-of-power input reports the condition if wired.",
                            "Isolation test.",
                        ),
                        (
                            "Power return",
                            "Panel reinitializes according to the configured restart policy; no automatic restart is assumed here.",
                            "Return test and approval.",
                        ),
                    ),
                    widths=(1.15, 1.8, 0.85),
                ),
                "Settings are part of the equipment configuration. Record motor full-load current, overload or electronic protection value, start mode, pressure threshold, delay, stop rule, remote permissive polarity, alarm reset behavior, and loss-of-power restart policy. A setting change requires the responsible owner, reason, old value, new value, date, and a functional retest.",
                "The HL-C90 manual does not prescribe a universal pressure threshold or automatic stop timer because those values belong to the approved fire-system design. The operator must know which source has authority in each mode, whether a stop is permitted, how a latched alarm is reset, and what evidence is retained after a test.",
                "Never use a jumper as a permanent permissive, bypass, alarm mask, or start command. For a test, use the documented test point, isolate the motor when required, inform the monitoring party, record the contact state before and after the test, and restore every wire and setting to the approved normal state.",
            ),
        ),
        (
            "6. Commissioning and operating checks",
            (
                table(
                    ("Order", "Test", "Record"),
                    (
                        (
                            "1",
                            "Match panel, motor, pump, wiring revision, and setting sheet to the project record.",
                            "Serials / revision",
                        ),
                        (
                            "2",
                            "Confirm earth continuity, insulation, phase sequence, glands, torque, and enclosure seal.",
                            "Electrician sheet",
                        ),
                        (
                            "3",
                            "Energize control supply with motor safe; verify display, healthy state, and input indications.",
                            "Initial state",
                        ),
                        (
                            "4",
                            "Test local start and stop under the approved safe condition; verify rotation only as authorized.",
                            "Local result",
                        ),
                        (
                            "5",
                            "Test remote start / permissive and remote run status with the integrator.",
                            "Remote result",
                        ),
                        (
                            "6",
                            "Initiate each permitted alarm; record code, TB4 state, BMS response, and reset behavior.",
                            "Alarm matrix",
                        ),
                        (
                            "7",
                            "Test loss of controller supply at the separate input and document power-return behavior.",
                            "Power-loss result",
                        ),
                        (
                            "8",
                            "Restore the approved standby state, remove test jumpers, and sign the handover.",
                            "Final state",
                        ),
                    ),
                    widths=(0.45, 2.2, 1.15),
                ),
                _service_form(
                    (
                        (
                            "Panel / motor / pump serials",
                            "________________________________________",
                        ),
                        (
                            "Supply / phase / earth result",
                            "________________________________________",
                        ),
                        (
                            "Motor setting / start mode",
                            "________________________________________",
                        ),
                        (
                            "Local start / stop",
                            "________________________________________",
                        ),
                        (
                            "Remote command / status",
                            "________________________________________",
                        ),
                        (
                            "TB4 COM-NO / COM-NC test",
                            "________________________________________",
                        ),
                        (
                            "Loss-of-power and return",
                            "________________________________________",
                        ),
                        (
                            "Witness / date / open action",
                            "________________________________________",
                        ),
                    ),
                    title="HL-C90 commissioning record",
                ),
                "Commissioning proves the configured functions for the identified panel and motor only. It does not establish that an unrecorded alarm, a different connected motor, or a future setting change will behave the same way. Keep meter IDs, continuity values, insulation results, event codes, contact states, and witness names with the panel record.",
            ),
        ),
        (
            "7. Operation, maintenance, and settings control",
            (
                table(
                    ("Interval", "Inspect / test", "Action"),
                    (
                        (
                            "Each operator round",
                            "Display, healthy indication, selector position, door, heat, noise, and alarm state.",
                            "Log abnormal change.",
                        ),
                        (
                            "Scheduled test",
                            "Local and remote command, status, alarm contacts, pressure input, and event time.",
                            "Use approved test plan.",
                        ),
                        (
                            "Monthly",
                            "Glands, earth bond, labels, terminal torque sample, enclosure seal, and ventilation.",
                            "Qualified inspection.",
                        ),
                        (
                            "After trip",
                            "Event code, inputs, supply, motor condition, and reset authority.",
                            "Do not repeatedly reset.",
                        ),
                        (
                            "After change",
                            "Compare settings, wiring revision, and function test to previous record.",
                            "Update configuration file.",
                        ),
                        (
                            "Annual review",
                            "Protection, contact loading, loss-of-power path, and spare relay/fuse condition.",
                            "Owner approval.",
                        ),
                    ),
                    widths=(0.9, 2.15, 0.75),
                ),
                "Keep the door closed except during controlled service, and keep the enclosure clean and dry. Do not use compressed air that drives dust into relays or terminals. Inspect for heat discoloration, loose conductors, damaged ferrules, moisture, corrosion, label loss, and cable movement. Any sign of overheating or arcing requires isolation and qualified investigation.",
                "Back up the settings before a change and retain the old and new values. A replacement controller or relay must match the connected motor, panel revision, coil voltage, contact rating, and terminal arrangement. Do not assume a component with the same external shape has the same contact logic or insulation performance.",
                "After service, verify terminal barriers, covers, earth bonds, glands, door seal, selector mode, alarm reset, local and remote commands, and the final loss-of-power state. If the panel will be stored, keep it isolated, upright, dry, sealed, and inspected for condensation before return to service.",
            ),
        ),
        (
            "8. Troubleshooting matrix",
            (
                table(
                    ("Observation", "First checks", "Safe disposition"),
                    (
                        (
                            "Display dark",
                            "Incoming supply, disconnect, control fuse, separate source, and loss-of-power input.",
                            "Isolate before opening; do not assume dead.",
                        ),
                        (
                            "Motor will not start",
                            "Mode, pressure input, permissive, trip code, phase, motor circuit, and remote inhibit.",
                            "Record code before reset.",
                        ),
                        (
                            "Unexpected start",
                            "Command source, pressure threshold, remote input, restart policy, and event time.",
                            "Use approved inhibit and investigate.",
                        ),
                        (
                            "Common alarm active",
                            "Panel event, permissive, protection, contact wiring, and BMS convention.",
                            "Keep pump status under owner control.",
                        ),
                        (
                            "BMS shows no alarm",
                            "External sensing voltage, TB4 wire, COM/NO/NC choice, continuity, and input mapping.",
                            "Power isolated for continuity check.",
                        ),
                        (
                            "Alarm returns after reset",
                            "Underlying process or field condition, stale input, open wire, and reset authority.",
                            "Do not mask the condition.",
                        ),
                        (
                            "Loss of power not reported",
                            "Separate input, external supply, cable, monitoring logic, and test method.",
                            "Do not infer from TB4 state.",
                        ),
                    ),
                    widths=(1.05, 2.0, 0.75),
                ),
                "Troubleshoot from the event record outward. Write down supply state, mode, input states, display code, motor current, contact state, remote message, and time. If the panel is healthy but the motor does not start, check the permissive and motor circuit without bypassing either. If the BMS display disagrees with the panel, check the external sensing voltage and the approved contact convention before changing the panel.",
                _service_form(
                    (
                        (
                            "Event / time / operating mode",
                            "________________________________________",
                        ),
                        (
                            "Panel inputs / code / settings",
                            "________________________________________",
                        ),
                        (
                            "TB4 and loss-of-power states",
                            "________________________________________",
                        ),
                        (
                            "External circuit / BMS evidence",
                            "________________________________________",
                        ),
                        (
                            "Corrective action / retest",
                            "________________________________________",
                        ),
                    ),
                    title="Controller fault investigation",
                ),
            ),
        ),
        (
            "9. Spare-parts schedule and service handover",
            (
                table(
                    ("Part family", "Match before order", "Planning stock"),
                    (
                        (
                            "HLC90-FS01 fuse kit",
                            "Panel revision, voltage, current, interrupt rating, and holder at TB1.",
                            "One approved set.",
                        ),
                        (
                            "HLC90-RY04 alarm relay",
                            "TB4 relay coil, contact arrangement, contact rating, and terminal base.",
                            "One project-specific spare.",
                        ),
                        (
                            "HLC90-PI01 pressure input",
                            "Range, connection, signal type, and configured threshold.",
                            "One only after design review.",
                        ),
                        (
                            "HLC90-KP01 display / keypad",
                            "Panel revision, firmware or setting compatibility, and connector.",
                            "One controlled replacement.",
                        ),
                        (
                            "HLC90-GS01 door / gland kit",
                            "Enclosure geometry and environmental requirement at positions 2 and 4.",
                            "One service kit.",
                        ),
                        (
                            "HLC90-TM01 terminal marker kit",
                            "TB revision, wire numbering, and COM/NO/NC labels.",
                            "Small controlled kit.",
                        ),
                    ),
                    widths=(1.15, 1.85, 0.8),
                ),
                "The HL-C90 family uses the cabinet reference positions: position 1 is the upper mounting bracket, position 2 is the cable-gland zone, position 3 is the terminal field including TB4, and position 4 is the lower mounting bracket. Codes such as HLC90-FS01, HLC90-RY04, HLC90-PI01, HLC90-KP01, HLC90-GS01, and HLC90-TM01 are ordering families, not shipment-specific part numbers. Quote the panel serial, revision, connected motor nameplate, approved wiring revision, component marking, and setting file before ordering. Store electronic parts in their specified environment and keep relay contacts, terminal screws, and gaskets protected from contamination.",
                _service_form(
                    (
                        (
                            "Panel / motor / pump serials",
                            "________________________________________",
                        ),
                        (
                            "Outline / wiring revision",
                            "________________________________________",
                        ),
                        (
                            "Settings backup and checksum",
                            "________________________________________",
                        ),
                        (
                            "Commissioning / alarm matrix",
                            "________________________________________",
                        ),
                        (
                            "Open action / responsible owner",
                            "________________________________________",
                        ),
                        (
                            "Handover signature / date",
                            "________________________________________",
                        ),
                    ),
                    title="HL-C90 handover record",
                ),
                "The final panel file should include nameplate photographs, outline and wiring drawings, motor data, protection settings, terminal schedule, contact test, loss-of-power test, event records, remote integrator sign-off, spare-parts list, and the signed owner handover. Keep the dry-contact limitation visible to anyone connecting a new monitoring system.",
            ),
        ),
    ]


def dt96_manual_pages():
    """Return the original DT-96 manual as renderer-compatible section tuples."""

    return _dt96_pages()


def hlf160_manual_pages():
    """Return the original HL-F160 manual as renderer-compatible section tuples."""

    return _hlf160_pages()


def controller_manual_pages():
    """Return the original HL-C90 controller manual as section tuples."""

    return _hlc90_pages()


__all__ = [
    "controller_manual_pages",
    "dt96_manual_pages",
    "general_arrangement",
    "hlf160_manual_pages",
]
