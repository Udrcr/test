# Macro Tracker

A small personal web app for logging daily calories, protein, carbs and fat. Food lookups hit two free grocery-food APIs in parallel:

- **USDA FoodData Central**: branded grocery products (with UPCs) plus whole foods. Needs a free API key.
- **Open Food Facts**: crowd-sourced packaged foods with barcodes. No key needed.

Features: search both sources, barcode lookup (camera scan in Chrome on Android, or type the UPC), portion picker (servings / grams / ounces), manual entries, recent foods, daily goals, a 14-day history chart, and an optional password lock.

Stack: FastAPI + SQLAlchemy (Postgres on Render, SQLite locally) with a vanilla-JS frontend. There's no build step.

## Run locally

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn app:app --reload
# open http://127.0.0.1:8000
```

## Deploy on Render

1. Push this repo to GitHub.
2. In Render, click **New → Blueprint** and pick the repo. `render.yaml` creates the web service and a Postgres database.
3. When prompted, set:
   - `USDA_API_KEY`: get a free key at https://fdc.nal.usda.gov/api-key-signup (the app falls back to `DEMO_KEY`, which is heavily rate-limited)
   - `APP_PASSWORD`: anything; the browser will prompt for it (any username works). Leave it blank to keep the site open.

### Heads-up on Render's free tier
- **Free Postgres expires after 30 days.** To keep your data, either upgrade the database to a paid plan, or point `DATABASE_URL` at a free external Postgres (Neon, Supabase) and remove the `databases:` block plus the `fromDatabase` reference in `render.yaml`.
- Free web services sleep after inactivity, so the first load after a while takes around 30–60 seconds.

## Environment variables

| Var | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `sqlite:///./macros.db` | Postgres URL (`postgres://…` is fine) |
| `USDA_API_KEY` | `DEMO_KEY` | FoodData Central key |
| `APP_PASSWORD` | *(none)* | Enables HTTP Basic password lock |
| `OFF_USER_AGENT` | `MacroTracker/1.0` | Open Food Facts asks apps to identify themselves |

## Why APIs instead of scraping store sites?
Grocery chains' terms of service generally forbid scraping, and their pages change often enough to break scrapers. USDA's branded database is built from manufacturer label data and covers most US grocery items by UPC, and Open Food Facts fills in the gaps.
