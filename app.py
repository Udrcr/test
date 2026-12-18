"""Macro Tracker — FastAPI backend.

Food data comes from two free APIs, queried in parallel:
  * Open Food Facts  (no key; great for packaged grocery items + barcodes)
  * USDA FoodData Central (free key; branded grocery items + whole foods)
"""
from __future__ import annotations

import asyncio
import base64
import os
import secrets
from datetime import date, datetime, timedelta
from pathlib import Path

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import Date, DateTime, Float, Integer, String, create_engine, func, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

# --------------------------------------------------------------------------- config
USDA_API_KEY = os.getenv("USDA_API_KEY", "DEMO_KEY")
APP_PASSWORD = os.getenv("APP_PASSWORD", "")  # set this on Render to lock the app
USER_AGENT = os.getenv("OFF_USER_AGENT", "MacroTracker/1.0 (personal project)")
HTTP_TIMEOUT = 12.0


def _db_url() -> str:
    url = os.getenv("DATABASE_URL", "sqlite:///./macros.db")
    # Render hands out postgres:// URLs; SQLAlchemy + psycopg3 wants this form.
    if url.startswith("postgres://"):
        url = "postgresql+psycopg://" + url[len("postgres://"):]
    elif url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    return url


DB_URL = _db_url()
engine = create_engine(
    DB_URL,
    pool_pre_ping=True,
    connect_args={"check_same_thread": False} if DB_URL.startswith("sqlite") else {},
)


# --------------------------------------------------------------------------- models
class Base(DeclarativeBase):
    pass


