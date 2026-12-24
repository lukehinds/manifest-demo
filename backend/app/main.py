from __future__ import annotations

import os
import logging
import sqlite3
from contextlib import closing
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Annotated, Literal

from fastapi import FastAPI, HTTPException, Response, Path as FastAPIPath, Query
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, field_validator

Priority = Literal["low", "medium", "high"]
Status = Literal["all", "active", "completed"]
Sort = Literal["created_desc", "created_asc", "due_asc", "priority_desc", "title_asc"]
DB_PATH = Path(os.getenv("TODO_DB_PATH", str(Path(__file__).resolve().parents[1] / "data/todos.db")))
PRIORITY_ORDER = {"low": 1, "medium": 2, "high": 3}


class TodoInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=2000)
    completed: bool = False
    priority: Priority = "medium"
    category: str = Field(default="General", min_length=1, max_length=50)
    due_date: date | None = None

    @field_validator("title", "category", mode="before")
    @classmethod
    def strip_text(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class TodoPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    completed: bool | None = None
    priority: Priority | None = None
    category: str | None = Field(default=None, min_length=1, max_length=50)
    due_date: date | None = None

    @field_validator("title", "category", mode="before")
    @classmethod
    def strip_text(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class TodoResponse(BaseModel):
    id: int
    title: str
    description: str
    completed: bool
    priority: Priority
    category: str
    due_date: date | None
    created_at: datetime
    updated_at: datetime


def connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    DB_PATH.parent.chmod(0o700)
    db = sqlite3.connect(DB_PATH)
    DB_PATH.chmod(0o600)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA busy_timeout=5000")
    db.execute("""CREATE TABLE IF NOT EXISTS todos (
        id INTEGER PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL,
        completed INTEGER NOT NULL, priority TEXT NOT NULL, category TEXT NOT NULL,
        due_date TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""")
    return db


def now() -> str:
    return datetime.now(UTC).isoformat()


def response(row: sqlite3.Row) -> TodoResponse:
    return TodoResponse(id=row["id"], title=row["title"], description=row["description"],
                        completed=bool(row["completed"]), priority=row["priority"],
                        category=row["category"], due_date=row["due_date"],
                        created_at=row["created_at"], updated_at=row["updated_at"])


app = FastAPI()
origins = [x.strip() for x in os.getenv("TODO_CORS_ORIGINS", "http://127.0.0.1:8000,http://localhost:8000,http://127.0.0.1:5173,http://localhost:5173").split(",") if x.strip()]
if any(o in {"*", "null"} or not o.startswith(("http://", "https://")) or "/" in o.split("://", 1)[1] for o in origins):
    raise ValueError("TODO_CORS_ORIGINS must contain only explicit HTTP(S) origins")
app.add_middleware(TrustedHostMiddleware, allowed_hosts=[h.strip() for h in os.getenv("TODO_ALLOWED_HOSTS", "127.0.0.1,localhost").split(",")])
app.add_middleware(CORSMiddleware, allow_origins=origins, allow_credentials=False,
                   allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"], allow_headers=["Content-Type", "Accept"])


@app.middleware("http")
async def security_headers(request, call_next):
    if request.url.path.startswith("/api/"):
        length = request.headers.get("content-length")
        if length and int(length) > 65536:
            return Response(status_code=413)
        body = await request.body()
        if len(body) > 65536:
            return Response(status_code=413)
    result = await call_next(request)
    result.headers.update({"X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"})
    if request.url.path.startswith("/api/"):
        result.headers["Cache-Control"] = "no-store"
        result.headers["Pragma"] = "no-cache"
    return result


@app.exception_handler(Exception)
async def safe_error(request, exc):
    logging.exception("Unhandled API exception", exc_info=exc)
    return Response('{"detail":"Internal server error"}', status_code=500, media_type="application/json")


@app.get("/api/v1/health")
def health():
    return {"status": "ok"}


@app.get("/api/v1/todos")
def list_todos(status: Status = "all", priority: Priority | None = None,
               category: Annotated[str | None, Query(max_length=50)] = None,
               search: Annotated[str | None, Query(max_length=200)] = None,
               sort: Sort = "created_desc", limit: Annotated[int, Query(ge=1, le=500)] = 100,
               offset: Annotated[int, Query(ge=0)] = 0):
    order = {"created_desc": "created_at DESC", "created_asc": "created_at ASC", "due_asc": "due_date IS NULL, due_date ASC", "title_asc": "title COLLATE NOCASE ASC", "priority_desc": "CASE priority WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC"}[sort]
    clauses, params = [], []
    if status != "all": clauses.append("completed = ?"); params.append(status == "completed")
    if priority is not None: clauses.append("priority = ?"); params.append(priority)
    if category is not None: clauses.append("category = ?"); params.append(category)
    if search:
        escaped = search.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        clauses.append("(title LIKE ? ESCAPE '\\' COLLATE NOCASE OR description LIKE ? ESCAPE '\\' COLLATE NOCASE OR category LIKE ? ESCAPE '\\' COLLATE NOCASE)")
        pattern = f"%{escaped}%"; params.extend([pattern] * 3)
    with closing(connect()) as db:
        items = [response(r) for r in db.execute("SELECT * FROM todos" + (" WHERE " + " AND ".join(clauses) if clauses else "") + " ORDER BY " + order + " LIMIT ? OFFSET ?", (*params, limit, offset))]
        stats = db.execute("SELECT COUNT(*), COALESCE(SUM(completed),0), COALESCE(SUM(NOT completed),0), COALESCE(SUM(NOT completed AND due_date < ?),0) FROM todos", (date.today().isoformat(),)).fetchone()
    return {"items": items, "stats": {"total": stats[0], "completed": stats[1], "active": stats[2], "overdue": stats[3]}}


@app.post("/api/v1/todos", status_code=201, response_model=TodoResponse)
def create_todo(todo: TodoInput):
    stamp = now()
    with connect() as db:
        cur = db.execute("INSERT INTO todos(title,description,completed,priority,category,due_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)", (todo.title,todo.description,todo.completed,todo.priority,todo.category,todo.due_date.isoformat() if todo.due_date else None,stamp,stamp))
        row = db.execute("SELECT * FROM todos WHERE id=?", (cur.lastrowid,)).fetchone()
    return response(row)


@app.get("/api/v1/todos/{todo_id}", response_model=TodoResponse)
def get_todo(todo_id: int):
    with connect() as db: row = db.execute("SELECT * FROM todos WHERE id=?", (todo_id,)).fetchone()
    if row is None: raise HTTPException(404, "Todo not found")
    return response(row)


@app.patch("/api/v1/todos/{todo_id}", response_model=TodoResponse)
def patch_todo(todo_id: int, patch: TodoPatch):
    fields = patch.model_dump(exclude_unset=True)
    if any(v is None for k, v in fields.items() if k != "due_date"): raise HTTPException(422, "Field cannot be null")
    for key in ("title", "category"):
        if key in fields and fields[key] is not None and not fields[key]: raise HTTPException(422, "Field cannot be empty")
    with connect() as db:
        if not db.execute("SELECT 1 FROM todos WHERE id=?", (todo_id,)).fetchone(): raise HTTPException(404, "Todo not found")
        if fields:
            assignments = ",".join(f"{key}=?" for key in fields) + ",updated_at=?"
            values = [v.isoformat() if isinstance(v, date) else int(v) if isinstance(v, bool) else v for v in fields.values()]
            db.execute(f"UPDATE todos SET {assignments} WHERE id=?", (*values, now(), todo_id))
        row = db.execute("SELECT * FROM todos WHERE id=?", (todo_id,)).fetchone()
    return response(row)


@app.post("/api/v1/todos/bulk/complete")
def bulk_complete(payload: dict):
    if set(payload) != {"completed"} or not isinstance(payload["completed"], bool): raise HTTPException(422, "Expected completed boolean")
    with connect() as db: cur = db.execute("UPDATE todos SET completed=?,updated_at=?", (payload["completed"], now()))
    return {"updated": cur.rowcount}


@app.delete("/api/v1/todos/completed")
def delete_completed():
    with connect() as db: cur = db.execute("DELETE FROM todos WHERE completed=1")
    return {"deleted": cur.rowcount}


@app.delete("/api/v1/todos/{todo_id}", status_code=204)
def delete_todo(todo_id: int):
    with connect() as db: cur = db.execute("DELETE FROM todos WHERE id=?", (todo_id,))
    if not cur.rowcount: raise HTTPException(404, "Todo not found")
    return Response(status_code=204)


frontend = Path(__file__).resolve().parents[2] / "frontend"
if frontend.is_dir():
    app.mount("/", StaticFiles(directory=frontend, html=True), name="frontend")
