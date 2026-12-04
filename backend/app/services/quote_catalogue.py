"""Workspace sales defaults and market-specific overrides."""

import base64
import json
from decimal import Decimal
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from typing import Annotated
from uuid import UUID, uuid4

from PIL import Image, UnidentifiedImageError
from pydantic import Field, StringConstraints
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.schemas import StrictModel
from app.db.models import Company, Product, Workspace
from app.errors import APIError

SETUP_KEY = "quote_catalogue"
DATA = Path(__file__).resolve().parents[1] / "data" / "quotation"
DEFAULT_LOGO = DATA / "hualan-logo.png"
MONEY = Annotated[Decimal, Field(ge=0, max_digits=12, decimal_places=3)]
CURRENCY = Annotated[str, StringConstraints(pattern=r"^[A-Z]{3}$")]
REGION = Annotated[str, StringConstraints(pattern=r"^[A-Z]{2}$")]
# For markets using more than one language, choose one local quote default.
LOCAL_LANGUAGES = {
    "AD": "ca",
    "AL": "sq",
    "AM": "hy",
    "AT": "de",
    "AZ": "az",
    "BA": "bs",
    "BE": "nl",
    "BG": "bg",
    "BN": "ms",
    "BY": "be",
    "CH": "de",
    "CN": "zh-Hans",
    "CY": "el",
    "CZ": "cs",
    "DE": "de",
    "DK": "da",
    "EE": "et",
    "ES": "es",
    "FI": "fi",
    "FR": "fr",
    "GB": "en",
    "GE": "ka",
    "GR": "el",
    "HK": "zh-Hant",
    "HR": "hr",
    "HU": "hu",
    "ID": "id",
    "IE": "en",
    "IS": "is",
    "IT": "it",
    "KH": "km",
    "KZ": "kk",
    "LA": "lo",
    "LI": "de",
    "LT": "lt",
    "LU": "fr",
    "LV": "lv",
    "MC": "fr",
    "MD": "ro",
    "ME": "sr-Latn",
    "MK": "mk",
    "MM": "my",
    "MO": "zh-Hant",
    "MT": "mt",
    "MY": "ms",
    "NL": "nl",
    "NO": "nb",
    "PH": "fil",
    "PL": "pl",
    "PT": "pt",
    "RO": "ro",
    "RS": "sr-Latn",
    "RU": "ru",
    "SE": "sv",
    "SG": "en",
    "SI": "sl",
    "SK": "sk",
    "SM": "it",
    "TH": "th",
    "TL": "pt",
    "TR": "tr",
    "UA": "uk",
    "US": "en",
    "VA": "it",
    "VN": "vi",
    "XK": "sq",
}


class Market(StrictModel):
    code: str
    names: list[str]
    currency: str
    prices: dict[str, int]


class PriceChange(StrictModel):
    revision: str
    product_id: UUID
    market: REGION
    currency: CURRENCY
    unit_price: MONEY


class PriceChangeValue(StrictModel):
    currency: CURRENCY
    unit_price: MONEY


class ProductPrices(StrictModel):
    id: UUID
    sku: str
    name: str
    overrides: dict[str, PriceChangeValue] = Field(default_factory=dict)


class Catalogue(StrictModel):
    revision: str
    markets: list[Market]
    products: list[ProductPrices]
    has_logo: bool
    default_logo: bool
    seeded: bool


@lru_cache(maxsize=1)
def markets() -> dict[str, Market]:
    entries = [
        Market.model_validate(row) for row in json.loads((DATA / "markets.json").read_text())
    ]
    return {entry.code: entry for entry in entries}


def market_code(*values: str | None) -> str | None:
    for value in values:
        if not value:
            continue
        code = value.strip().upper()
        if code in markets():
            return code
        for entry in markets().values():
            if any(name.casefold() == value.strip().casefold() for name in entry.names):
                return entry.code
    return None


def default_languages(market: str | None) -> list[str]:
    local = LOCAL_LANGUAGES.get(market or "", "en")
    if local.startswith("zh-"):
        return [local, "en"]
    return list(dict.fromkeys([local, "en", "zh-Hans"]))


def company(db: Session, workspace: Workspace, company_id: UUID) -> Company:
    row = db.scalar(
        select(Company).where(
            Company.id == company_id,
            Company.workspace_id == workspace.id,
            Company.is_our_company.is_(True),
        )
    )
    if row is None:
        raise APIError(404, "not_found", "未找到本工作区的公司资料。")
    return row


