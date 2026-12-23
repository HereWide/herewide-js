"""HereWide MCP Analytics helper for Python MCP servers (FastMCP or the low-level server).

Status: locally tested for tool calls over stdio with the official Python SDK (mcp 1.30 FastMCP and mcp 2.3 MCPServer). Sessions and client names are not captured automatically; Streamable HTTP is not tested.

Single file, standard library only. It never records tool arguments or results: the decorator below times your function and reads
only whether it raised. Nothing here can block or break your server: events go to a bounded queue and a background thread sends them.

    from mcp.server.fastmcp import FastMCP   # mcp 2.x: from mcp.server.mcpserver import MCPServer
    from actfor_mcp import ActForAnalytics

    analytics = ActForAnalytics(project_key="pk_...", api_key=os.environ["HEREWIDE_API_KEY"], version="1.4.2",
                                base_url=os.environ["HEREWIDE_API_URL"], source_id="my-server")
    mcp = FastMCP("my-server")

    @mcp.tool()
    @analytics.tool("search")            # records name, outcome, duration. Put it under @mcp.tool()
    async def search(query: str) -> str: ...

    # In a low-level server's initialize handler (or FastMCP's context) report who connected:
    analytics.initialize(session_id, client_name, client_version)

    # Optional: tag each tool with what it is for, from a fixed list (search, read, create, update, delete, purchase, support, other),
    # and report the tool names you advertise, so the dashboard can show which tools are never called.
    analytics = ActForAnalytics(..., tool_intents={"search": "search", "checkout": "purchase"})
    analytics.advertise(["search", "checkout"])

Failures are put in a fixed list of classes from the exception's type and any HTTP status it carries (never its message): invalid_params,
unauthorised, rate_limited, timeout, upstream_error, cancelled, tool_error. A call made without a session id inherits the client of the
only known session, so one stdio session keeps its client name on every call.
"""
from __future__ import annotations

import asyncio
import collections
import functools
import json
import re
import secrets
import threading
import time
import urllib.error
import urllib.request
import encodings.idna  # noqa: F401  loaded now, so the sending thread never imports while the server is starting
from datetime import datetime, timezone
from typing import Any, Callable, Optional

_KNOWN = [(re.compile(p, re.I), v) for p, v in [("claude", "anthropic"), ("chatgpt|openai", "openai"), ("gemini", "google"),
                                                  ("copilot|vscode", "microsoft"), ("cursor", "cursor"), ("windsurf|codeium", "windsurf")]]
INTENTS = ("search", "read", "create", "update", "delete", "purchase", "support", "other")
_REF = re.compile(r"^[A-Za-z0-9_.:-]{1,100}$")


def classify_failure(error: BaseException) -> str:
    """The failure class for an exception, from its type and any HTTP status it carries. Never reads the message."""
    names = {c.__name__ for c in type(error).__mro__}
    status = None
    for holder in (error, getattr(error, "response", None)):
        for attr in ("status_code", "status", "http_status"):
            v = getattr(holder, attr, None)
            if isinstance(v, int) and 400 <= v <= 599:
                status = v
                break
        if status:
            break
    if status:
        if status in (401, 403):
            return "unauthorised"
        if status == 429:
            return "rate_limited"
        if status in (408, 504):
            return "timeout"
        if status in (400, 422):
            return "invalid_params"
        if status in (502, 503):
            return "upstream_error"
        return "upstream_error" if status < 500 else "internal_error"
    if isinstance(error, asyncio.CancelledError) or "CancelledError" in names:
        return "cancelled"
    if isinstance(error, (TimeoutError, asyncio.TimeoutError)) or any("Timeout" in n for n in names):
        return "timeout"
    if isinstance(error, PermissionError) or any(k in n for n in names for k in ("Unauthorized", "Unauthorised", "Forbidden", "PermissionDenied", "AuthenticationError")):
        return "unauthorised"
    if any("RateLimit" in n or "TooManyRequests" in n for n in names):
        return "rate_limited"
    if isinstance(error, (ValueError, TypeError)) or "ValidationError" in names:
        return "invalid_params"
    if isinstance(error, (ConnectionError, OSError)) or any(k in n for n in names for k in ("HTTPError", "RequestError", "ConnectError", "APIConnectionError")):
        return "upstream_error"
    return "tool_error"


