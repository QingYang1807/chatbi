"""Verify the public ChatBI sign-in boundary without user credentials or cookies."""
import http.client
import json
import ssl
import sys
import time
from urllib.parse import parse_qs, urljoin, urlsplit

SITE = "https://chatbi.qingyang.ai"
LOGIN = "https://auth.qingyang.ai/realms/qingyang/protocol/openid-connect/auth"


def check(url, label, status):
    target = urlsplit(url)
    print(f"{label} ...", end=" ", flush=True)
    start = time.monotonic()
    conn = http.client.HTTPSConnection(target.netloc, timeout=15, context=ssl.create_default_context())
    try:
        conn.connect()
        connected = time.monotonic()
        expiry = conn.sock.getpeercert()["notAfter"]
        path = target.path + ("?" + target.query if target.query else "")
        conn.request("GET", path, headers={"User-Agent": "ChatBI public check"})
        response = conn.getresponse()
        headers_at = time.monotonic()
        body = response.read(512 * 1024)
        print(f"HTTP {response.status} TLS until {expiry} "
              f"connect={connected-start:.2f}s headers={headers_at-connected:.2f}s "
              f"total={time.monotonic()-start:.2f}s", flush=True)
        if response.status != status:
            raise ValueError()
        if status == 302 and "no-store" not in response.getheader("Cache-Control", ""):
            raise ValueError()
        return response.getheader("Location", ""), body
    finally:
        conn.close()


def run():
    _, health = check(SITE + "/healthz", "health", 200)
    if json.loads(health).get("status") != "ok":
        raise ValueError()
    check(SITE + "/api/auth/session", "anonymous-session", 401)
    check(SITE + "/api/workspace", "anonymous-workspace", 401)
    loc, _ = check(SITE + "/", "home", 302)
    if urljoin(SITE, loc) != SITE + "/auth/login":
        raise ValueError()
    redirect, _ = check(SITE + "/auth/login", "login", 302)
    if redirect.split("?", 1)[0] != LOGIN:
        raise ValueError()
    params = parse_qs(urlsplit(redirect).query)
    for name, value in {
        "client_id": "qingyang-chatbi",
        "redirect_uri": SITE + "/auth/callback",
        "response_type": "code",
        "code_challenge_method": "S256",
    }.items():
        if params.get(name) != [value]:
            raise ValueError()
    if not all(params.get(k) for k in ("nonce", "state", "code_challenge")):
        raise ValueError()
    _, html = check(redirect, "identity", 200)
    if b"<form" not in html.lower() or b"password" not in html.lower():
        raise ValueError()
    print("Anonymous API, redirects, PKCE and login form passed. No credentials submitted.")


if __name__ == "__main__":
    try:
        run()
    except ssl.SSLCertVerificationError as error:
        sys.exit(f"TLS verification failed (code {error.verify_code})")
    except Exception as error:
        # HTTP errors may contain the full OIDC redirect. Never log the URL or body.
        sys.exit(f"Public check failed ({type(error).__name__})")
