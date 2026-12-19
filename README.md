# ERPES Control Tower

Real-time multi-plant operations control tower for supply-chain disruption handling, inter-plant inventory rebalancing, global logistics radar, and workforce mobility.

**Live demo:** https://erpes-control-tower.onrender.com

## Overview

ERPES Control Tower coordinates an 8-plant manufacturing network across Türkiye (`PLANT-A` to `PLANT-H`: Kocaeli, Bursa, İzmir, Tekirdağ, Ankara, Eskişehir, Adana, Gaziantep). When supply-chain disruptions, demand surges, or shift absences occur, the system ingests telemetry asynchronously, proposes concrete material transfers or mobile specialist assignments, tracks live movement on a shared simulation clock, and records every decision in an immutable audit log.

## Key Features

- **Multi-Plant Network & Inventory Rebalancing:** Tracks capacity, safety stock, daily consumption, and time-to-survive across 8 plants. Stock is deducted at dispatch and credited upon arrival.
- **Simulation Clock & Real Movement:** Shared admin-controlled demo clock (`1x`–`600x`, pause, forward jumps, reset) driving road routes, traffic-aware ETAs, and automatic arrivals/returns without per-tick database writes.
- **Global Logistics Radar & Live Feeds:**
  - Simulated land, sea, and air fleet following real road geometries and global sea/air corridors, reacting to location-bound holds (strait congestion, port strikes, airport closures, road closures, customs holds).
  - Live cargo flights (cached public ADS-B feed) and live volunteer-station AIS cargo vessels (`station:`/`udp:` sources via Open Waters AIS), visually separated from the company fleet.
- **Prescriptive Decision Engine:** Serialized event ingestion via `System.Threading.Channels` with single-consumer concurrency protection, idempotent approvals/rejections, and live KPI computation (OTIF, critical time-to-survive, workload range, avoided penalties, emergency logistics cost).
- **Workforce Mobility & Skill Gap Matrix:** Timed specialist assignments with travel tracking, automatic return at assignment end, 72-hour post-assignment rest periods, fair rotation (fewest assignments first), and a plant × role skill gap matrix.
- **Reports & Analytics:** Dedicated reports view with Chart.js visualizations, filterable tables for disruptions, material transfers, and workforce mobility, CSV export, and print-friendly layout.
- **Role-Based Access & Audit Trail:** Cookie-based authentication with `Admin`, `Operator`, and `Viewer` roles, read-only visitor access without an account, protected owner-admin account, CSRF header enforcement, login rate limiting, and full decision audit history.

## Tech Stack

- **Backend:** ASP.NET Core 10, Entity Framework Core 10, SignalR, `System.Threading.Channels`
- **Database:** PostgreSQL (Supabase) with automatic SQLite fallback for local development
- **Frontend:** Vanilla JavaScript, HTML5/CSS3, Tailwind CSS (CDN), Leaflet, Chart.js
- **Deployment:** Docker (`Dockerfile`) / Render (`render.yaml`)

## Project Structure

```text
Controllers/     REST endpoints (auth, operations, telemetry ingest, workforce, reports)
Core/            Domain entities and DTOs
Hubs/            SignalR hub for real-time dashboard updates
Infrastructure/  Bounded ingestion channel, EF Core DbContext, seed data, road/fleet catalogs, SQL schema
Services/        Decision engine, KPI calculator, simulation clock, arrival processor, radar & live feeds
wwwroot/         Single-page dashboard (overview, map, plants, workforce, records, reports, account)
```

## Local Development

### Prerequisites

- [.NET 10 SDK](https://dotnet.microsoft.com/download)

### Quick Start (SQLite)

No external database is required for local runs. Copy `appsettings.example.json` to `appsettings.Development.json` and fill in local admin credentials, or pass them via environment variables:

```bash
dotnet run --launch-profile http
```

The dashboard is served at `http://localhost:5200`.

### Configuration Keys

| Key | Description |
| --- | --- |
| `ConnectionStrings:DefaultConnection` | SQLite connection string (default: `Data Source=controltower.db`) |
| `ConnectionStrings:SupabaseConnection` | PostgreSQL connection string (set to `disabled` to force SQLite) |
| `Admin:Email` / `Admin:Password` | Initial protected owner administrator account |
| `Auth:SelfRegistration` | Set to `false` to close public registration (default: `true`) |
| `Auth:GuestAccess` | Set to `false` to close read-only visitor access (default: `true`) |
| `Database:MaxPoolSize` | Upper limit for PostgreSQL connections (default: 7) |
| `Telemetry:ApiKey` | API key (`x-api-key`) for machine telemetry ingestion (`POST /api/v1/telemetry/ingest`) |
| `Radar:AisContact` | Contact URL or email sent in the `User-Agent` header to Open Waters AIS (required to enable live ships) |

### PostgreSQL / Supabase Setup

Apply `Infrastructure/Data/supabase_migration.sql` to create all tables, indexes, and access revocations for public API roles (`anon`, `authenticated`). The script is idempotent and safe to re-run.

## Deployment

The repository includes a `Dockerfile` and `render.yaml` configured for container deployment with `/healthz` health checks. Before deploying a schema update against an existing PostgreSQL database, apply `Infrastructure/Data/supabase_migration.sql`, deploy the application, and re-run the SQL script once if the previous version remained live during rollout.