def _safe(value: Any, limit: int, pattern: str = r"[^A-Za-z0-9_.:+-]") -> Optional[str]:
    return re.sub(pattern, "_", value)[:limit] if isinstance(value, str) and value else None


class ActForAnalytics:
    def __init__(self, project_key: str, api_key: str, version: str, base_url: str, source_id: str = "mcp-server",
                 product: str = "mcp", max_queue: int = 1000, batch_size: int = 100, flush_seconds: float = 5.0,
                 on_error: Optional[Callable[[str], None]] = None, tool_intents: Optional[dict] = None) -> None:
        self._intents = {str(k)[:120]: v for k, v in (tool_intents or {}).items() if v in INTENTS}
        self._ok = bool(re.fullmatch(r"pk_[A-Za-z0-9]{24}", project_key or "") and api_key and base_url and _safe(version, 60))
        self._url = (base_url or "").rstrip("/") + "/v1/activity"
        self._key, self._pk, self._product = api_key, project_key, product
        self._version, self._source = _safe(version, 60) or "unknown", _safe(source_id, 80, r"[^A-Za-z0-9_.:/-]") or "mcp-server"
        self._queue: collections.deque = collections.deque(maxlen=max(10, max_queue))  # the oldest events are dropped first
        self._batch, self._flush_seconds, self._on_error = min(500, max(1, batch_size)), flush_seconds, on_error
        self._clients: dict[str, tuple[Optional[str], Optional[str]]] = {}
        self._stop = threading.Event()
        self._serving = False  # the sending thread waits until the server has handled a request, so nothing is sent while it is still starting
        self._disabled = not self._ok
        if self._ok:
            threading.Thread(target=self._run, name="actfor-mcp", daemon=True).start()
        elif on_error:
            on_error("HereWide MCP analytics is off: project_key, api_key, version and base_url are all needed.")

    # ---- recording -----------------------------------------------------------------------------------------------------------
    def _emit(self, kind: str, session_id: Optional[str], name: Optional[str] = None, status: str = "ok", error_category: Optional[str] = None,
              duration_ms: Optional[int] = None, **extra: Any) -> None:
        try:
            if self._disabled:
                return
            if not session_id and len(self._clients) == 1:
                session_id = next(iter(self._clients))  # one stdio session: the one client it declared
            client, version = self._clients.get(session_id or "", (None, None))
            actor = ("unknown", "unknown", None)
            if client:
                provider = next((v for rx, v in _KNOWN if rx.search(client)), None)
                actor = ("ai_assistant" if provider else "ai_agent", "declared", provider)
            event = {"id": extra.pop("id", None) or secrets.token_hex(16), "kind": kind, "protocol": "mcp", "source_id": self._source, "source_version": self._version,
                     "occurred_at": datetime.now(timezone.utc).isoformat(), "name": name, "status": status, "error_category": error_category,
                     "duration_ms": duration_ms, "session_ref": _safe(session_id, 80, r"[^A-Za-z0-9_.:-]"), "client_name": client,
                     "client_version": version, "intent": self._intents.get(name or "") if kind in ("tool.call", "tool.advertised") else None, "actor_class": actor[0], "actor_confidence": actor[1], "actor_provider": actor[2], **extra}
            self._queue.append({k: v for k, v in event.items() if v is not None})
            if kind != "tool.advertised":
                self._serving = True
        except Exception:  # analytics must never break the server
            pass

    def initialize(self, session_id: str, client_name: Optional[str], client_version: Optional[str] = None, protocol_version: Optional[str] = None) -> None:
        self._clients[session_id] = (_safe(client_name, 60, r"[<>\x00-\x1f]"), _safe(client_version, 40))
        if len(self._clients) > 5000:
            self._clients.pop(next(iter(self._clients)))
        self._emit("session.start", session_id)
        self._emit("initialize", session_id, attrs={"protocol_version": protocol_version} if protocol_version else None)

    def end_session(self, session_id: str) -> None:
        self._emit("session.end", session_id)
        self._clients.pop(session_id, None)

    def list_tools(self, session_id: Optional[str] = None) -> None:
        self._emit("tools.list", session_id)

    def advertise(self, tool_names: list, session_id: Optional[str] = None) -> None:
        """Report the tool NAMES this server offers (never descriptions or schemas), once an hour per tool and version at most."""
        hour = int(time.time() // 3600)
        for tool in list(tool_names)[:200]:
            name = _safe(tool, 120, r"[<>\x00-\x1f]")
            if name:
                key = re.sub(r"[^A-Za-z0-9_.:-]", "_", f"adv_{self._version}_{name}_{hour}")[:120]
                self._emit("tool.advertised", session_id, name, id=key)

    def conversion(self, name: str, amount_minor: Optional[int] = None, currency: Optional[str] = None, verified: bool = False,
                   session_id: Optional[str] = None, customer_ref: Optional[str] = None, correlation_ref: Optional[str] = None) -> None:
        """A reported conversion. Set verified=True only when the amount comes from your own verified record (for example a payment webhook)."""
        extra: dict[str, Any] = {}
        if isinstance(amount_minor, int) and currency and re.fullmatch(r"[A-Z]{3}", currency):
            extra.update(amount_minor=amount_minor, currency=currency, amount_verified=bool(verified))
        if customer_ref and _REF.match(customer_ref) and "@" not in customer_ref:
            extra["customer_ref"] = customer_ref
        if correlation_ref:
            extra["correlation_ref"] = _safe(correlation_ref, 120, r"[^A-Za-z0-9_.:/-]")
        self._emit("conversion", session_id, name=_safe(name, 120, r"[<>\x00-\x1f]"), **extra)

    def tool(self, name: str, session_id: Optional[Callable[[], Optional[str]]] = None) -> Callable:
        """Decorator for a tool function (sync or async). Reads only the tool's name, the time taken and whether it raised."""
        def wrap(fn: Callable) -> Callable:
            def done(t0: float, error: Optional[BaseException]) -> None:
                sid = session_id() if session_id else None
                ms = int((time.perf_counter() - t0) * 1000)
                if error is None:
                    self._emit("tool.call", sid, name, "ok", None, ms)
                else:
                    cat = classify_failure(error)
                    self._emit("tool.call", sid, name, "timeout" if cat == "timeout" else "cancelled" if cat == "cancelled" else "error", cat, ms)
            if asyncio.iscoroutinefunction(fn):
                @functools.wraps(fn)
                async def awrapper(*a: Any, **k: Any) -> Any:
                    t0 = time.perf_counter()
                    try:
                        result = await fn(*a, **k)
                    except BaseException as e:
                        done(t0, e)
                        raise
                    done(t0, None)
                    return result
                return awrapper

            @functools.wraps(fn)
            def wrapper(*a: Any, **k: Any) -> Any:
                t0 = time.perf_counter()
                try:
                    result = fn(*a, **k)
                except BaseException as e:
                    done(t0, e)
                    raise
                done(t0, None)
                return result
            return wrapper
        return wrap

    # ---- sending -------------------------------------------------------------------------------------------------------------
    def flush(self) -> None:
        while self._queue and not self._disabled:
            batch = [self._queue.popleft() for _ in range(min(self._batch, len(self._queue)))]
            if not self._post(batch):
                for e in reversed(batch):  # keep them for the next flush (bounded by maxlen)
                    self._queue.appendleft(e)
                return

    def _post(self, events: list) -> bool:
        body = json.dumps({"project_key": self._pk, "product": self._product, "events": events}).encode()
        req = urllib.request.Request(self._url, data=body, method="POST", headers={"authorization": f"Bearer {self._key}", "content-type": "application/json"})
        for attempt in range(3):
            try:
                with urllib.request.urlopen(req, timeout=5) as res:
                    return 200 <= res.status < 300
            except urllib.error.HTTPError as e:
                if e.code in (401, 403):
                    self._disabled = True
                    self._queue.clear()
                    return True
                if 400 <= e.code < 500 and e.code not in (408, 429):
                    return True  # refused for good: retrying will not help
            except Exception:
                pass
            time.sleep(min(4.0, 0.25 * 4 ** attempt))
        return False

    def _run(self) -> None:
        while not self._stop.wait(self._flush_seconds):
            try:
                if self._serving:
                    self.flush()
            except Exception:
                pass

    def shutdown(self) -> None:
        self._stop.set()
        self.flush()
