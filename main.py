import contextlib
import os
import threading
import time
import urllib.parse
from typing import Optional

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import collector
import database
from security import is_valid_date_str

ALLOWED_LOCAL_HOSTS = ("127.0.0.1", "localhost", "::1")
ALLOWED_CATEGORIES = frozenset({
    "all",
    "観光・文化",
    "社会・事件",
    "政治・行政",
    "スポーツ",
    "経済・産業",
    "地域・一般",
    "一般",
})
COLLECT_COOLDOWN_SECONDS = 60.0

_BASE_CSP = (
    "default-src 'self'; "
    "script-src 'self' https://cdn.tailwindcss.com "
    "https://unpkg.com/lucide@0.469.0/dist/umd/lucide.min.js "
    "https://platform.twitter.com https://syndication.twitter.com; "
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com; "
    "img-src 'self' https://i.ytimg.com https://syndication.twitter.com https://pbs.twimg.com data:; "
    "connect-src 'self' https://syndication.twitter.com https://cdn.syndication.twimg.com; "
    "frame-src https://platform.twitter.com https://syndication.twitter.com https://twitter.com https://x.com; "
    "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
)

_MUTATING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})

# 静的ファイル用のディレクトリ
STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
os.makedirs(STATIC_DIR, exist_ok=True)

_stop_event = threading.Event()
_collect_lock = threading.Lock()
_last_collect_monotonic = 0.0


def _run_collection(max_items: int = 25):
    global _last_collect_monotonic
    if not _collect_lock.acquire(blocking=False):
        return None, "収集処理が既に実行中です"
    try:
        now = time.monotonic()
        if _last_collect_monotonic > 0.0 and (now - _last_collect_monotonic) < COLLECT_COOLDOWN_SECONDS:
            wait_sec = int(COLLECT_COOLDOWN_SECONDS - (now - _last_collect_monotonic)) + 1
            return None, f"短時間の連続実行は制限されています（約{wait_sec}秒後に再試行してください）"
        _last_collect_monotonic = now
        result = collector.collect_news(max_items=max_items)
        return result, None
    finally:
        _collect_lock.release()


def background_periodic_collector():
    """アプリ起動中に数時間おきに自動で最新ニュースを取得"""
    while not _stop_event.wait(21600):
        try:
            print("[Auto-Collector] 定期ニュース収集を実行中...")
            _run_collection(max_items=25)
            print("[Auto-Collector] 定期ニュース収集完了")
        except Exception as e:
            print(f"[Auto-Collector Error]: {e}")
            if _stop_event.wait(60):
                break


@contextlib.asynccontextmanager
async def lifespan(_app: FastAPI):
    database.init_db()
    _stop_event.clear()
    periodic_thread = None
    if os.environ.get("DISABLE_PERIODIC_COLLECTOR") != "1":
        periodic_thread = threading.Thread(target=background_periodic_collector, daemon=True)
        periodic_thread.start()
    try:
        yield
    finally:
        _stop_event.set()
        if periodic_thread is not None and periodic_thread.is_alive():
            periodic_thread.join(timeout=1.0)


app = FastAPI(
    title="和歌山デイリーニュース (Wakayama Daily News)",
    debug=False,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=lifespan,
)

# DNSリバインディング対策: ローカルホスト名のみ許可
app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=["127.0.0.1", "localhost", "[::1]"],
)


def _is_valid_same_origin_url(header_value: str, request: Request) -> bool:
    try:
        parsed = urllib.parse.urlsplit(header_value.strip())
        if parsed.scheme.lower() != "http":
            return False
        origin_host = (parsed.hostname or "").lower()
        if origin_host not in ALLOWED_LOCAL_HOSTS:
            return False
        host_header = request.headers.get("host", "")
        parsed_req = urllib.parse.urlsplit(f"http://{host_header}")
        req_port = parsed_req.port or 8000
        origin_port = parsed.port or 80
        return origin_port == req_port
    except ValueError:
        return False


