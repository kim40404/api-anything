#!/usr/bin/env python3
"""Zero-dependency Python 3.9+ HAR inspector and generated client.py validator/runner."""
from __future__ import annotations

import argparse
import base64
import http.server
import importlib.util
import json
import os
import re
import sys
import tempfile
import threading
import urllib.parse
from pathlib import Path
from typing import Any

STATIC_EXT = re.compile(r"\.(?:js|mjs|cjs|css|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|map|mp4|webm)$", re.I)
TRACKER_HOST = re.compile(r"(?:google-analytics|googletagmanager|doubleclick|segment\.io|sentry\.io|mixpanel|hotjar)", re.I)
AUTH_HEADERS = {"authorization", "cookie", "x-api-key", "api-key", "x-auth-token", "x-access-token", "x-csrf-token"}
SENSITIVE_QUERY = re.compile(
    r"^(?:api_?key|key|token|access_token|refresh_token|auth|authorization|sig|signature|session|sid|password|secret|code)$",
    re.I,
)
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
HEX_ID_RE = re.compile(r"^[0-9a-f]{12,}$", re.I)


def _normalize_segment(seg: str) -> str:
    if seg.isdigit() or UUID_RE.match(seg) or (HEX_ID_RE.match(seg) and any(c.isdigit() for c in seg)):
        return "{id}"
    if DATE_RE.match(seg):
        return "{date}"
    return seg


def _decode_json(content: dict[str, Any] | None) -> Any:
    if not content:
        return None
    text = content.get("text")
    if not text or not isinstance(text, str):
        return None
    if content.get("encoding") == "base64":
        try:
            text = base64.b64decode(text).decode("utf-8", errors="replace")
        except Exception:
            return None
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return None


def inspect_har(har_path: Path, include_hosts: set[str] | None = None) -> dict[str, Any]:
    """Inspect a HAR 1.2 archive without persisting or returning any raw credential values."""
    doc = json.loads(har_path.read_text(encoding="utf-8"))
    entries = doc.get("log", {}).get("entries", [])
    grouped: dict[str, dict[str, Any]] = {}
    auth_found: set[str] = set()
    api_calls = 0

    for entry in entries:
        req = entry.get("request", {})
        res = entry.get("response", {})
        method = str(req.get("method", "GET")).upper()
        url = str(req.get("url", ""))
        status = int(res.get("status", 0) or 0)
        if method == "OPTIONS" or status >= 500 or not url.startswith(("http://", "https://")):
            continue
        parsed = urllib.parse.urlsplit(url)
        host = (parsed.hostname or "").lower()
        if not host or TRACKER_HOST.search(host) or STATIC_EXT.search(parsed.path):
            continue
        if include_hosts and host not in include_hosts:
            continue

        mime = str(res.get("content", {}).get("mimeType", "")).lower()
        res_json = _decode_json(res.get("content"))
        if "text/html" in mime or (res_json is None and "json" not in mime and status != 204):
            continue
        api_calls += 1

        for hdr in req.get("headers", ()):
            h_name = str(hdr.get("name", "")).lower()
            if h_name in AUTH_HEADERS:
                auth_found.add(h_name)
        for q_key, _ in urllib.parse.parse_qsl(parsed.query, keep_blank_values=True):
            if SENSITIVE_QUERY.match(q_key):
                auth_found.add(f"query:{q_key}")

        req_body = _decode_json(req.get("postData"))
        gql_op = None
        read_only = method == "GET"
        if isinstance(req_body, dict) and ("query" in req_body or "extensions" in req_body):
            gql_op = req_body.get("operationName") or "anonymous"
            query_src = str(req_body.get("query") or "")
            read_only = not bool(re.match(r"^\s*mutation\b", query_src))

        segs = [_normalize_segment(urllib.parse.unquote(s)) for s in parsed.path.split("/") if s]
        template = "/" + "/".join(segs)
        key = f"{method} {parsed.scheme}://{parsed.netloc}{template}" + (f" #{gql_op}" if gql_op else "")
        bucket = grouped.setdefault(
            key,
            {"method": method, "host": parsed.netloc, "path": template, "graphql": gql_op, "readOnly": read_only, "samples": 0},
        )
        bucket["samples"] += 1

    endpoints = sorted(grouped.values(), key=lambda e: (e["path"], e["method"], e["graphql"] or ""))
    return {"requests": len(entries), "apiCalls": api_calls, "endpoints": endpoints, "auth": sorted(auth_found)}


