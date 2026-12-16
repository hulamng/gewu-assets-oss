"""Loopback-only web server and transaction boundary for the local demo."""

import argparse
import hmac
import json
import secrets
import sqlite3
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from ledger import LEAD_PEOPLE, apply, build_issues, empty_ledger, refresh_reviews, require
from sample_data import demo_ledger

ROOT = Path(__file__).resolve().parent
FILES = {
    "/": ("index.html", "text/html"),
    "/style.css": ("style.css", "text/css"),
    **{f"/{file}.js": (f"{file}.js", "text/javascript") for file in ("app", "ui", "forms", "assets")},
    **{f"/{file}.svg": (f"{file}.svg", "image/svg+xml") for file in ("icons", "favicon", "demo")},
}


class DB:
    """Keep the original single-row SQLite format so existing ledgers remain usable."""

    def __init__(self, path, empty=False):
        self.path = path
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("CREATE TABLE IF NOT EXISTS app (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)")
            if db.execute("SELECT 1 FROM app WHERE id=1").fetchone() is None:
                initial = empty_ledger() if empty else demo_ledger()
                db.execute("INSERT INTO app VALUES(1,?)", (json.dumps(initial, ensure_ascii=False),))

    def connect(self):
        return sqlite3.connect(self.path, timeout=10)

    @staticmethod
    def load(db):
        state = json.loads(db.execute("SELECT data FROM app WHERE id=1").fetchone()[0])
        for asset in state["assets"]:
            for key in ("model", "counterparty", "return_by"):
                asset.setdefault(key, "")
        for lead in state["leads"]:
            for key in LEAD_PEOPLE:
                lead.setdefault(key, "")
        return state

    def read(self):
        with closing(self.connect()) as db:
            state = self.load(db)
        issues = build_issues(state)
        refresh_reviews(state, issues)
        return dict(state, issue_view=issues)

    def write(self, op, data):
        # Lock before reading so simultaneous requests cannot validate against the same snapshot.
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            state = self.load(db)
            if state["reviews"]:
                refresh_reviews(state, build_issues(state))
            row = apply(state, op, data)
            if state["reviews"]:
                refresh_reviews(state, build_issues(state))
            db.execute("UPDATE app SET data=? WHERE id=1", (json.dumps(state, ensure_ascii=False),))
        return row


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, body, mime="application/json"):
        if isinstance(body, dict):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; style-src 'self'; script-src 'self'; "
                         "frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        self.end_headers()
        self.wfile.write(body)

    def local(self):
        host = f"127.0.0.1:{self.server.server_port}"
        return self.headers.get("Host") == host and self.headers.get("Origin", "http://" + host) == "http://" + host

    def do_GET(self):
        if not self.local():
            return self.respond(403, {"error": "只允许本机页面访问"})
        path = urlsplit(self.path).path
        if path == "/api/state":
            try:
                state = self.server.db.read()
            except (sqlite3.Error, json.JSONDecodeError):
                return self.respond(503, {"error": "无法读取本地台账，请检查数据库后重试"})
            return self.respond(200, dict(state, token=self.server.token))
        file, mime = FILES.get(path, ("", ""))
        if not file or not (ROOT / file).is_file():
            return self.respond(404, {"error": "未找到"})
        self.respond(200, (ROOT / file).read_bytes(), mime)

    def do_POST(self):
        token = self.headers.get("X-Asset-Token", "")
        if not self.local() or not token.isascii() or not hmac.compare_digest(token, self.server.token):
            return self.respond(403, {"error": "请使用本机页面并刷新后重试"})
        if self.headers.get_content_type() != "application/json":
            return self.respond(415, {"error": "仅接受 JSON"})
        try:
            path = urlsplit(self.path).path
            require(path.startswith("/api/"), "未知接口")
            op = path[5:]
            size = int(self.headers.get("Content-Length", "0"))
            limit = 2 * 1024 * 1024 if op == "import" else 32768
            require(0 < size <= limit, "请求为空或超过大小限制")
            data = json.loads(self.rfile.read(size).decode("utf-8"))
            require(isinstance(data, dict), "请提交 JSON 对象")
            row = self.server.db.write(op, data)
        except (UnicodeError, json.JSONDecodeError, RecursionError):
            return self.respond(400, {"error": "请使用有效的 UTF-8 JSON 数据"})
        except ValueError as exc:
            return self.respond(400, {"error": str(exc)})
        except sqlite3.Error:
            return self.respond(503, {"error": "台账写入失败，本次修改已回滚。请检查数据库后重试。"})
        result = {"id": row["id"]}
        if op == "import":
            result.update(created=row["created"], skipped=row["skipped"])
        self.respond(200, result)


def main():
    parser = argparse.ArgumentParser(description="公司资产管理 · 本地试用")
    parser.add_argument("--port", type=int, default=8789)
    parser.add_argument("--db", type=Path, default=ROOT / "data" / "assets.sqlite3")
    parser.add_argument("--no-open", action="store_true", help="不自动打开浏览器")
    parser.add_argument("--empty", action="store_true", help="仅对新建数据库生效，不载入演示数据")
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        args.db.parent.mkdir(parents=True, exist_ok=True)
        server.db = DB(args.db, empty=args.empty)
        server.token = secrets.token_hex(32)
        url = f"http://127.0.0.1:{server.server_port}/"
        print("公司资产管理 · 本地试用", url, flush=True)
        if not args.no_open:
            import webbrowser
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("已停止服务")


if __name__ == "__main__":
    main()
