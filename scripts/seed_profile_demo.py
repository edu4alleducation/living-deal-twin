"""Add explicit synthetic company knowledge and sample assessments to a demo workspace.

Dry-run by default. --apply is additive: existing assessments are never replaced.
The private PDFs are stored in the existing evidence tables; company record
metadata is persisted in the workspace's company_knowledge subtree.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path
from uuid import UUID, uuid5

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from app.config import get_settings
from app.db.models import (
    Company,
    Deal,
    DealParty,
    Evidence,
    Finding,
    FindingEvidence,
    SourceSnapshot,
    Workspace,
)
from app.db.workflows import EvidenceDocument
from app.services.company_knowledge import COMPANY_KNOWLEDGE_KEY
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import simpleSplit
from reportlab.pdfgen.canvas import Canvas
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session

PROFILES = {
    "Maaskade Werktuigbouw B.V.": (
        "NL",
        "Rotterdam",
        "工业公用工程与码头设备集成",
        "项目采购方",
        "荷兰鹿特丹的工业机电集成商，负责码头循环水系统的设备选型、现场接口及供应商协调。采购重点为多泵运行工况、材料可追溯性及现场验收。",
        "Industrial utilities and terminal equipment integration; pump selection, site interfaces and supplier coordination.",
        "Procurement requires the duty flow per pump, three-duty/one-standby configuration, material traceability and witnessed acceptance.",
    ),
    "Nordvik Kjøleteknikk AS": (
        "NO",
        "Bergen",
        "冷链与工业制冷系统工程",
        "项目采购方",
        "挪威卑尔根的制冷系统工程公司，为冷库扩建项目采购循环泵并组织系统联调。关注实际扬程下的流量、叶轮配置、能效及备件交接。",
        "Cold-chain and industrial refrigeration engineering; circulation pumps, system commissioning and service support.",
        "Procurement requires a duty-point flow report, documented impeller configuration, commissioning records and an agreed spare-parts list.",
    ),
    "Tembusu Controls Pte. Ltd.": (
        "SG",
        "Singapore",
        "工业自动化与消防控制系统",
        "工程集成商",
        "新加坡的工业自动化与控制系统集成商，承担厂房消防控制柜改造及联动调试。负责接口确认、分批交付协调与验收记录归档。",
        "Industrial automation and fire-water control integration; panel retrofit, interface design and interlock commissioning.",
        "The control-panel project uses staged delivery, reviewed wiring schedules, factory acceptance records and a documented site handover.",
    ),
    "Rheinkai Anlagenbau GmbH": (
        "DE",
        "Duisburg",
        "仓储园及工业厂房机电工程",
        "工程总包与采购协调方",
        "德国杜伊斯堡的工业机电工程公司，为仓储园及跨境项目协调消防泵组、控制柜和现场验收。采购团队统一管理见证计划、分批发运与项目资料交接。",
        "Industrial plant and warehouse MEP engineering; fire-water packages, control panels and site acceptance coordination.",
        "Project handover includes witnessed pump interlock tests, agreed dispatch windows, inspection records and a complete equipment document pack.",
    ),
    "Elbe Industrial Safety Test Buyers": (
        "DE",
        "Hamburg",
        "工业消防系统采购与验收",
        "演示采购团队",
        "德国汉堡的虚构工业消防采购团队，用于演练消防泵整机的技术评估、见证试验及供应商资料核对。关注指定压力下的流量、主体资料和进口交接。",
        "Synthetic industrial fire-safety procurement team for technical evaluation, witnessed testing and supplier-document review.",
        "The demonstration purchase requires witnessed flow at the stated pressure, buyer identity information and clear import handover responsibilities.",
    ),
    "Hualan Fire Systems Demo Ltd.": (
        "CN",
        "Shanghai",
        "工业消防泵组与控制系统",
        "演示设备制造商",
        "虚构工业消防设备制造商，供应电动及柴油消防泵组、控制柜与稳压泵。负责技术资料、出厂试验、备件清单及出口交接；全部公司和产品资料用于演示。",
        "Synthetic manufacturer of electric and diesel fire-water pump packages, controllers and jockey pumps.",
        "Supplier handover includes equipment identification, factory test reports, declared configuration, spares and export documents for each purchase.",
    ),
    "华澜泵驱设备": (
        "CN",
        "Shanghai",
        "工业离心泵与泵驱机组",
        "演示出口供应商",
        "中国工业泵与泵驱机组出口供应商，为清水循环及工业公用工程提供选型、工况核对与交付支持。该工作区的公司、设备和资料均为虚构演示数据。",
        "Synthetic exporter of industrial centrifugal pump units for clean-water circulation and utility systems.",
        "Supplier handover includes the selected duty point, unit configuration, performance evidence, identification and the agreed delivery document pack.",
    ),
}
ASSESSMENT_DEALS = {
    "c5fe9c62-da86-5598-835e-7c692c7dca86": "rotterdam",
    "4e1b4c70-cff1-5555-a8a3-c18acfcd7609": "bergen",
    "f09c1112-809a-5c1b-8b88-6d799e5e3025": "jurong",
}
PREFIX = "演示数据（非真实核验）："


def identifier(workspace_id, key):
    return uuid5(workspace_id, "company-profile-demo-v1:" + key)


def pdf(company, title, paragraphs):
    buffer = BytesIO()
    canvas = Canvas(buffer, pagesize=A4, invariant=1)
    canvas.setTitle(title)
    canvas.setAuthor("Zhiqiu synthetic demonstration")
    canvas.setFillColorRGB(0.08, 0.12, 0.18)
    canvas.setFont("Helvetica-Bold", 18)
    canvas.drawString(44, 790, title)
    canvas.setFont("Helvetica", 10)
    canvas.drawString(44, 766, company.encode("latin-1", "replace").decode("latin-1"))
    y = 725
    for paragraph in paragraphs:
        for line in simpleSplit(
            paragraph.encode("latin-1", "replace").decode("latin-1"),
            "Helvetica",
            11,
            505,
        ):
            canvas.setFont("Helvetica", 11)
            canvas.drawString(44, y, line)
            y -= 17
        y -= 14
    canvas.setFont("Helvetica-Bold", 9)
    canvas.drawString(
        44,
        52,
        "SYNTHETIC DEMO DATA / Not a registry check, certification or legal assessment",
    )
    canvas.save()
    return buffer.getvalue()


def document(db, workspace, deal, key, filename, title, quote, stamp, paragraphs):
    evidence_id = identifier(workspace.id, key)
    snapshot_id = identifier(workspace.id, key + ":source")
    data = pdf("Zhiqiu demo workspace", paragraphs[0], paragraphs[1:])
    digest = hashlib.sha256(data).hexdigest()
    source = db.get(SourceSnapshot, snapshot_id)
    if source is None:
        source = SourceSnapshot(
            id=snapshot_id,
            workspace_id=workspace.id,
            source_system="demo_company_profile",
            external_id=key,
            retrieved_at=stamp,
            provenance="synthetic",
            content_sha256=digest,
        )
        db.add(source)
        db.flush()
    if db.get(Evidence, evidence_id) is None:
        source_quote = quote if quote.isascii() else "\n\n".join(paragraphs)
        db.add(
            Evidence(
                id=evidence_id,
                workspace_id=workspace.id,
                deal_id=deal.id,
                source_snapshot_id=source.id,
                quote=source_quote,
                summary="明确标记的虚构演示资料，不构成真实主体、合规或制裁核验。",
                page_index=0,
                locator=filename,
            )
        )
        db.flush()
        db.add(
            EvidenceDocument(
                id=evidence_id,
                workspace_id=workspace.id,
                deal_id=deal.id,
                filename=filename,
                digest=digest,
                local_bytes=data,
                review_state="accepted",
            )
        )
        db.flush()
    actual = db.get(EvidenceDocument, evidence_id)
    provenance = {
        "source_snapshot_id": str(source.id),
        "source_system": source.source_system,
        "source_url": None,
        "retrieved_at": source.retrieved_at.isoformat(),
        "published_at": None,
        "effective_from": None,
        "effective_to": None,
        "provenance": "synthetic",
    }
    return {
        "id": str(evidence_id),
        "title": title,
        "updated_at": stamp.isoformat(),
        "latest_version": {
            "id": str(evidence_id),
            "version_no": 1,
            "file_name": filename,
            "content_type": "application/pdf",
            "size_bytes": len(actual.local_bytes or data),
            "parse_state": "ready",
            "source_snapshot_id": str(source.id),
            "provenance": provenance,
        },
    }


def seed_company(db, workspace, company, deal, spec, stamp):
    code, city, focus, role, description, english, handover = spec
    company.jurisdiction = company.jurisdiction or code
    if not company.description or len(company.description) < 100:
        company.description = "（演示资料）" + description
    record = f"DEMO-{code}-{str(company.id)[:8].upper()}"
    quote = f"Synthetic company profile. Demonstration subject reference: {record}. Location: {city}, {code}. Business scope: {english}"
    docs = [
        document(
            db,
            workspace,
            deal,
            f"company:{company.id}:profile",
            f"{record}-company-profile.pdf",
            "公司档案（演示）",
            quote,
            stamp,
            [
                "Synthetic company profile",
                quote,
                "This fictional record is for application demonstration only.",
            ],
        ),
        document(
            db,
            workspace,
            deal,
            f"company:{company.id}:handover",
            f"{record}-procurement-handover.pdf",
            "采购与交付说明（演示）",
            handover,
            stamp,
            [
                "Synthetic procurement and handover note",
                english,
                handover,
                "No actual procurement commitment or certification is represented.",
            ],
        ),
    ]
    claims = []
    for label, value, source in [
        ("业务范围", focus, docs[0]),
        ("业务所在地", f"{city} · {code}", docs[0]),
        ("合作角色", role, docs[0]),
        ("资料交接", "工况报告、设备配置、验收记录与交付清单", docs[1]),
    ]:
        claims.append(
            {
                "id": str(
                    identifier(workspace.id, f"company:{company.id}:fact:{label}")
                ),
                "kind": "company_fact",
                "value": {"label": label, "value": value},
                "status": "accepted",
                "evidence_ids": [source["id"]],
                "supersedes_id": None,
                "created_at": stamp.isoformat(),
                "reviewed_at": stamp.isoformat(),
            }
        )
    return {
        "identifiers": [
            {
                "scheme": "演示主体编号",
                "jurisdiction": code,
                "value": record,
                "evidence_id": docs[0]["id"],
            }
        ],
        "claims": claims,
        "documents": docs,
        "provenance": "synthetic",
    }


def assessment_values(scenario):
    return [
        (
            "counterparty_identity",
            "identity",
            "unresolved" if scenario == "bergen" else "met",
            "买方主体资料已与模拟公司档案核对，登记信息一致。"
            if scenario != "bergen"
            else "模拟公司资料尚缺注册编号，主体核对需补充登记摘录。",
        ),
        (
            "counterparty_screening",
            "screening",
            "met",
            "模拟名单筛查未发现精确匹配；此结果仅用于展示筛查记录，不代表真实名单查询。",
        ),
        (
            "adverse_news",
            "adverse_news",
            "unresolved" if scenario == "rotterdam" else "met",
            "模拟资料中存在同名企业报道，需进一步确认主体后再作判断。"
            if scenario == "rotterdam"
            else "模拟公开资料检索未发现可确认归属的负面线索；检索范围有限。",
        ),
        (
            "people_adverse_news",
            "people_adverse_news",
            "unresolved",
            "买方联系人仅有职位信息，尚不足以排除同名情况，需补充姓名及任职信息。",
        ),
        (
            "market_export",
            "export",
            "unresolved",
            "出口资料尚缺最终用途说明及 HS 归类确认，需由负责人员补充后核对适用限制。",
        ),
        (
            "market_import",
            "import",
            "met"
            if scenario == "jurong"
            else "not_met"
            if scenario == "bergen"
            else "unresolved",
            "模拟进口交接单已明确申报与资料提供责任；后续仍需按实际产品确认适用要求。"
            if scenario == "jurong"
            else "演示资料包缺少适用的符合性声明及进口交接确认，当前不能据此安排进口放行。"
            if scenario == "bergen"
            else "模拟交接材料尚未确认进口申报责任与最终技术文件清单。",
        ),
    ]


def seed_assessments(db, workspace, deal, scenario, stamp):
    current = set(
        db.scalars(
            select(Finding.check_key).where(
                Finding.workspace_id == workspace.id,
                Finding.deal_id == deal.id,
                Finding.is_current.is_(True),
            )
        )
    )
    missing = [item for item in assessment_values(scenario) if item[0] not in current]
    if not missing:
        return 0
    next_revision = deal.revision + 1
    for key, kind, status, explanation in missing:
        body = PREFIX + explanation
        note = document(
            db,
            workspace,
            deal,
            f"assessment:{deal.id}:{key}",
            f"DEMO-{scenario}-{key}.pdf",
            f"演示核验记录 · {key}",
            body,
            stamp,
            [
                "Synthetic assessment record",
                f"Scenario: {scenario}. Check: {key}. Demonstration status: {status}.",
                "This specimen is not a live screening, certification, legal opinion or customs decision.",
            ],
        )
        finding = Finding(
            id=identifier(workspace.id, f"finding:{deal.id}:{key}"),
            workspace_id=workspace.id,
            deal_id=deal.id,
            kind=kind,
            check_key=key,
            status=status,
            explanation=body,
            evaluated_at=stamp,
            valid_until=stamp + timedelta(days=30),
            created_revision=next_revision,
            is_current=True,
        )
        db.add(finding)
        db.flush()
        db.add(
            FindingEvidence(
                id=identifier(workspace.id, f"link:{deal.id}:{key}"),
                workspace_id=workspace.id,
                deal_id=deal.id,
                finding_id=finding.id,
                evidence_id=UUID(note["id"]),
                relation="context",
            )
        )
    deal.revision = next_revision
    deal.updated_at = stamp
    return len(missing)


def run(workspace_id, apply):
    settings = get_settings()
    engine = create_engine(
        settings.database_url,
        hide_parameters=True,
        connect_args={"connect_timeout": 10},
    )
    with Session(engine) as db, db.begin():
        db.execute(text("SET LOCAL lock_timeout = '5s'"))
        db.execute(text("SET LOCAL statement_timeout = '30000ms'"))
        workspace = db.scalar(
            select(Workspace).where(Workspace.id == workspace_id).with_for_update()
        )
        if workspace is None or "synthetic" not in workspace.name.lower():
            raise ValueError("Select an explicitly synthetic demo workspace")
        rows = db.execute(
            select(Company, Deal)
            .join(DealParty, DealParty.company_id == Company.id)
            .join(Deal, Deal.id == DealParty.deal_id)
            .where(
                Company.workspace_id == workspace.id,
                DealParty.workspace_id == workspace.id,
                Deal.workspace_id == workspace.id,
                Deal.lifecycle_state == "active",
            )
            .order_by(Deal.created_at, Company.id)
        ).all()
        companies = {}
        for company, deal in rows:
            if company.legal_name in PROFILES:
                companies.setdefault(
                    company.id, (company, deal, PROFILES[company.legal_name])
                )
        deals = list(
            db.scalars(
                select(Deal).where(
                    Deal.workspace_id == workspace.id,
                    Deal.id.in_([UUID(value) for value in ASSESSMENT_DEALS]),
                    Deal.lifecycle_state == "active",
                )
            )
        )
        print(
            json.dumps(
                {
                    "workspace": str(workspace.id),
                    "apply": apply,
                    "companies": [value[0].legal_name for value in companies.values()],
                    "assessment_twins": [str(deal.id) for deal in deals],
                },
                ensure_ascii=False,
            )
        )
        if not apply:
            return
        stamp = datetime.now(UTC)
        setup = dict(workspace.setup or {})
        profiles = dict(setup.get(COMPANY_KNOWLEDGE_KEY) or {})
        for company, deal, spec in companies.values():
            profile = seed_company(db, workspace, company, deal, spec, stamp)
            existing = profiles.get(str(company.id), {})
            for key in ("identifiers", "claims", "documents"):
                old = existing.get(key, []) if isinstance(existing, dict) else []
                new_ids = {item.get("id", item.get("value")) for item in profile[key]}
                profile[key] = [
                    item
                    for item in old
                    if item.get("id", item.get("value")) not in new_ids
                ] + profile[key]
            profiles[str(company.id)] = profile
        setup[COMPANY_KNOWLEDGE_KEY] = profiles
        workspace.setup = setup
        findings = sum(
            seed_assessments(db, workspace, deal, ASSESSMENT_DEALS[str(deal.id)], stamp)
            for deal in deals
        )
        db.flush()
        print(
            json.dumps(
                {
                    "company_profiles": len(companies),
                    "new_findings": findings,
                    "source_provenance": "synthetic",
                }
            )
        )
    engine.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=UUID, required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    run(args.workspace, args.apply)
