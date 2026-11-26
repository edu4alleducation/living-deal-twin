import pytest

from app.api.web_sessions import _return_path
from app.errors import APIError


@pytest.mark.parametrize("view", ["delivery", "requirements", "trade", "evidence"])
def test_twin_views_resume_after_sign_in(view):
    path = f"/twins/10000000-0000-4000-8000-000000000001?view={view}"
    assert _return_path(path) == path


@pytest.mark.parametrize("view", ["https://example.com", "delivery&redirect=https://example.com", "unknown"])
def test_twin_view_returns_reject_unrecognized_queries(view):
    with pytest.raises(APIError):
        _return_path(f"/twins/10000000-0000-4000-8000-000000000001?view={view}")
