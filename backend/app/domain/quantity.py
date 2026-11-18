from dataclasses import dataclass
from typing import Literal

Status = Literal["met", "not_met", "unresolved", "not_applicable"]


@dataclass(frozen=True)
class QuantityComparison:
    units: int
    threshold: int
    comparison_passes: bool
    status: Status

    @property
    def explanation(self) -> str:
        result = "meets" if self.comparison_passes else "falls below"
        sentence = f"{self.units} documented units {result} the {self.threshold}-unit comparison."
        if self.status == "unresolved":
            return f"{sentence} Clause or lot applicability remains unresolved."
        if self.status == "not_applicable":
            return f"{sentence} This clause does not apply to the selected lot."
        return sentence


def compare_quantity(
    *, baseline: int, accepted: list[int], hypothetical: int, threshold: int, applicability: str
) -> QuantityComparison:
    units = baseline + sum(accepted) + hypothetical
    passes = units >= threshold
    if applicability == "applicable":
        status: Status = "met" if passes else "not_met"
    elif applicability == "not_applicable":
        status = "not_applicable"
    else:
        status = "unresolved"
    return QuantityComparison(units, threshold, passes, status)
