import pytest

from app.api.web_sessions import _return_path
from app.errors import APIError


@pytest.mark.parametrize("path", ["/", "/compliance"])
def test_home_and_compliance_are_authorized_sign_in_return_destinations(path):
    assert _return_path(path) == path


@pytest.mark.parametrize(
    "path", ["//example.com", "/?next=https://example.com", "/\\example.com", "/api/v1/session"]
)
def test_home_return_does_not_allow_external_or_unknown_destinations(path):
    with pytest.raises(APIError):
        _return_path(path)
