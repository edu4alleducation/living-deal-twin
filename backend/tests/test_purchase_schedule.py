from app.services.documents import parse_enquiry_pdf
from app.services.purchase_schedule import parse_purchase_lines
from tests.test_feishu import _text_pdf


def test_purchase_rows_keep_exact_models_quantities_and_source():
    pdf = _text_pdf(
        [
            "Line 1 | BX-82 | Quantity: 12 units | Pump assembly",
            "Line 2 | BX-82D | Qty: 3 sets | Diesel assembly",
            "Please supply 4 units of CT-34 controller.",
            "Tooling for BX-82 remains in stock. Bench record: 55 units pressure.",
            "Line 3 | CT-35 | Quantity: 0 units | Not purchased",
        ]
    )
    rows = parse_purchase_lines(parse_enquiry_pdf(pdf))
    assert [(row["model"], row["quantity"], row["unit"]) for row in rows] == [
        ("BX-82", 12, "units"),
        ("BX-82D", 3, "sets"),
        ("CT-34", 4, "units"),
    ]
    assert rows[1]["page_index"] == 0
    assert rows[1]["quote"] == "Line 2 | BX-82D | Qty: 3 sets | Diesel assembly"
