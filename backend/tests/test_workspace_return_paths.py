import pytest

from app.api.web_sessions import _return_path
from app.errors import APIError

PRODUCT = "/knowledge/products/00000000-0000-4000-8000-000000000012"
COMPANY_TWIN = (
    "/twins/10000000-0000-4000-8000-000000000001?from_company=00000000-0000-4000-8000-000000000011"
)


@pytest.mark.parametrize(
    "path",
    [
        PRODUCT,
        COMPANY_TWIN,
        "/?deal=10000000-0000-4000-8000-000000000001",
        "/?chat=10000000-0000-4000-8000-000000000001",
        "/settings/team",
        "/settings/responsibilities",
        "/settings/rules",
        "/settings/workspace",
        "/settings/connections",
        "/schedule",
    ],
)
def test_new_workspace_routes_can_resume_after_sign_in(path):
    assert _return_path(path) == path


@pytest.mark.parametrize(
    "path",
    [
        "https://example.com",
        "//example.com",
        "/knowledge/products/../../api",
        "/knowledge/products/not-a-uuid",
        "/settings/unknown",
        PRODUCT + "?return_to=https://example.com",
        "/twins/demo?from_company=https://example.com",
        "/?chat=https://example.com",
    ],
)
def test_sign_in_return_paths_remain_limited_to_known_workspace_routes(path):
    with pytest.raises(APIError) as caught:
        _return_path(path)
    assert caught.value.status_code == 400
