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


def test_extracted_catalog_table_keeps_second_product_and_optional_lot():
    pdf = _text_pdf([
        "Equipment schedule", "Line", "Model", "Quantity", "Description",
        "1", "HL-F160", "2", "Main pumps", "2", "HL-J25", "2 sets", "Jockey pumps",
        "3", "HL-J25 spare seals", "4", "Optional seal kits",
        "Performance note", "HL-F160", "250", "gpm at rated pressure",
    ])
    rows = parse_purchase_lines(parse_enquiry_pdf(pdf))
    assert [(row["model"], row["quantity"]) for row in rows] == [
        ("HL-F160", 2), ("HL-J25", 2), ("HL-J25 spare seals", 4),
    ]
    assert rows[1]["quote"] == "2\nHL-J25\n2 sets\nJockey pumps"


def test_three_column_german_and_hong_kong_purchase_tables():
    german = _text_pdf(["Position", "Menge", "Lieferumfang", "DT-96", "2", "Pumpen"])
    hk = _text_pdf(["Item", "Model", "Quantity", "Electric fire pump", "HL-F160", "2 sets"])
    assert parse_purchase_lines(parse_enquiry_pdf(german))[0]["model"] == "DT-96"
    assert parse_purchase_lines(parse_enquiry_pdf(hk))[0]["quantity"] == 2