def is_hualan(workspace: Workspace, company: Company) -> bool:
    return (workspace.setup or {}).get("demo_catalog_company_id") == str(
        company.id
    ) or company.legal_name.strip().casefold().rstrip(".") == "hualan pump systems ltd"


def _company_state(workspace: Workspace, company_id: UUID) -> dict:
    return (workspace.setup or {}).get(SETUP_KEY, {}).get(str(company_id), {})


def revision(workspace: Workspace, company_id: UUID) -> str:
    setup = workspace.setup or {}
    return (
        f"{setup.get('generation', 0)}:{_company_state(workspace, company_id).get('version', '0')}"
    )


def logo(workspace: Workspace, seller: Company) -> bytes | None:
    saved = _company_state(workspace, seller.id).get("logo")
    return (
        base64.b64decode(saved)
        if saved
        else DEFAULT_LOGO.read_bytes()
        if is_hualan(workspace, seller)
        else None
    )


def prices(
    workspace: Workspace, seller: Company, product: Product, market: str
) -> PriceChangeValue | None:
    entry = markets().get(market)
    if entry is None:
        return None
    override = (
        _company_state(workspace, seller.id).get("prices", {}).get(str(product.id), {}).get(market)
    )
    if override:
        return PriceChangeValue.model_validate(override)
    amount = entry.prices.get(product.sku.upper()) if is_hualan(workspace, seller) else None
    return None if amount is None else PriceChangeValue(currency=entry.currency, unit_price=amount)


def view(db: Session, workspace: Workspace, seller: Company) -> Catalogue:
    state = _company_state(workspace, seller.id)
    products = db.scalars(
        select(Product)
        .where(
            Product.workspace_id == workspace.id,
            Product.manufacturer_company_id == seller.id,
        )
        .order_by(Product.sku)
    ).all()
    default = is_hualan(workspace, seller) and not state.get("logo")
    return Catalogue(
        revision=revision(workspace, seller.id),
        markets=list(markets().values()),
        has_logo=default or bool(state.get("logo")),
        default_logo=default,
        seeded=is_hualan(workspace, seller),
        products=[
            ProductPrices(
                id=product.id,
                sku=product.sku,
                name=product.name,
                overrides=state.get("prices", {}).get(str(product.id), {}),
            )
            for product in products
        ],
    )


def _save(workspace: Workspace, seller: Company, base: str, **changes) -> None:
    if revision(workspace, seller.id) != base:
        raise APIError(409, "catalogue_changed", "公司报价资料已更新，请刷新后重试。")
    setup = workspace.setup or {}
    settings = setup.get(SETUP_KEY, {})
    workspace.setup = {
        **setup,
        SETUP_KEY: {
            **settings,
            str(seller.id): {
                **_company_state(workspace, seller.id),
                **changes,
                "version": str(uuid4()),
            },
        },
    }


def save_price(db: Session, workspace: Workspace, seller: Company, body: PriceChange) -> Catalogue:
    product = db.scalar(
        select(Product).where(
            Product.id == body.product_id,
            Product.workspace_id == workspace.id,
            Product.manufacturer_company_id == seller.id,
        )
    )
    if product is None or body.market not in markets():
        raise APIError(422, "invalid_market_price", "请选择公司产品及有效市场。")
    existing = _company_state(workspace, seller.id).get("prices", {})
    product_key = str(product.id)
    price = PriceChangeValue(currency=body.currency, unit_price=body.unit_price)
    _save(
        workspace,
        seller,
        body.revision,
        prices={
            **existing,
            product_key: {
                **existing.get(product_key, {}),
                body.market: price.model_dump(mode="json"),
            },
        },
    )
    return view(db, workspace, seller)


def save_logo(workspace: Workspace, seller: Company, base: str, data: bytes) -> None:
    try:
        if len(data) > 2_000_000:
            raise ValueError
        with Image.open(BytesIO(data)) as original:
            if (
                original.format not in {"PNG", "JPEG", "WEBP"}
                or original.width * original.height > 12_000_000
            ):
                raise ValueError
            image = original.convert("RGBA")
        image.thumbnail((600, 240), Image.Resampling.LANCZOS)
        buffer = BytesIO()
        image.save(buffer, "PNG", optimize=True)
    except (ValueError, OSError, UnidentifiedImageError, Image.DecompressionBombError):
        raise APIError(
            422, "invalid_logo", "请上传不超过 2 MB 的 PNG、JPG 或 WebP 图片。"
        ) from None
    _save(workspace, seller, base, logo=base64.b64encode(buffer.getvalue()).decode("ascii"))