class Entry(Base):
    __tablename__ = "entries"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    day: Mapped[date] = mapped_column(Date, index=True)
    meal: Mapped[str] = mapped_column(String(20), default="snack")
    name: Mapped[str] = mapped_column(String(300))
    brand: Mapped[str] = mapped_column(String(200), default="")
    source: Mapped[str] = mapped_column(String(20), default="manual")
    amount: Mapped[str] = mapped_column(String(60), default="")  # e.g. "150 g" / "2 servings"
    calories: Mapped[float] = mapped_column(Float, default=0)
    protein: Mapped[float] = mapped_column(Float, default=0)
    carbs: Mapped[float] = mapped_column(Float, default=0)
    fat: Mapped[float] = mapped_column(Float, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class Goals(Base):
    __tablename__ = "goals"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    calories: Mapped[float] = mapped_column(Float, default=2200)
    protein: Mapped[float] = mapped_column(Float, default=160)
    carbs: Mapped[float] = mapped_column(Float, default=220)
    fat: Mapped[float] = mapped_column(Float, default=70)


class Favorite(Base):
    """Foods you've logged before, so re-adding them is one tap."""
    __tablename__ = "favorites"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    key: Mapped[str] = mapped_column(String(120), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(300))
    brand: Mapped[str] = mapped_column(String(200), default="")
    source: Mapped[str] = mapped_column(String(20), default="manual")
    serving_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    serving_label: Mapped[str] = mapped_column(String(80), default="")
    kcal_100g: Mapped[float] = mapped_column(Float, default=0)
    protein_100g: Mapped[float] = mapped_column(Float, default=0)
    carbs_100g: Mapped[float] = mapped_column(Float, default=0)
    fat_100g: Mapped[float] = mapped_column(Float, default=0)
    uses: Mapped[int] = mapped_column(Integer, default=0)
    last_used: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


Base.metadata.create_all(engine)

# --------------------------------------------------------------------------- schemas
class EntryIn(BaseModel):
    day: date
    meal: str = "snack"
    name: str = Field(min_length=1, max_length=300)
    brand: str = ""
    source: str = "manual"
    amount: str = ""
    calories: float = 0
    protein: float = 0
    carbs: float = 0
    fat: float = 0
    # optional: per-100g data so the food is saved to "recent foods"
    food: dict | None = None


class GoalsIn(BaseModel):
    calories: float
    protein: float
    carbs: float
    fat: float


# --------------------------------------------------------------------------- app
app = FastAPI(title="Macro Tracker")
STATIC = Path(__file__).parent / "static"


@app.middleware("http")
async def basic_auth(request: Request, call_next):
    """Optional single-password lock (HTTP Basic). Any username works."""
    if not APP_PASSWORD or request.url.path == "/healthz":
        return await call_next(request)
    header = request.headers.get("authorization", "")
    if header.startswith("Basic "):
        try:
            _, _, pw = base64.b64decode(header[6:]).decode().partition(":")
            if secrets.compare_digest(pw, APP_PASSWORD):
                return await call_next(request)
        except Exception:
            pass
    return Response(status_code=401, headers={"WWW-Authenticate": 'Basic realm="Macro Tracker"'})


@app.get("/healthz")
def healthz():
    return {"ok": True}


# ---- food search -----------------------------------------------------------------
def _num(v) -> float:
    try:
        return round(float(v), 2)
    except (TypeError, ValueError):
        return 0.0


def _off_to_food(p: dict) -> dict | None:
    n = p.get("nutriments") or {}
    kcal = n.get("energy-kcal_100g")
    if kcal is None and n.get("energy_100g") is not None:  # kJ -> kcal
        kcal = _num(n["energy_100g"]) / 4.184
    name = (p.get("product_name") or "").strip()
    if not name or kcal is None:
        return None
    serving_g = p.get("serving_quantity")
    try:
        serving_g = float(serving_g) if serving_g else None
    except (TypeError, ValueError):
        serving_g = None
    return {
        "key": f"off:{p.get('code', name)}",
        "source": "OpenFoodFacts",
        "name": name,
        "brand": (p.get("brands") or "").split(",")[0].strip(),
        "barcode": p.get("code", ""),
        "serving_g": serving_g,
        "serving_label": p.get("serving_size") or "",
        "kcal_100g": _num(kcal),
        "protein_100g": _num(n.get("proteins_100g")),
        "carbs_100g": _num(n.get("carbohydrates_100g")),
        "fat_100g": _num(n.get("fat_100g")),
    }


OFF_FIELDS = "code,product_name,brands,nutriments,serving_size,serving_quantity"


async def search_off(client: httpx.AsyncClient, q: str) -> list[dict]:
    r = await client.get(
        "https://world.openfoodfacts.org/cgi/search.pl",
        params={
            "search_terms": q, "search_simple": 1, "action": "process", "json": 1,
            "page_size": 20, "fields": OFF_FIELDS, "cc": "us",
        },
        headers={"User-Agent": USER_AGENT},
    )
    r.raise_for_status()
    return [f for f in (_off_to_food(p) for p in r.json().get("products", [])) if f]


# USDA nutrient numbers: 208 = kcal, 957/958 = Atwater kcal (Foundation foods),
# 203 = protein, 205 = carbs, 204 = fat
def _fdc_to_food(f: dict) -> dict | None:
    vals: dict[str, float] = {}
    for n in f.get("foodNutrients", []):
        num = str(n.get("nutrientNumber") or "")
        unit = (n.get("unitName") or "").upper()
        if num in {"208", "957", "958"} and unit == "KJ":
            continue
        vals.setdefault(num, _num(n.get("value")))
    kcal = vals.get("208") or vals.get("958") or vals.get("957")
    name = (f.get("description") or "").strip()
    if not name or kcal is None:
        return None
    serving_g = None
    if (f.get("servingSizeUnit") or "").lower() in {"g", "grm", "ml", "mlt"} and f.get("servingSize"):
        serving_g = _num(f["servingSize"])
    label = f.get("householdServingFullText") or (f"{serving_g:g} g" if serving_g else "")
    return {
        "key": f"fdc:{f.get('fdcId')}",
        "source": "USDA",
        "name": name.title() if name.isupper() else name,
        "brand": (f.get("brandName") or f.get("brandOwner") or "").title(),
        "barcode": f.get("gtinUpc", ""),
        "serving_g": serving_g,
        "serving_label": label,
        "kcal_100g": kcal,
        "protein_100g": vals.get("203", 0.0),
        "carbs_100g": vals.get("205", 0.0),
        "fat_100g": vals.get("204", 0.0),
    }


async def search_fdc(client: httpx.AsyncClient, q: str) -> list[dict]:
    r = await client.get(
        "https://api.nal.usda.gov/fdc/v1/foods/search",
        params={
            "api_key": USDA_API_KEY, "query": q, "pageSize": 20,
            "dataType": "Branded,Foundation,SR Legacy",
        },
    )
    r.raise_for_status()
    return [f for f in (_fdc_to_food(x) for x in r.json().get("foods", [])) if f]


@app.get("/api/search")
async def search(q: str, source: str = "all"):
    q = q.strip()
    if len(q) < 2:
        return {"results": [], "errors": []}
    jobs, names = [], []
    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT, follow_redirects=True) as client:
        if source in ("all", "usda"):
            jobs.append(search_fdc(client, q)); names.append("USDA")
        if source in ("all", "off"):
            jobs.append(search_off(client, q)); names.append("OpenFoodFacts")
        out = await asyncio.gather(*jobs, return_exceptions=True)
    results, errors = [], []
    for name, res in zip(names, out):
        if isinstance(res, Exception):
            errors.append(f"{name}: {type(res).__name__}")
        else:
            results.append(res)
    # interleave so both sources show up near the top
    merged = [x for pair in _zip_longest(*results) for x in pair if x]
    return {"results": merged[:40], "errors": errors}


def _zip_longest(*lists):
    m = max((len(x) for x in lists), default=0)
    return [tuple(x[i] if i < len(x) else None for x in lists) for i in range(m)]


