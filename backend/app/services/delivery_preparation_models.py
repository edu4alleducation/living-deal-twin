"""Optional preparation records stored with the order or individual release."""

from datetime import date
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, StringConstraints, model_validator

from app.api.schemas import StrictModel
from app.services.quote_catalogue import CURRENCY, MONEY

Text = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]
Code = Annotated[str, StringConstraints(strip_whitespace=True, max_length=80)]
Measurement = Annotated[Decimal, Field(gt=0, le=100000, max_digits=9, decimal_places=3)]
Quantity = Annotated[int, Field(ge=1, le=9999999)]


class InspectionItem(StrictModel):
    title: Code = ""
    instruction: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    requirement_id: UUID | None = None
    procedure_document_id: UUID | None = None
    result: Literal["pending", "passed", "failed", "not_applicable"] = "pending"
    observation: Text = ""


class InspectionChecklist(StrictModel):
    reviewed: bool = False
    notes: Text = ""
    items: list[InspectionItem] = Field(default_factory=list, max_length=60)


class ShipmentLine(StrictModel):
    sku: Code
    description: Text
    quantity: Quantity
    unit_price: MONEY | None = None
    unit: Code = "pcs"
    hs_code: Code = ""
    origin: Code = ""


class PackageItem(StrictModel):
    sku: Code = ""
    description: Text = ""
    quantity: Quantity = 1
    serials: Text = ""


class ShipmentPackage(StrictModel):
    mark: Code = ""
    kind: Code = ""
    length_cm: Measurement | None = None
    width_cm: Measurement | None = None
    height_cm: Measurement | None = None
    net_kg: Measurement | None = None
    gross_kg: Measurement | None = None
    items: list[PackageItem] = Field(default_factory=list, max_length=30)
    checked: bool = False

    @model_validator(mode="after")
    def check_weights(self):
        if self.gross_kg is not None and self.net_kg is not None and self.gross_kg < self.net_kg:
            raise ValueError("毛重不能小于净重")
        return self


class DispatchDraft(StrictModel):
    seller_address: Text = ""
    buyer_address: Text = ""
    ship_to_address: Text = ""
    consignee: Text = ""
    shipper: Text = ""
    transport_mode: Code = ""
    carrier: Text = ""
    transport_reference: Code = ""
    origin_location: Text = ""
    seller_tax_id: Code = ""
    buyer_tax_id: Code = ""
    authorised_by: Code = ""
    order_reference: Code = ""
    currency: CURRENCY | None = None
    delivery_term: Code = ""
    delivery_place: Text = ""
    payment_terms: Text = ""
    freight_charge: MONEY | None = None
    insurance_charge: MONEY | None = None
    dispatch_date: date | None = None
    lines: list[ShipmentLine] = Field(default_factory=list, max_length=30)
    packages: list[ShipmentPackage] = Field(default_factory=list, max_length=60)


class DispatchIssue(StrictModel):
    number: int = Field(ge=1)
    reference: Code
    issued_on: date
    release_number: int | None = None
    seller: Text
    buyer: Text
    quotation_reference: Code = ""
    shipment: DispatchDraft
    provisional: bool = False


class DeliveryPreparation(StrictModel):
    revision: int
    inspection: InspectionChecklist
    dispatch: DispatchDraft
    quotation_reference: str = ""
    planned_dispatch_date: date | None = None
    locked_prices: bool = False
    locked_freight: bool = False
    issues: list[DispatchIssue]
    procedures: dict[UUID, str] = Field(default_factory=dict)
