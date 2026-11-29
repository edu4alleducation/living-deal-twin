"""Add explicit synthetic company knowledge and sample assessments to a demo workspace.

Dry-run by default. --apply is additive: existing assessments are never replaced.
The private PDFs are stored in the existing evidence tables; company record
metadata is persisted in the workspace's company_knowledge subtree.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid5

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from demo_seed_knowledge import SUPPLIER, SUPPLIER_ADDRESS, publish_file
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db.models import (
    Company,
    Deal,
    DealParty,
    Evidence,
    Finding,
    FindingEvidence,
    Opportunity,
    SourceSnapshot,
    Workspace,
)
from app.db.workflows import EvidenceDocument
from app.services.company_knowledge import COMPANY_KNOWLEDGE_KEY
from app.services.documents import parse_enquiry_pdf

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
        "Industrial fire-safety procurement team for technical evaluation, witnessed testing and supplier-document review.",
        "The purchase requires witnessed flow at the stated pressure, buyer identity information and clear import handover responsibilities.",
    ),
    "Hualan Fire Systems Demo Ltd.": (
        "CN",
        "Ningbo",
        "工业消防泵组与控制系统",
        "演示设备制造商",
        "虚构工业消防设备制造商，供应电动及柴油消防泵组、控制柜与稳压泵。负责技术资料、出厂试验、备件清单及出口交接；全部公司和产品资料用于演示。",
        "Manufacturer of electric and diesel fire-water pump packages, controllers and jockey pumps.",
        "Supplier handover includes equipment identification, factory test reports, declared configuration, spares and export documents for each purchase.",
    ),
    "华澜泵驱设备": (
        "CN",
        "Shanghai",
        "工业离心泵与泵驱机组",
        "演示出口供应商",
        "中国工业泵与泵驱机组出口供应商，为清水循环及工业公用工程提供选型、工况核对与交付支持。该工作区的公司、设备和资料均为虚构演示数据。",
        "Exporter of industrial centrifugal pump units for clean-water circulation and utility systems.",
        "Supplier handover includes the selected duty point, unit configuration, performance evidence, identification and the agreed delivery document pack.",
    ),
}
PROFILES[SUPPLIER] = PROFILES["Hualan Fire Systems Demo Ltd."]
CONTACTS = {
    "Maaskade Werktuigbouw B.V.": (
        "18 Kadeweg, Rotterdam, Netherlands",
        "maaskade.example",
        "Ivo van Rijnveld",
        "Procurement engineer",
    ),
    "Nordvik Kjøleteknikk AS": (
        "12 Kuldeveien, Bergen, Norway",
        "nordvik.example",
        "Maja Fjordsvik",
        "Project procurement coordinator",
    ),
    "Tembusu Controls Pte. Ltd.": (
        "26 Pioneer Sector Walk, Singapore",
        "tembusu.example",
        "Elaine Tan Su Lin",
        "Controls project purchaser",
    ),
    "Rheinkai Anlagenbau GmbH": (
        "42 Hafenring, Duisburg, Germany",
        "rheinkai.example",
        "Klara Steinbach",
        "Project purchasing coordinator",
    ),
}
CONTACT_EMAILS = {
    "Maaskade Werktuigbouw B.V.": "ivo.van.rijnveld@maaskade.example",
    "Nordvik Kjøleteknikk AS": "maja.fjordsvik@nordvik.example",
    "Tembusu Controls Pte. Ltd.": "elaine.tan.su.lin@tembusu.example",
    "Rheinkai Anlagenbau GmbH": "klara.steinbach@rheinkai.example",
}
SCENARIOS = {"MW-26041": "rotterdam", "NK-26118": "bergen", "TC-26-087": "jurong"}
ASSESSMENT_DEALS = {
    "c5fe9c62-da86-5598-835e-7c692c7dca86": "rotterdam",
    "4e1b4c70-cff1-5555-a8a3-c18acfcd7609": "bergen",
    "f09c1112-809a-5c1b-8b88-6d799e5e3025": "jurong",
}
PREFIX = "演示数据（非真实核验）："

REVIEW_DATE = "26 November 2026"
REVIEW_OWNER = "Lin Chen, account operations"
REVIEW_REVIEWER = "Mei Zhou, case review"

# These are the project particulars already present in the portfolio seed.  The
# profile and assessment PDFs deliberately name the files that the portfolio
# actually publishes, rather than inventing an external report or URL.
PROJECT_CONTEXT = {
    "MW-26041": {
        "scenario": "rotterdam",
        "title": "Rotterdam quay circulation-pump replacement",
        "site": "Rotterdam, Netherlands",
        "buyer": "Maaskade Werktuigbouw B.V.",
        "models": "4 x P100",
        "requirement": "The schedule lists 96 m3/h at 29 m head; confirm whether this is per pump or for the running bank of three duty pumps.",
        "documents": (
            "MW-26041-procurement-brief.pdf",
            "P100-configuration-rev-d.pdf",
        ),
    },
    "NK-26118": {
        "scenario": "bergen",
        "title": "Bergen cold-storage expansion",
        "site": "Bergen, Norway",
        "buyer": "Nordvik Kjøleteknikk AS",
        "models": "2 x DT-96",
        "requirement": "DT-96 must deliver water flow of at least 105 m3/h at 30 m head.",
        "documents": (
            "NK-26118-procurement-brief.pdf",
            "NK-26118-flow-verification-addendum.pdf",
            "DT-96-test-rev-b.pdf",
            "DT-96-english-manual-rev-c.pdf",
        ),
    },
    "TC-26-087": {
        "scenario": "jurong",
        "title": "Jurong fire-control panel retrofit",
        "site": "Singapore",
        "buyer": "Tembusu Controls Pte. Ltd.",
        "models": "6 x HL-C90",
        "requirement": "Each HL-C90 control panel must provide a volt-free common alarm contact for the building management system.",
        "documents": (
            "TC-26-087-procurement-brief.pdf",
            "HL-C90-compatibility-rev-c.pdf",
            "HL-C90-english-manual-rev-a.pdf",
            "TC-26-087-goods-receipt.pdf",
        ),
    },
    "RA-26-204": {
        "scenario": "duisburg",
        "title": "Duisburg logistics-park fire-water package",
        "site": "Duisburg, Germany",
        "buyer": "Rheinkai Anlagenbau GmbH",
        "models": "2 x HL-F160; 2 x HL-J25",
        "requirement": "HL-F160 must deliver water flow of at least 250 gpm at 100 psi net pressure.",
        "documents": (
            "RA-26-204-procurement-brief.pdf",
            "RA-26-204-accepted-quotation.pdf",
            "RA-26-204-purchase-confirmation.pdf",
            "HL-F160-electric-factory-report-e100-rev-c.pdf",
            "HL-J25-sizing-rev-a.pdf",
        ),
    },
    "LP-26-063": {
        "scenario": "le-havre",
        "title": "Le Havre diesel fire-pump shipment",
        "site": "Le Havre, France",
        "buyer": "Rheinkai Anlagenbau GmbH",
        "models": "1 x HL-F160D",
        "requirement": "HL-F160D must deliver water flow of at least 265 gpm at 110 psi net pressure.",
        "documents": (
            "LP-26-063-procurement-brief.pdf",
            "LP-26-063-accepted-quotation.pdf",
            "LP-26-063-purchase-confirmation.pdf",
            "LP-26-063-inspection-plan.pdf",
            "HL-F160D-diesel-test-rev-a.pdf",
        ),
    },
}

ASSESSMENT_TITLES = {
    "counterparty_identity": "Counterparty identity reconciliation",
    "counterparty_screening": "Preliminary name-list review",
    "adverse_news": "Adverse-information packet review",
    "people_adverse_news": "Named-contact identity review",
    "market_export": "Export-use and classification review",
    "market_import": "Destination handover review",
}

ASSESSMENT_STYLES = {
    "counterparty_identity": "verification",
    "counterparty_screening": "verification",
    "adverse_news": "verification",
    "people_adverse_news": "buyer",
    "market_export": "broker",
    "market_import": "warehouse",
}


def identifier(workspace_id, key):
    return uuid5(workspace_id, "company-profile-demo-v1:" + key)


def pdf(company, title, paragraphs, *, code=None, style="verification"):
    from demo_pdf import make_pdf_bytes

    return make_pdf_bytes(
        code or "Account review / Issue 2 / 2026-11-26",
        title,
        [("Account and evidence record", paragraphs)],
        organization=company,
        style=style,
        page_breaks=False,
    )


def document(
    db,
    workspace,
    deal,
    key,
    filename,
    title,
    quote,
    stamp,
    paragraphs,
    *,
    code=None,
    organization=SUPPLIER,
    style="verification",
):
    document_id = identifier(workspace.id, key)
    data = pdf(organization, title, paragraphs, code=code, style=style)
    digest = hashlib.sha256(data).hexdigest()
    evidence_id = document_id
    snapshot_id = identifier(workspace.id, key + ":source:" + digest)
    parsed = parse_enquiry_pdf(data)
    # This operator seed owns the current synthetic copy. Keep its established
    # identifier so legacy claims still open it, and bind a fresh content snapshot.
    source_quote = quote
    normalized = " ".join(source_quote.split())
    page_index = next(
        (page for page, value in parsed.pages if normalized in " ".join(value.split())),
        None,
    )
    if page_index is None:
        raise ValueError(f"Source quotation is not present in {filename}.")
    source = db.get(SourceSnapshot, snapshot_id)
    if source is None:
        source = SourceSnapshot(
            id=snapshot_id,
            workspace_id=workspace.id,
            source_system="demo_company_profile",
            external_id=f"{key}:edition-2:{digest}",
            retrieved_at=stamp,
            provenance="synthetic",
            content_sha256=digest,
        )
        db.add(source)
        db.flush()
    if db.get(Evidence, evidence_id) is None:
        db.add(
            Evidence(
                id=evidence_id,
                workspace_id=workspace.id,
                deal_id=deal.id,
                source_snapshot_id=source.id,
                quote=source_quote,
                summary="明确标记的虚构演示资料，不构成真实主体、合规或制裁核验。",
                page_index=page_index,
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
    evidence = db.get(Evidence, evidence_id)
    evidence.source_snapshot_id = source.id
    evidence.quote = source_quote
    evidence.page_index = page_index
    evidence.locator = filename
    actual.local_bytes = data
    actual.storage_key = None
    actual.digest = digest
    from app.auth import Identity
    from app.db.models import Membership, User

    owner = db.scalars(
        select(Membership).where(
            Membership.workspace_id == workspace.id, Membership.role == "owner"
        )
    ).first()
    actor = Identity(
        owner.user_id,
        workspace.id,
        owner.role,
        db.get(User, owner.user_id).auth_subject,
    )
    links = [("deal", deal.id)]
    if key.startswith("company:"):
        links.append(("company", UUID(key.split(":")[1])))
    publish_file(
        db,
        workspace,
        actor,
        filename,
        data,
        folder_name="公司与核验记录",
        links=links,
    )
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
        "id": str(document_id),
        "title": title,
        "updated_at": stamp.isoformat(),
        "latest_version": {
            "id": str(evidence_id),
            "version_no": 2,
            "file_name": filename,
            "content_type": "application/pdf",
            "size_bytes": len(actual.local_bytes or data),
            "parse_state": "ready",
            "source_snapshot_id": str(source.id),
            "provenance": provenance,
        },
    }


def account_record(code, company_id):
    return f"DEMO-{code}-{str(company_id)[:8].upper()}"


def related_projects(db, workspace, company, deal):
    """Return the existing project context linked to this account."""

    references = []
    for party in db.scalars(
        select(DealParty).where(
            DealParty.workspace_id == workspace.id,
            DealParty.company_id == company.id,
        )
    ):
        linked_deal = db.get(Deal, party.deal_id)
        opportunity = (
            db.get(Opportunity, linked_deal.opportunity_id) if linked_deal else None
        )
        reference = opportunity.external_id if opportunity else None
        if reference in PROJECT_CONTEXT and reference not in references:
            references.append(reference)
    if not references:
        opportunity = (
            db.get(Opportunity, deal.opportunity_id) if deal.opportunity_id else None
        )
        reference = opportunity.external_id if opportunity else None
        if reference in PROJECT_CONTEXT:
            references.append(reference)
    from app.db.workflows import ProductDocument
    from app.db.workspace_files import WorkspaceFile

    available = (
        set(
            db.scalars(
                select(EvidenceDocument.filename).where(
                    EvidenceDocument.workspace_id == workspace.id
                )
            )
        )
        | set(
            db.scalars(
                select(WorkspaceFile.filename).where(
                    WorkspaceFile.workspace_id == workspace.id
                )
            )
        )
        | set(
            db.scalars(
                select(ProductDocument.filename).where(
                    ProductDocument.workspace_id == workspace.id
                )
            )
        )
    )
    result = []
    for reference in references:
        context = dict(PROJECT_CONTEXT[reference])
        actual = []
        for filename in context["documents"]:
            alternatives = (
                filename,
                filename.replace("-accepted-quotation.pdf", "-quote.pdf"),
                filename.replace("-purchase-confirmation.pdf", "-order-draft.pdf"),
                filename.replace(
                    "-purchase-confirmation.pdf", "-order-confirmation.pdf"
                ),
                filename.replace(
                    "-flow-verification-addendum.pdf", "-flow-verification.pdf"
                ),
            )
            if found := next(
                (name for name in alternatives if name in available), None
            ):
                actual.append(found)
        context["documents"] = tuple(actual)
        result.append((reference, context))
    return result


def project_rows(projects):
    return [
        [
            reference,
            context["title"],
            context["site"],
            context["models"],
        ]
        for reference, context in projects
    ]


def seed_company(db, workspace, company, deal, spec, stamp):
    from demo_pdf import table

    code, city, focus, role, description, english, handover = spec
    company.jurisdiction = company.jurisdiction or code
    if not company.description or len(company.description) < 100:
        company.description = "（演示资料）" + description
    record = account_record(code, company.id)
    address, domain, contact, position = CONTACTS.get(
        company.legal_name,
        (
            SUPPLIER_ADDRESS
            if code == "CN"
            else f"Account correspondence address, {city}",
            "hualan.example" if code == "CN" else "account.example",
            "Lin Chen" if code == "CN" else "Account coordinator",
            "Account manager",
        ),
    )
    email = CONTACT_EMAILS.get(company.legal_name, f"procurement@{domain}")
    projects = related_projects(db, workspace, company, deal)
    if not projects:
        projects = [
            (
                "account",
                {
                    "title": "Account-wide supplier and buyer correspondence",
                    "site": city,
                    "models": "-",
                    "requirement": "Project-specific requirement to be confirmed",
                    "documents": (),
                },
            )
        ]
    review_documents = [
        filename for _, context in projects for filename in context.get("documents", ())
    ]
    # A review cannot predate the source issue recorded near a document's header.
    from app.db.workspace_files import WorkspaceFile

    review_at = datetime(2026, 11, 26)
    for filename in review_documents:
        source_file = db.scalar(
            select(WorkspaceFile)
            .where(
                WorkspaceFile.workspace_id == workspace.id,
                WorkspaceFile.filename == filename,
            )
            .limit(1)
        )
        if source_file is not None:
            passage = parse_enquiry_pdf(source_file.data).passage or ""
            if issue := re.search(r"\b2026-\d{2}-\d{2}\b", passage):
                review_at = max(review_at, datetime.fromisoformat(issue[0]))
    review_date = review_at.strftime("%d %B %Y").lstrip("0")
    issue_date = review_at.date().isoformat()
    quote = (
        f"Account record: {company.legal_name}; correspondence address: {address}; "
        f"jurisdiction: {code}; primary contact: {contact}, {position}."
    )
    profile_rows = project_rows(projects)
    if not profile_rows:
        profile_rows = [
            [
                "Account",
                "Account-wide supplier and buyer correspondence",
                city,
                "-",
            ]
        ]
    document_rows = [["Source file", "Use in this account review"]]
    document_rows.extend(
        [
            [
                filename,
                "Project correspondence or supplier technical source retained in the workspace",
            ]
            for filename in dict.fromkeys(review_documents)
        ]
    )
    account_style = "supplier" if company.legal_name == SUPPLIER else "buyer"
    docs = [
        document(
            db,
            workspace,
            deal,
            f"company:{company.id}:profile",
            f"{record}-company-profile.pdf",
            f"{company.legal_name} - account profile",
            quote,
            stamp,
            [
                "Account summary",
                quote,
                table(
                    ["Account field", "Recorded value"],
                    [
                        ["Legal name supplied", company.legal_name],
                        ["Account reference", record],
                        ["Jurisdiction / city", f"{code} / {city}"],
                        ["Correspondence address", address],
                        ["Contact channel", f"{contact}, {position} · {email}"],
                        [
                            "Account owner / review date",
                            f"{REVIEW_OWNER} / {review_date}",
                        ],
                        [
                            "Registration identifier",
                            "Not supplied in the current account packet",
                        ],
                    ],
                    widths=[0.33, 0.67],
                ),
                "Business scope: " + english,
                table(
                    [
                        "Project reference",
                        "Purpose",
                        "Site",
                        "Equipment",
                    ],
                    profile_rows,
                    widths=[0.16, 0.37, 0.26, 0.21],
                ),
                table(document_rows[0], document_rows[1:], widths=[0.65, 0.35]),
                "The account team uses this note to reconcile the name, contact channel and project correspondence held in the workspace. A destination site may differ from the buyer's jurisdiction, so each project keeps its own delivery and document trail.",
                "Open account items: no registry extract or independent identity record is attached, and the named contact's employment and any beneficial-ownership information remain outside this packet. The account record is not a sanctions, adverse-news, credit or banking decision.",
                f"Prepared by {REVIEW_OWNER}; checked by {REVIEW_REVIEWER}. Changes to the legal name, contact role or payment instructions require a new account review.",
            ],
            code=f"Account / {record} / Rev 2 / {issue_date}",
            organization=company.legal_name,
            style=account_style,
        ),
        document(
            db,
            workspace,
            deal,
            f"company:{company.id}:handover",
            f"{record}-procurement-handover.pdf",
            f"{company.legal_name} - procurement handover",
            handover,
            stamp,
            [
                "Handover purpose",
                english,
                handover,
                table(
                    ["Handover item", "Owner / evidence expected"],
                    [
                        [
                            "Technical selection",
                            "Project engineer / model, duty point, liquid and installation conditions",
                        ],
                        [
                            "Build identity",
                            "Supplier QA / serial list, driver, impeller and controlled configuration",
                        ],
                        [
                            "Acceptance",
                            "Buyer engineer / agreed test conditions, witness arrangement and signed disposition",
                        ],
                        [
                            "Commercial release",
                            "Purchasing / reviewed quotation, accepted order and open clarifications",
                        ],
                        [
                            "Packing and transport",
                            "Logistics / shipment-specific package list and freight handover",
                        ],
                        [
                            "Import handover",
                            "Destination team / declarant responsibility and required document list",
                        ],
                    ],
                    widths=[0.28, 0.72],
                ),
                table(
                    ["Project reference", "Destination and live handover point"],
                    [
                        [
                            reference,
                            f"{context['site']} · {context['models']} · {context['requirement']}",
                        ]
                        for reference, context in projects
                        if reference in PROJECT_CONTEXT
                    ],
                    widths=[0.22, 0.78],
                ),
                table(
                    [
                        "Documents reviewed",
                        "File names retained with the account trail",
                    ],
                    [
                        [
                            "Project and technical packet",
                            "\n".join(dict.fromkeys(review_documents))
                            or "No project file attached",
                        ]
                    ],
                    widths=[0.3, 0.7],
                ),
                "Release requires the supplied unit's serial, configuration and acceptance record. Reconcile split receipts to the order. Destination declarant and product classification remain with the project owner until the responsible party supplies the supporting documents.",
                f"Open actions remain with the named project team. Prepared by {REVIEW_OWNER}; reviewed by {REVIEW_REVIEWER} on {review_date}.",
            ],
            code=f"Handover / {record} / Rev 2 / {issue_date}",
            organization=company.legal_name,
            style=account_style,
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
                "evidence_ids": [source["latest_version"]["id"]],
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
                "evidence_id": docs[0]["latest_version"]["id"],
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
            "买方联系人已有姓名，但尚缺可核验的任职资料，不能排除同名情况。",
        ),
        (
            "market_export",
            "export",
            "unresolved",
            "用途描述已提供，最终签署用途说明及 HS 归类复核仍待负责人员补充。",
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


def party_company(db, workspace, deal, role):
    party = db.scalar(
        select(DealParty).where(
            DealParty.workspace_id == workspace.id,
            DealParty.deal_id == deal.id,
            DealParty.role == role,
        )
    )
    return db.get(Company, party.company_id) if party else None


def assessment_details(db, workspace, deal, scenario, key, status):
    """Build one case-specific memo without exposing internal check identifiers."""

    from demo_pdf import table

    reference = next(
        (
            reference
            for reference, context in PROJECT_CONTEXT.items()
            if context["scenario"] == scenario
        ),
        None,
    )
    if reference is None:
        raise ValueError(f"Unknown assessment scenario: {scenario}")
    context = PROJECT_CONTEXT[reference]
    buyer = party_company(db, workspace, deal, "buyer")
    supplier = party_company(db, workspace, deal, "manufacturer")
    buyer_name = buyer.legal_name if buyer else context["buyer"]
    buyer_code = (buyer.jurisdiction if buyer else "").upper() or {
        "rotterdam": "NL",
        "bergen": "NO",
        "jurong": "SG",
    }[scenario]
    buyer_record = (
        account_record(buyer_code, buyer.id)
        if buyer
        else f"Account record for {buyer_name}"
    )
    supplier_record = (
        account_record(
            (supplier.jurisdiction if supplier else "CN").upper(), supplier.id
        )
        if supplier
        else "Supplier account record"
    )
    address, domain, contact, position = CONTACTS.get(
        buyer_name,
        (
            f"Account address, {context['site']}",
            "account.example",
            "Account contact",
            "Purchasing",
        ),
    )
    email = CONTACT_EMAILS.get(buyer_name, f"contact@{domain}")
    profile_files = [
        f"{buyer_record}-company-profile.pdf",
        f"{buyer_record}-procurement-handover.pdf",
    ]
    rfq = context["documents"][0]
    if key == "counterparty_identity":
        reviewed = [rfq, *profile_files[:1]]
        if scenario == "bergen":
            observation = (
                f"The {rfq} names {buyer_name} at {address} and identifies {contact} as the project contact. "
                f"The account profile carries the same name and correspondence address, but no registration number or extract."
            )
            comparison = "Name, address and contact role align across the RFQ and account profile; the legal-entity identifier needed to close the reconciliation is absent."
            disposition = "Unresolved. The internal record is consistent, but it is not sufficient to confirm the registered entity."
            next_action = f"{contact} to provide the registration number or extract; {REVIEW_OWNER} to repeat the reconciliation against that document."
        elif scenario == "rotterdam":
            observation = (
                f"The {rfq} records {buyer_name}, {address}, and {contact} ({email}) for {context['site']}. "
                f"Those particulars match the buyer account profile."
            )
            comparison = "The supplied project and account records agree on the legal name, address and contact channel. No independent registration identifier is attached."
            disposition = "Met for internal account reconciliation only; legal existence and signing authority remain outside this review."
            next_action = f"{REVIEW_OWNER} to request a registration extract before external onboarding; {contact} to confirm the legal name if the order changes."
        else:
            observation = (
                f"The {rfq} records {buyer_name}, {address}, and {contact} ({email}) for the Singapore site. "
                f"The account profile and project brief use the same name and contact channel."
            )
            comparison = "The records align for the named buyer and delivery site. The packet does not include an independent registration extract or verified authority record."
            disposition = "Met for internal account reconciliation only; no external identity clearance is recorded."
            next_action = f"{REVIEW_OWNER} to obtain the buyer's entity identifier before any external onboarding; {contact} to confirm any change of signatory."
    elif key == "counterparty_screening":
        reviewed = [rfq, *profile_files]
        observation = (
            f"The reviewed {rfq} and account profile use the exact buyer name {buyer_name}, "
            f"jurisdiction {buyer_code} and domain {domain}. The preliminary name-list record contains no exact-name match for this account."
        )
        comparison = "This is a recorded preliminary list result based on the supplied account particulars. No provider response, live sanctions query or source URL is attached, so the result cannot be read as current external clearance."
        disposition = "Met for the limited internal list comparison; external screening remains a separate prerequisite."
        next_action = f"{REVIEW_OWNER} to obtain a current provider-backed screening result before onboarding or release; do not infer screening of the named contact from this record."
    elif key == "adverse_news":
        reviewed = [rfq, *profile_files[:1]]
        if scenario == "rotterdam":
            observation = f"The reviewed {rfq} and buyer profile identify {buyer_name} at {address}, but the packet contains an unattributed same-name news note without a publisher, date or entity identifier."
            comparison = "The note cannot be tied to the buyer from the supplied records. The missing identifier is material because the same name could describe another entity."
            disposition = "Unresolved. Do not assign the note to this buyer or close the issue as cleared."
            next_action = f"{contact} to identify the article and entity; {REVIEW_OWNER} to reassess only after an attributable source is supplied."
        else:
            observation = (
                f"The reviewed {rfq} and buyer profile contain no attributed adverse-information item for {buyer_name}. "
                "The packet review found no source, date or identifier that could be assigned to the account."
            )
            comparison = "The absence of an item in the supplied packet is narrower than a search of current public sources and does not establish a clean external record."
            disposition = "Met for this limited packet review; no external adverse-news clearance is recorded."
            next_action = f"{REVIEW_OWNER} to obtain an attributable current-source review before onboarding if the counterparty proceeds."
    elif key == "people_adverse_news":
        reviewed = [rfq, *profile_files]
        observation = (
            f"The {rfq} names {contact}, {position}, at {email}. The account profile repeats that contact channel, "
            "but no identity document, employment confirmation or other attributable people record is included."
        )
        comparison = "The name and role are consistent across the project and account records, but a same-name person cannot be excluded and no people-level news source is attached."
        disposition = "Unresolved. The account contact is a correspondence lead, not an independently verified person."
        next_action = f"{contact} to confirm the role through the buyer's controlled channel; {REVIEW_OWNER} to review any supplied identity or employment evidence before a people-level conclusion."
    elif key == "market_export":
        reviewed = [
            rfq,
            *profile_files[1:],
            f"{supplier_record}-procurement-handover.pdf",
            *context["documents"][1:2],
        ]
        observation = (
            f"The {rfq} describes {context['models']} for {context['site']} and states: {context['requirement']} "
            "The reviewed handover notes the equipment and document trail, but no signed end-use statement or final classification record is attached."
        )
        comparison = "The buyer's application and destination are recorded, while the responsible person's classification and the final end-use declaration remain open. A technical data sheet is not a classification decision."
        disposition = "Unresolved. Keep export release on hold until the end-use and classification fields are completed by the responsible reviewer."
        next_action = f"{contact} to confirm the intended end use in writing; the trade/compliance owner to assign and record the final classification before release."
    else:
        reviewed = [rfq, *profile_files[1:], *context["documents"][1:]]
        if scenario == "jurong":
            observation = (
                f"The {rfq} names Singapore as destination and records two releases of three HL-C90 cabinets. "
                "The handover file assigns receiving/import coordination to the integrator, and TC-26-087-goods-receipt.pdf records six cabinets received across the two releases."
            )
            comparison = "The internal order, handover and receipt records agree on destination and quantity. They do not constitute a customs permit, registry result or external clearance."
            disposition = "Met for the internal Singapore handover record; external import requirements remain outside the evidence reviewed here."
            next_action = f"{contact} to retain the final declarant and permit records with the order before the next shipment; {REVIEW_OWNER} to reopen this item if destination or quantity changes."
        elif scenario == "bergen":
            observation = f"The {rfq} identifies {context['site']} as destination, but the reviewed account and technical packet contain no applicable declaration or confirmed destination handover for the two DT-96 units."
            comparison = "A procurement brief and technical manual establish the requested equipment, not the shipment's declarant, classification or release documents."
            disposition = "Not met. The current packet cannot support import release."
            next_action = f"{contact} to name the destination declarant and provide the required declaration; the trade/compliance owner to review before release."
        else:
            observation = (
                f"The {rfq} identifies {context['site']} as destination for {context['models']}. "
                "The account handover lists an import owner and document handover, but it does not identify a verified declarant or complete shipment document list."
            )
            comparison = "The destination and intended equipment are clear; the responsible declarant and final technical-document set remain unconfirmed."
            disposition = "Unresolved. Do not treat the account checklist as destination clearance."
            next_action = f"{contact} to confirm the declarant and shipment document list; {REVIEW_OWNER} to reassess the handover before dispatch."
    status_label = {"met": "Met", "unresolved": "Unresolved", "not_met": "Not met"}[
        status
    ]
    review_table = table(
        ["Review field", "Recorded basis"],
        [
            ["Project reference", f"{reference} · {context['title']}"],
            ["Buyer / delivery site", f"{buyer_name} · {address} · {context['site']}"],
            ["Buyer contact", f"{contact}, {position} · {email}"],
            ["Owner / review date", f"{REVIEW_OWNER} / {REVIEW_DATE}"],
            ["Documents reviewed", "\n".join(dict.fromkeys(reviewed))],
            ["Recorded disposition", status_label],
        ],
        widths=[0.29, 0.71],
    )
    return {
        "reference": reference,
        "title": f"{reference} - {ASSESSMENT_TITLES[key]}",
        "code": f"{reference} / Internal memo / Rev 1",
        "style": ASSESSMENT_STYLES[key],
        "observation": observation,
        "content": [
            "Review scope and ownership",
            review_table,
            "Recorded observation",
            observation,
            "Comparison and uncertainty",
            comparison,
            f"Disposition: {disposition}",
            f"Next action: {next_action}",
        ],
    }


def seed_assessments(db, workspace, deal, scenario, stamp):
    current = {
        row.check_key: row
        for row in db.scalars(
            select(Finding).where(
                Finding.workspace_id == workspace.id,
                Finding.deal_id == deal.id,
                Finding.is_current.is_(True),
            )
        )
    }
    selected = [
        item
        for item in assessment_values(scenario)
        if item[0] not in current
        or (
            current[item[0]].id
            == identifier(workspace.id, f"finding:{deal.id}:{item[0]}")
            and current[item[0]].explanation.startswith(PREFIX)
            and current[item[0]].status == item[2]
        )
    ]
    if not selected:
        return 0
    next_revision = deal.revision + 1
    changed = 0
    for key, kind, status, explanation in selected:
        existing = current.get(key)
        previous = db.get(
            EvidenceDocument, identifier(workspace.id, f"assessment:{deal.id}:{key}")
        )
        previous_digest = previous.digest if previous else None
        body = PREFIX + explanation
        details = assessment_details(db, workspace, deal, scenario, key, status)
        note = document(
            db,
            workspace,
            deal,
            f"assessment:{deal.id}:{key}",
            f"DEMO-{scenario}-{key}.pdf",
            details["title"],
            details["observation"],
            stamp,
            details["content"],
            code=details["code"],
            organization=SUPPLIER,
            style=details["style"],
        )
        current_document = db.get(EvidenceDocument, UUID(note["latest_version"]["id"]))
        if (
            existing
            and previous_digest == current_document.digest
            and existing.explanation == body
        ):
            continue
        changed += 1
        finding = existing or Finding(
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
        finding.explanation = body
        finding.evaluated_at = stamp
        finding.created_revision = next_revision
        db.flush()
        link_id = identifier(workspace.id, f"link:{deal.id}:{key}")
        if db.get(FindingEvidence, link_id) is None:
            db.add(
                FindingEvidence(
                    id=link_id,
                    workspace_id=workspace.id,
                    deal_id=deal.id,
                    finding_id=finding.id,
                    evidence_id=UUID(note["latest_version"]["id"]),
                    relation="context",
                )
            )
    if changed:
        deal.revision = next_revision
        deal.updated_at = stamp
    return changed


def seed_workspace_profiles(db, workspace, *, include_assessments=True, apply=True):
    """Populate linked profiles for either baseline without overwriting real findings."""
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
    deals = {}
    for company, deal in rows:
        if company.legal_name in PROFILES:
            companies.setdefault(
                company.id, (company, deal, PROFILES[company.legal_name])
            )
        if include_assessments:
            opportunity = (
                db.get(Opportunity, deal.opportunity_id)
                if deal.opportunity_id
                else None
            )
            scenario = SCENARIOS.get(opportunity.external_id) if opportunity else None
            scenario = scenario or ASSESSMENT_DEALS.get(str(deal.id))
            if scenario:
                deals[deal.id] = (deal, scenario)
    result = {
        "workspace": str(workspace.id),
        "companies": [value[0].legal_name for value in companies.values()],
        "assessment_twins": [str(deal_id) for deal_id in deals],
        "source_provenance": "synthetic",
    }
    if not apply:
        return result
    stamp = datetime.now(UTC)
    profiles = dict((workspace.setup or {}).get(COMPANY_KNOWLEDGE_KEY) or {})
    for company, deal, spec in companies.values():
        profile = seed_company(db, workspace, company, deal, spec, stamp)
        existing = profiles.get(str(company.id), {})
        for key in ("identifiers", "claims", "documents"):
            old = existing.get(key, []) if isinstance(existing, dict) else []
            new_ids = {item.get("id", item.get("value")) for item in profile[key]}
            profile[key] = [
                item for item in old if item.get("id", item.get("value")) not in new_ids
            ] + profile[key]
        profiles[str(company.id)] = profile
    workspace.setup = {**(workspace.setup or {}), COMPANY_KNOWLEDGE_KEY: profiles}
    result["new_findings"] = sum(
        seed_assessments(db, workspace, deal, scenario, stamp)
        for deal, scenario in deals.values()
    )
    db.flush()
    return result


def run(workspace_id, apply):
    settings = get_settings()
    options = (
        {"connect_timeout": 10}
        if settings.database_url.startswith("postgresql")
        else {}
    )
    engine = create_engine(
        settings.database_url, hide_parameters=True, connect_args=options
    )
    try:
        with Session(engine) as db, db.begin():
            if engine.dialect.name == "postgresql":
                db.execute(text("SET LOCAL lock_timeout = '5s'"))
                db.execute(text("SET LOCAL statement_timeout = '30000ms'"))
            workspace = db.scalar(
                select(Workspace).where(Workspace.id == workspace_id).with_for_update()
            )
            if workspace is None or "synthetic" not in workspace.name.lower():
                raise ValueError("Select an explicitly synthetic demo workspace")
            result = seed_workspace_profiles(db, workspace, apply=apply)
            print(json.dumps({"apply": apply, **result}, ensure_ascii=False))
    finally:
        engine.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=UUID, required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    run(args.workspace, args.apply)