@app.get("/api/barcode/{code}")
async def barcode(code: str):
    code = "".join(c for c in code if c.isdigit())
    if not code:
        raise HTTPException(400, "Barcode must be digits")
    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT, follow_redirects=True) as client:
        try:
            r = await client.get(
                f"https://world.openfoodfacts.org/api/v2/product/{code}.json",
                params={"fields": OFF_FIELDS}, headers={"User-Agent": USER_AGENT},
            )
            if r.status_code == 200 and r.json().get("status") == 1:
                food = _off_to_food(r.json()["product"])
                if food:
                    return food
        except httpx.HTTPError:
            pass
        try:  # fall back to USDA branded foods, which index UPCs
            foods = await search_fdc(client, code)
            for f in foods:
                if f["barcode"].lstrip("0") == code.lstrip("0"):
                    return f
        except httpx.HTTPError:
            pass
    raise HTTPException(404, "No product found for that barcode")


# ---- entries ----------------------------------------------------------------------
def _entry_dict(e: Entry) -> dict:
    return {
        "id": e.id, "day": e.day.isoformat(), "meal": e.meal, "name": e.name, "brand": e.brand,
        "source": e.source, "amount": e.amount, "calories": e.calories, "protein": e.protein,
        "carbs": e.carbs, "fat": e.fat,
    }


@app.get("/api/entries")
def list_entries(day: date):
    with Session(engine) as s:
        rows = s.scalars(select(Entry).where(Entry.day == day).order_by(Entry.created_at)).all()
        return [_entry_dict(e) for e in rows]


@app.post("/api/entries")
def add_entry(body: EntryIn):
    with Session(engine) as s:
        e = Entry(**body.model_dump(exclude={"food"}))
        s.add(e)
        if body.food and body.food.get("key"):
            _remember_food(s, body.food)
        s.commit()
        s.refresh(e)
        return _entry_dict(e)


@app.delete("/api/entries/{entry_id}")
def delete_entry(entry_id: int):
    with Session(engine) as s:
        e = s.get(Entry, entry_id)
        if not e:
            raise HTTPException(404)
        s.delete(e)
        s.commit()
    return {"ok": True}


def _remember_food(s: Session, f: dict):
    fav = s.scalar(select(Favorite).where(Favorite.key == f["key"]))
    if not fav:
        fav = Favorite(key=f["key"][:120], uses=0)
        s.add(fav)
    fav.name = str(f.get("name", ""))[:300]
    fav.brand = str(f.get("brand", ""))[:200]
    fav.source = str(f.get("source", ""))[:20]
    fav.serving_g = f.get("serving_g")
    fav.serving_label = str(f.get("serving_label", ""))[:80]
    for k in ("kcal_100g", "protein_100g", "carbs_100g", "fat_100g"):
        setattr(fav, k, _num(f.get(k)))
    fav.uses = (fav.uses or 0) + 1
    fav.last_used = datetime.utcnow()


@app.get("/api/recent")
def recent_foods():
    with Session(engine) as s:
        rows = s.scalars(select(Favorite).order_by(Favorite.last_used.desc()).limit(25)).all()
        return [
            {c: getattr(f, c) for c in (
                "key", "name", "brand", "source", "serving_g", "serving_label",
                "kcal_100g", "protein_100g", "carbs_100g", "fat_100g")}
            for f in rows
        ]


# ---- goals & history -------------------------------------------------------------
@app.get("/api/goals")
def get_goals():
    with Session(engine) as s:
        g = s.get(Goals, 1) or Goals(id=1)
        return {"calories": g.calories or 2200, "protein": g.protein or 160,
                "carbs": g.carbs or 220, "fat": g.fat or 70}


@app.put("/api/goals")
def put_goals(body: GoalsIn):
    with Session(engine) as s:
        g = s.get(Goals, 1)
        if not g:
            g = Goals(id=1)
            s.add(g)
        for k, v in body.model_dump().items():
            setattr(g, k, v)
        s.commit()
    return body


@app.get("/api/history")
def history(days: int = 14, end: date | None = None):
    end = end or date.today()
    start = end - timedelta(days=max(1, min(days, 90)) - 1)
    with Session(engine) as s:
        rows = s.execute(
            select(Entry.day, func.sum(Entry.calories), func.sum(Entry.protein),
                   func.sum(Entry.carbs), func.sum(Entry.fat))
            .where(Entry.day >= start, Entry.day <= end)
            .group_by(Entry.day)
        ).all()
    by_day = {r[0]: r for r in rows}
    out = []
    d = start
    while d <= end:
        r = by_day.get(d)
        out.append({"day": d.isoformat(),
                    "calories": round(r[1] or 0) if r else 0,
                    "protein": round(r[2] or 0) if r else 0,
                    "carbs": round(r[3] or 0) if r else 0,
                    "fat": round(r[4] or 0) if r else 0})
        d += timedelta(days=1)
    return out


# ---- frontend --------------------------------------------------------------------
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")


@app.exception_handler(httpx.HTTPError)
async def http_error(_: Request, exc: httpx.HTTPError):
    return JSONResponse({"detail": f"Upstream food API error: {exc}"}, status_code=502)
