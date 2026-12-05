from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, StringConstraints, model_validator

from app.api.schemas import StrictModel
from app.services.quote_catalogue import CURRENCY, MONEY, REGION

Language = Annotated[str, StringConstraints(pattern=r"^[a-z]{2,3}(?:-[A-Za-z]{4})?$")]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
LineText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=240)]
Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=700)]


class SalesLine(StrictModel):
    sku: ShortText
    quantity: int = Field(ge=1, le=9999999)
    unit_price: MONEY | None = None
    description: LineText = ""


class FreightOption(StrictModel):
    carrier: ShortText
    cost: MONEY
    transit_days: int = Field(ge=1, le=365)
    valid_to: date


class QuoteFreight(StrictModel):
    options: list[FreightOption] = Field(default_factory=list, max_length=5)
    selected: int | None = Field(default=None, ge=0)
    charge: MONEY | None = None

    @model_validator(mode="after")
    def selected_option_exists(self):
        if self.selected is not None and self.selected >= len(self.options):
            raise ValueError("Select an existing freight option")
        return self

    @property
    def option(self) -> FreightOption | None:
        return self.options[self.selected] if self.selected is not None else None


class SalesTerms(StrictModel):
    market: REGION | None = None
    currency: CURRENCY | None = None
    lines: list[SalesLine] = Field(default_factory=list, max_length=12)
    languages: list[Language] = Field(min_length=1, max_length=12)
    validity_days: int | None = Field(default=14, ge=1, le=365)
    delivery_term: Literal[
        "EXW", "FCA", "CPT", "CIP", "DAP", "DPU", "DDP", "FAS", "FOB", "CFR", "CIF"
    ] = "DAP"
    delivery_place: LineText = ""
    deposit_percent: int = Field(default=30, ge=0, le=100)
    balance_due: Literal["factory_inspection", "shipment_documents"] = "factory_inspection"
    freight: QuoteFreight | None = None
    notes: dict[Language, Note] = Field(default_factory=dict, max_length=12)

    @model_validator(mode="after")
    def distinct(self):
        if len(set(self.languages)) != len(self.languages):
            raise ValueError("Only one PDF per language")
        if len({line.sku.casefold() for line in self.lines}) != len(self.lines):
            raise ValueError("Use one quote line per model")
        if set(self.notes) - set(self.languages):
            raise ValueError("Provide notes only for selected languages")
        return self


class SalesDraft(StrictModel):
    terms: SalesTerms
    catalogue_revision: str


class SalesIssue(StrictModel):
    reference: str
    number: int
    issued_at: datetime
    valid_to: date | None
    terms: SalesTerms
    documents: dict[Language, UUID]


class SalesOffer(StrictModel):
    base_revision: int
    buyer: str
    seller: str
    reference: str
    next_number: int
    draft: SalesDraft | None
    defaults: SalesTerms
    offers: list[SalesIssue]
    supported_languages: list[Language]
    catalogue: dict[str, dict[str, dict[str, str]]]
    default_languages_by_market: dict[str, list[Language]]