def load_generated_client(target: Path) -> tuple[Any, Path]:
    """Dynamically load a generated client.py module from a bundle directory or file path."""
    client_file = target / "client.py" if target.is_dir() else target
    if not client_file.is_file():
        raise FileNotFoundError(f"client.py not found at {client_file}")
    spec = importlib.util.spec_from_file_location("api_anything_generated_client", client_file)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to create module spec for {client_file}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod, client_file


def validate_bundle(target: Path) -> dict[str, Any]:
    """Validate structure, methods, and credential hygiene of a generated client.py."""
    mod, client_file = load_generated_client(target)
    for attr in ("Client", "ApiError", "ENDPOINTS", "create_client", "build_request"):
        if not hasattr(mod, attr):
            raise AssertionError(f"{client_file} is missing required export {attr!r}")
    source = client_file.read_text(encoding="utf-8")
    if re.search(r"Authorization[\"']?\s*:\s*[\"']Bearer\s+[A-Za-z0-9._-]{8,}", source):
        raise AssertionError(f"{client_file} appears to contain a hardcoded Bearer token")
    client = mod.create_client()
    methods = sorted(
        name for name in dir(client) if not name.startswith("_") and name not in ("call", "options") and callable(getattr(client, name))
    )
    return {"file": str(client_file), "endpoints": len(mod.ENDPOINTS), "methods": methods}