@app.middleware("http")
async def security_middleware(request: Request, call_next):
    # CSRF / Origin 検証（状態変更リクエスト）
    if request.method in _MUTATING_METHODS:
        sec_fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
        if sec_fetch_site and sec_fetch_site not in ("same-origin", "none"):
            return JSONResponse(status_code=403, content={"detail": "クロスサイトリクエストは拒否されました"})

        origin = request.headers.get("origin")
        referer = request.headers.get("referer")
        if origin is not None:
            if not _is_valid_same_origin_url(origin, request):
                return JSONResponse(status_code=403, content={"detail": "不正なOriginヘッダーです"})
        elif referer is not None:
            if not _is_valid_same_origin_url(referer, request):
                return JSONResponse(status_code=403, content={"detail": "不正なRefererヘッダーです"})

    response = await call_next(request)

    # セキュリティレスポンスヘッダー付与
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=(), payment=(), usb=()"
    response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
    response.headers["Content-Security-Policy"] = _BASE_CSP
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


class SettingsUpdate(BaseModel):
    gemini_api_key: Optional[str] = None


@app.get("/api/dates")
def get_dates():
    """記事が存在する日付リストを返す"""
    dates = database.get_available_dates()
    return {"dates": dates}


@app.get("/api/articles")
def get_articles(
    date: Optional[str] = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$", description="日付 (YYYY-MM-DD)"),
    category: Optional[str] = Query(None, max_length=32, description="カテゴリ"),
    q: Optional[str] = Query(None, max_length=100, description="検索キーワード"),
):
    """指定日またはキーワードでの記事一覧を返す"""
    if date is not None and not is_valid_date_str(date):
        raise HTTPException(status_code=400, detail="無効な日付形式です")
    if category is not None and category not in ALLOWED_CATEGORIES:
        raise HTTPException(status_code=400, detail="無効なカテゴリです")

    # 日付が指定されていない場合は最新の日付を取得
    if not date:
        dates = database.get_available_dates()
        if dates:
            date = dates[0]["article_date"]
        else:
            return {"date": None, "articles": [], "total": 0}

    articles = database.get_articles_by_date(date, category=category, search_query=q)
    return {
        "date": date,
        "articles": articles,
        "total": len(articles),
    }


@app.get("/api/search")
def search_all_articles(
    q: str = Query(..., min_length=1, max_length=100, description="検索キーワード"),
):
    """全期間からのキーワード検索"""
    articles = database.search_articles(q)
    return {
        "query": q,
        "articles": articles,
        "total": len(articles),
    }


@app.post("/api/collect")
def trigger_collection():
    """最新ニュースの手動取得を実行"""
    result, err = _run_collection(max_items=25)
    if err is not None:
        raise HTTPException(status_code=429, detail=err)
    return result


@app.get("/api/stats")
def get_statistics():
    """統計情報を返す"""
    stats = database.get_stats()
    return stats


@app.get("/api/settings")
def get_settings():
    """設定状態を返す（キーそのものは一切返さない）"""
    key = database.get_setting("gemini_api_key") or os.environ.get("GEMINI_API_KEY", "")
    return {
        "has_gemini_key": bool(key),
        "key_hint": "設定済み" if key else "",
    }


@app.post("/api/settings")
def update_settings(payload: SettingsUpdate):
    """Gemini APIキーを設定（ローカル専用 .secrets.json に保存）"""
    if payload.gemini_api_key is not None:
        cleaned = payload.gemini_api_key.strip()
        if len(cleaned) > 256:
            raise HTTPException(status_code=400, detail="APIキーが長すぎます")
        if cleaned and any((ord(c) <= 0x1F or ord(c) == 0x7F or c.isspace()) for c in cleaned):
            raise HTTPException(status_code=400, detail="APIキーに不正な文字が含まれています")
        database.set_setting("gemini_api_key", cleaned)
    return {"status": "success", "message": "設定を保存しました"}


# フロントエンドの静的ファイルマウント
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/")
def serve_index():
    index_path = os.path.join(STATIC_DIR, "index.html")
    if os.path.exists(index_path):
        return FileResponse(index_path)
    return {"message": "和歌山ニュースAPIは正常に動作しています。フロントエンドを準備中です。"}


if __name__ == "__main__":
    import uvicorn

    database.init_db()
    # 初回起動時にDBが空なら一度収集を実行
    stats = database.get_stats()
    if stats["total_articles"] == 0:
        print("初回ニュース収集を実行中...")
        _run_collection(max_items=25)

    print("サーバーを起動します: http://127.0.0.1:8000")
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=False)
