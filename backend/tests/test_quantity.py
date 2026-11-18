from app.domain.quantity import compare_quantity


def test_quantity_preview_does_not_create_eligibility():
    result = compare_quantity(
        baseline=600, accepted=[200], hypothetical=0, threshold=700, applicability="unresolved"
    )
    assert result.units == 800
    assert result.comparison_passes
    assert result.status == "unresolved"


def test_applicable_quantity_threshold_is_inclusive():
    result = compare_quantity(
        baseline=600, accepted=[], hypothetical=100, threshold=700, applicability="applicable"
    )
    assert result.status == "met"
    assert result.comparison_passes