def run_self_test() -> int:
    """Self-contained verification for HAR inspection and generated Python client execution."""
    repo_root = Path(__file__).resolve().parent.parent
    with tempfile.TemporaryDirectory(prefix="api-anything-py-") as tmp:
        har_file = Path(tmp) / "sample.har"
        secret = "SUPER-SECRET-TOKEN-999"
        har_doc = {
            "log": {
                "version": "1.2",
                "entries": [
                    {"request": {"method": "GET", "url": "https://shop.test/app.js"}, "response": {"status": 200, "content": {"mimeType": "application/javascript", "text": "1"}}},
                    {"request": {"method": "GET", "url": "https://shop.test/api/v1/items/42?api_key=" + secret, "headers": [{"name": "Authorization", "value": f"Bearer {secret}"}]}, "response": {"status": 200, "content": {"mimeType": "application/json", "text": '{"id":42}'}}},
                    {"request": {"method": "POST", "url": "https://shop.test/graphql", "postData": {"text": '{"operationName":"GetCats","query":"query GetCats { cats { slug } }"}'}}, "response": {"status": 200, "content": {"mimeType": "application/json", "text": '{"data":{"cats":[]}}'}}},
                ],
            }
        }
        har_file.write_text(json.dumps(har_doc), encoding="utf-8")
        report = inspect_har(har_file)
        assert report["requests"] == 3 and report["apiCalls"] == 2, report
        assert len(report["endpoints"]) == 2, report
        assert secret not in json.dumps(report), "Inspector leaked secret value"
        assert report["auth"] == ["authorization", "query:api_key"], report["auth"]

    demo_client = repo_root / "examples" / "demo-shop" / "shop-api" / "client.py"
    if demo_client.is_file():
        info = validate_bundle(demo_client.parent)
        assert info["endpoints"] == 7, info

        class _Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, fmt: str, *args: Any) -> None:
                return

            def _send(self, code: int, payload: Any) -> None:
                raw = json.dumps(payload).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self) -> None:  # noqa: N802
                if self.path.startswith("/api/v1/products/103"):
                    return self._send(200, {"id": 103, "name": "Bika Ambon", "price": 60000})
                if self.path.startswith("/api/v1/products"):
                    return self._send(200, {"items": [{"id": 101}], "page": 1, "total": 1, "next": None})
                if self.path == "/api/v1/me":
                    if self.headers.get("Authorization") == "Bearer py-live-token":
                        return self._send(200, {"id": 7, "name": "Kim", "plan": "pro"})
                    return self._send(401, {"error": "unauthorized"})
                self._send(404, {"error": "not found"})

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                if self.path == "/graphql" and body.get("operationName") == "GetCategories":
                    return self._send(200, {"data": {"categories": [{"slug": "coffee", "name": "Kopi"}]}})
                self._send(201, {"cartId": "c-1", "total": 170000})

        httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            mod, _ = load_generated_client(demo_client)
            base_url = f"http://127.0.0.1:{httpd.server_address[1]}"
            anon = mod.Client(base_url=base_url, token="")
            assert anon.get_product(product_id=103)["name"] == "Bika Ambon"
            assert len(anon.list_products(page=1, limit=1)["items"]) == 1
            assert anon.get_categories(variables={"limit": 1})["data"]["categories"][0]["slug"] == "coffee"
            try:
                anon.get_me()
                raise AssertionError("Expected 401 ApiError")
            except mod.ApiError as err:
                assert err.status == 401
            authed = mod.Client(base_url=base_url, token="py-live-token")
            assert authed.get_me()["plan"] == "pro"
        finally:
            httpd.shutdown()
            httpd.server_close()

    print("✔ python/har_inspect.py self-test passed")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Inspect HAR archives and validate generated api-anything Python clients.")
    parser.add_argument("--self-test", action="store_true", help="Run built-in HAR & Python SDK self-tests")
    sub = parser.add_subparsers(dest="cmd")

    p_ins = sub.add_parser("inspect", help="Preview API endpoints & auth schemes in a HAR file")
    p_ins.add_argument("har", type=Path)
    p_ins.add_argument("--host", default="", help="Comma-separated host allowlist")
    p_ins.add_argument("--json", action="store_true", help="Emit JSON summary")

    p_val = sub.add_parser("validate", help="Validate a generated bundle directory or client.py")
    p_val.add_argument("target", type=Path)

    p_call = sub.add_parser("call", help="Invoke an endpoint through a generated client.py")
    p_call.add_argument("target", type=Path)
    p_call.add_argument("endpoint")
    p_call.add_argument("--args", default="{}", help="JSON object of arguments")
    p_call.add_argument("--base-url", default=None, help="Override upstream base URL")

    args = parser.parse_args(argv)
    if args.self_test:
        return run_self_test()
    if args.cmd == "inspect":
        hosts = {h.strip().lower() for h in args.host.split(",") if h.strip()} or None
        rep = inspect_har(args.har, hosts)
        if args.json:
            print(json.dumps(rep, indent=2))
        else:
            print(f'{rep["requests"]} requests -> {rep["apiCalls"]} API calls -> {len(rep["endpoints"])} endpoints')
            for ep in rep["endpoints"]:
                mark = " " if ep["readOnly"] else "*"
                gql = f' #{ep["graphql"]}' if ep["graphql"] else ""
                print(f'  {mark} {ep["method"]:<6} {ep["host"]}{ep["path"]}{gql}  x{ep["samples"]}')
            print("auth:", ", ".join(rep["auth"]) if rep["auth"] else "none detected")
        return 0
    if args.cmd == "validate":
        info = validate_bundle(args.target)
        print(f'✔ valid Python SDK ({info["endpoints"]} endpoints): {info["file"]}')
        return 0
    if args.cmd == "call":
        mod, _ = load_generated_client(args.target)
        client = mod.Client(base_url=args.base_url) if args.base_url else mod.Client()
        result = client.call(args.endpoint, json.loads(args.args))
        print(json.dumps(result, indent=2))
        return 0
    parser.print_help()
    return 1


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main())
