"""Apply a scoped fictional buyer-account record inside the simulation workspace."""

from app.db.models import Company, Opportunity, Product, SourceSnapshot, Workspace, utc_now
from app.errors import APIError
from app.integrations.due_diligence import market_key, name_key
from app.services.findings import replace_finding
from app.services.mutations import lock_deal

BUYER_VERIFICATION = "SIMULATED BUYER VERIFICATION"


def review_buyer_record(db, actor, twin, data, filename, parsed):
    from app.integrations.feishu_documents import _current_findings, _pdf, _record_event

    def scope_error():
        return APIError(422, "simulation_buyer_scope", "演练买方资料与当前询盘范围不符。")

    twin = lock_deal(db, actor, twin.id)
    workspace = db.get(Workspace, twin.workspace_id)
    opportunity = db.get(Opportunity, twin.opportunity_id) if twin.opportunity_id else None
    product = db.get(Product, twin.product_id) if twin.product_id else None
    company = (
        db.get(Company, twin.manufacturer_company_id) if twin.manufacturer_company_id else None
    )
    source = (
        db.get(SourceSnapshot, opportunity.source_snapshot_id)
        if opportunity and opportunity.source_snapshot_id
        else None
    )
    if not (
        actor.role == "owner"
        and workspace
        and "(synthetic)" in workspace.name.casefold()
        and product
        and product.attributes_json.get("feishu_simulation") is True
        and company
        and source
        and source.provenance == "synthetic"
        and not parsed.incomplete_pages
    ):
        raise scope_error()

    fields = {}
    for line in (parsed.passage or "").splitlines():
        key, separator, value = line.partition(": ")
        if separator and value.strip():
            fields.setdefault(key, []).append(value.strip())
    expected = (
        ("Buyer", opportunity.buyer_label, name_key),
        ("Destination", opportunity.market, market_key),
        ("Manufacturer", company.legal_name, name_key),
        ("Model", product.sku, str.casefold),
    )
    for key, value, normalize in expected:
        values = fields.get(key, [])
        if not value or len(values) != 1 or normalize(values[0]) != normalize(value):
            raise scope_error()
    records = fields.get("Internal buyer record", [])
    old = _current_findings(db, twin).get("counterparty_identity")
    if len(records) != 1 or old is None:
        raise scope_error()

    quote = f"Internal buyer record: {records[0]}"
    explanation = f"演练买方资料已核对：{opportunity.buyer_label} · {records[0]}。"
    item = _pdf(
        db,
        twin,
        data,
        filename,
        parsed,
        quote=quote,
        summary=explanation,
        source_system="simulation_buyer_record",
        provenance="synthetic",
    )
    twin.revision += 1
    twin.updated_at = utc_now()
    finding = replace_finding(
        db,
        twin,
        old,
        status="met",
        explanation=explanation,
        added_evidence=(item.id, "supports"),
    )
    _record_event(
        db,
        twin,
        actor,
        "evidence.accepted",
        {
            "finding_id": str(finding.id),
            "evidence_id": str(item.id),
            "check_key": finding.check_key,
            "summary": explanation,
        },
    )
    return twin, finding
