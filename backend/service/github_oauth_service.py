from dataclasses import dataclass
import json
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from core.exceptions import AuthError, ServiceUnavailableError
from core.logging import get_logger

logger = get_logger(__name__)

GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize"
GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token"
GITHUB_USER_URL = "https://api.github.com/user"
GITHUB_EMAILS_URL = "https://api.github.com/user/emails"


@dataclass(frozen=True, slots=True)
class GitHubRuntimeConfig:
    enabled: bool = False
    client_id: str | None = None
    client_secret: str | None = None
    redirect_uri: str | None = None

    @property
    def is_ready(self) -> bool:
        return bool(self.enabled and self.client_id and self.client_secret)


@dataclass(frozen=True, slots=True)
class GitHubProfile:
    github_id: int
    login: str
    display_name: str | None
    avatar_url: str | None
    verified_email: str | None


def _http_json(
    url: str,
    *,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    form_data: dict[str, str] | None = None,
) -> object:
    req_headers = {
        "Accept": "application/json",
        "User-Agent": "vllm-ascend-dashboard",
        **(headers or {}),
    }
    data = urlencode(form_data).encode("utf-8") if form_data is not None else None
    if data is not None:
        req_headers["Content-Type"] = "application/x-www-form-urlencoded"
    request = Request(url, data=data, headers=req_headers, method=method)
    try:
        with urlopen(request, timeout=10) as response:
            return json.loads(response.read().decode("utf-8"))
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as error:
        logger.error("auth.github.http_failed", url=url, reason=str(error))
        raise ServiceUnavailableError("auth.github_unavailable") from error


class GitHubOAuthService:
    def build_authorize_url(
        self,
        config: GitHubRuntimeConfig,
        *,
        state: str,
        redirect_uri: str,
    ) -> str:
        if not config.is_ready:
            raise ServiceUnavailableError("auth.github_not_configured")
        params = urlencode(
            {
                "client_id": config.client_id,
                "redirect_uri": config.redirect_uri or redirect_uri,
                "scope": "read:user user:email",
                "state": state,
            }
        )
        return f"{GITHUB_AUTHORIZE_URL}?{params}"

    def fetch_profile_by_code(
        self,
        config: GitHubRuntimeConfig,
        code: str,
        *,
        redirect_uri: str,
    ) -> GitHubProfile:
        if not config.is_ready:
            raise ServiceUnavailableError("auth.github_not_configured")

        token_payload = _http_json(
            GITHUB_TOKEN_URL,
            method="POST",
            form_data={
                "client_id": config.client_id or "",
                "client_secret": config.client_secret or "",
                "code": code,
                "redirect_uri": config.redirect_uri or redirect_uri,
            },
        )
        if not isinstance(token_payload, dict) or not token_payload.get("access_token"):
            logger.warning("auth.github.token_exchange_failed")
            raise AuthError("auth.github_login_failed")

        access_token = str(token_payload["access_token"])
        auth_headers = {"Authorization": f"Bearer {access_token}"}

        user_payload = _http_json(GITHUB_USER_URL, headers=auth_headers)
        if not isinstance(user_payload, dict) or not user_payload.get("id") or not user_payload.get("login"):
            raise AuthError("auth.github_login_failed")

        verified_email = self._fetch_primary_verified_email(auth_headers)

        return GitHubProfile(
            github_id=int(user_payload["id"]),
            login=str(user_payload["login"]),
            display_name=str(user_payload["name"]).strip() if user_payload.get("name") else None,
            avatar_url=str(user_payload["avatar_url"]) if user_payload.get("avatar_url") else None,
            verified_email=verified_email,
        )

    def _fetch_primary_verified_email(self, auth_headers: dict[str, str]) -> str | None:
        try:
            emails_payload = _http_json(GITHUB_EMAILS_URL, headers=auth_headers)
        except ServiceUnavailableError:
            return None
        if not isinstance(emails_payload, list):
            return None
        for item in emails_payload:
            if isinstance(item, dict) and item.get("primary") and item.get("verified") and item.get("email"):
                return str(item["email"]).strip().lower()
        for item in emails_payload:
            if isinstance(item, dict) and item.get("verified") and item.get("email"):
                return str(item["email"]).strip().lower()
        return None
