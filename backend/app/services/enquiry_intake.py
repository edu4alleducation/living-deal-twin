"""Buyer enquiry preparation shared by website and Feishu intake."""

from __future__ import annotations

import re
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth import Identity
from app.config import Settings
from app.db.models import Company, Product, Workspace
from app.integrations import compliance_library
from app.integrations.due_diligence import assess, eu_fire_pump_conformity, market_key, market_label
from app.integrations.feishu_documents import Enquiry, review_catalog_documents
from app.integrations.import_clearance import EU, assess_clearance
from app.integrations.providers import ProviderClient
from app.services.documents import ParsedEvidence
from app.services.news_evidence import NEWS_TRANSLATION_CACHE


def prepare_enquiry(
    db: Session,
    settings: Settings,
    identity: Identity,
    provider: ProviderClient,
    parsed: ParsedEvidence,
    enquiry: Enquiry | None,
    workspace: Workspace | None,
) -> tuple[Any, dict[str, Any]]:
    compliance_scan = None
    product = ""
    if enquiry:
        product = next(
            (
                item.model
                for item in [
                    enquiry.criterion,
                    *enquiry.additional_criteria,
                    *enquiry.documents,
                ]
                if item and item.model
            ),
            "",
        )
    product_description = enquiry.product_description if enquiry else None
    simulated = "SIMULATED BUYER ENQUIRY" in (parsed.passage or "").splitlines()
    from app.services.purchase_schedule import parse_purchase_lines

    measures = ([enquiry.criterion] if enquiry and enquiry.criterion else []) + (
        enquiry.additional_criteria if enquiry else []
    )
    models = list(
        dict.fromkeys(
            [product]
            + [item.model for item in measures]
            + [item.model for item in (enquiry.documents if enquiry else []) if item.model]
            + [item["model"] for item in parse_purchase_lines(parsed)]
        )
    )
    sku_keys = [sku.casefold() for sku in models if sku]
    products = (
        db.execute(
            select(Product, Company.is_our_company)
            .join(Company, Company.id == Product.manufacturer_company_id)
            .where(
                Product.workspace_id == identity.workspace_id,
                Company.workspace_id == identity.workspace_id,
                func.lower(Product.sku).in_(sku_keys),
            )
        ).all()
        if sku_keys
        else []
    )
    demo_company = (
        (workspace.setup or {}).get("demo_catalog_company_id") if simulated and workspace else None
    )
    matched = []
    for sku in sku_keys:
        entries = [(row, ours) for row, ours in products if row.sku.casefold() == sku]
        preferred = [
            row
            for row, _ in entries
            if str(row.manufacturer_company_id) == demo_company
            and row.attributes_json.get("feishu_simulation") is True
        ]
        eligible = (
            preferred
            or [row for row, ours in entries if ours]
            or [
                row
                for row, ours in entries
                if simulated and row.attributes_json.get("feishu_simulation") is True
            ]
        )
        if len(eligible) == 1 and (
            not matched or eligible[0].manufacturer_company_id == matched[0].manufacturer_company_id
        ):
            matched.append(eligible[0])
    catalog_product = matched[0] if matched else None
    other_catalog_products = tuple(matched[1:])
    catalog_reports = {}
    for item in matched:
        product_description = product_description or item.name
        # Locate evidence only for models with a technical proof requested.
        criteria = tuple(row for row in measures if row.model.casefold() == item.sku.casefold())
        documents = tuple(
            row for row in (enquiry.documents if enquiry else ())
            if not row.model or row.model.casefold() == item.sku.casefold()
        )
        if criteria or documents:
            catalog_reports.update(
                review_catalog_documents(
                    db,
                    identity,
                    item.id,
                    provider,
                    criteria=criteria,
                    requested_documents=documents,
                )
            )
    jurisdiction = db.scalar(
        select(Company.jurisdiction).where(
            Company.workspace_id == identity.workspace_id,
            Company.id == catalog_product.manufacturer_company_id
            if catalog_product is not None
            else Company.is_our_company.is_(True),
        )
    ) if enquiry else None
    origin = "中国" if jurisdiction == "CN" else (jurisdiction or "")
    export_scope = f"{origin} 出口 " if origin else ""
    research = (
        provider.zhihu(
            f"{export_scope}{enquiry.country} 进口 {product_description or product} 合规 许可证 申报及证明材料", 5
        )
        if enquiry
        else None
    )
    checks = None
    if enquiry and getattr(settings, "feishu_due_diligence", True):
        buyer_leis = set(
            re.findall(
                r"(?:\bBuyer(?:'s)?\s+LEI|买方\s*LEI)\s*[:：]\s*([A-Z0-9]{18}[0-9]{2})\b",
                parsed.passage or "",
                re.IGNORECASE,
            )
        )
        checks = assess(
            provider,
            enquiry.buyer,
            origin,
            enquiry.country,
            product_description or "",
            buyer_lei=next(iter(buyer_leis)).upper() if len(buyer_leis) == 1 else None,
            simulated=simulated,
            buyer_contact=enquiry.buyer_contact,
            translation_cache=(workspace.setup or {}).get(NEWS_TRANSLATION_CACHE)
            if workspace else None,
        )
        if clearance := assess_clearance(
            provider, origin, enquiry.country, parsed.passage or ""
        ):
            checks.append(clearance)
        if conformity := eu_fire_pump_conformity(enquiry.country, parsed.passage or ""):
            checks.append(conformity)
        industry = (catalog_product.attributes_json or {}).get("industry") if catalog_product else None
        gap_context = (
            db, provider, identity.workspace_id, checks, origin, enquiry.country,
            industry if isinstance(industry, str) else None, product_description or product,
        )
        researched = compliance_library.suggest_uncovered_requirements(*gap_context, research)
        if researched == checks and compliance_library.open_research_checks(checks) and provider.analysis_ready():
            market = market_label(enquiry.country)
            region = "欧盟 " if market_key(enquiry.country).upper() in EU and market != "欧盟" else ""
            adjacent = provider.zhihu(
                f"{region}{market} 进口 {product_description or product} 包装 标签 运输 合规证明", 5,
            )
            researched = compliance_library.suggest_uncovered_requirements(*gap_context, adjacent)
        checks = [*researched, *compliance_library.learned_rule_checks(
            db, provider, identity.workspace_id, origin=origin, destination=enquiry.country,
            industry=industry if isinstance(industry, str) else None,
            product=product_description or product, enquiry=parsed.passage or "",
        )]
        compliance_scan = compliance_library.scan(
            db,
            origin,
            enquiry.country,
            parsed.passage or "",
        )
    return research, {
        "checks": checks,
        "catalog_reports": catalog_reports,
        "catalog_product": catalog_product,
        "other_catalog_products": other_catalog_products,
        "simulated": simulated,
        "compliance_scan": compliance_scan,
    }
