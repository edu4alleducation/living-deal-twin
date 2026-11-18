from uuid import uuid4

import httpx
import jwt
import pytest

from app.auth import verify_supabase_session
from app.config import Settings
from app.errors import APIError


def test_supabase_token_is_verified_by_its_own_project(monkeypatch) -> None:
    subject = str(uuid4())
    project = "https://example.supabase.co"
    settings = Settings(supabase_url=project, supabase_publishable_key="test-publishable")
    token = jwt.encode(
        {
            "iss": f"{project}/auth/v1",
            "sub": subject,
            "aud": "authenticated",
            "role": "authenticated",
        },
        "s" * 32,
    )
    seen = []

    def user_request(url, **kwargs):
        seen.append(url)
        assert kwargs["headers"]["Authorization"] == f"Bearer {token}"
        return httpx.Response(200, json={"id": subject}, request=httpx.Request("GET", url))

    monkeypatch.setattr("app.auth.httpx.get", user_request)
    assert verify_supabase_session(f"Bearer {token}", settings) == subject
    assert seen == [f"{project}/auth/v1/user"]

    def rejected(url, **kwargs):
        return httpx.Response(401, request=httpx.Request("GET", url))

    monkeypatch.setattr("app.auth.httpx.get", rejected)
    with pytest.raises(APIError) as error:
        verify_supabase_session(f"Bearer {token}", settings)
    assert error.value.status_code == 401
