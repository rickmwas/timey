# Timy — Academic Timetable & Venue Management System

Timy is a full-stack academic timetable, venue management, and schedule-change notification platform built with **Next.js 14 (App Router)**, **TypeScript**, **Prisma ORM**, and **PostgreSQL**.

---

## 1. Project Overview

Timy provides a centralized, role-based system for managing university teaching schedules, detecting room/lecturer/cohort conflicts before changes are committed, staging and publishing bulk CSV/XLSX timetable imports, and delivering schedule updates (cancellations, reschedules, postponements, and announcements) to students and lecturers.

## 2. Problem Being Solved

University timetabling often breaks down across three gaps:

- **Fragmented spreadsheets:** Master timetables live in static CSV/XLSX files that are difficult to validate for overlapping rooms, lecturers, or student cohorts.
- **Silent schedule drift:** Ad-hoc room swaps, cancellations, and make-up classes happen informally without updating a single source of truth or notifying affected cohorts.
- **Role-unaware views:** Students, lecturers, and timetable officers need different views and permissions over the same underlying schedule data.

Timy models recurring academic timetables separately from date-specific overrides (`ScheduleOverride`) and immutable change history (`ScheduleChange`), while enforcing conflict checks inside database transactions.

## 3. Actual Implemented Functionality

- **Authentication & Session Management:** Email/institutional-ID login, student self-registration, password change, HttpOnly JWT access cookies (`15m`) + rotating refresh tokens (`7d`) with session-family reuse detection (`AuthSession`), rate limiting, and origin-based CSRF validation.
- **Role-Based Access Control (RBAC):** Distinct permissions for `STUDENT`, `LECTURER`, `COD`, `DEAN`, `TIMETABLE_OFFICER`, and `ADMIN` enforced at API route handlers and service boundaries.
- **Academic Catalog & Venue Management:** Read endpoints for departments, cohorts, courses, lecturers, and active academic periods, plus venue CRUD, maintenance flagging (`isUnderMaintenance`), and slot-level room availability queries.
- **Timetable Management & Conflict Detection:**
  - Create, read, update, and archive recurring `TimetableEntry` slots (`POST /api/v1/timetable-entries`, `PATCH /api/v1/timetable-entries/[id]`, `GET /api/v1/timetable-entries`).
  - Pre-flight slot conflict checking (`POST /api/v1/timetables/validate-slot`) and transactional enforcement for **venue**, **lecturer**, **cohort**, and **venue capacity** conflicts.
  - Date-specific occurrence mutations (`reschedule`, `cancel`, `postpone`) with optimistic locking (`expectedVersion`), `Idempotency-Key` deduplication, and `ScheduleChange` audit records.
- **Bulk Timetable Import Pipeline:** Upload CSV/XLSX files (`POST /api/v1/imports/upload`), parse and resolve courses/venues/cohorts/lecturers (including alias tables), stage row errors/conflicts, edit individual staged rows, and publish atomically or discard.
- **Notifications & Announcements:** Scoped announcements (cohort, offering, or campus-wide), persistent per-recipient `Notification` records, Server-Sent Events (`GET /api/v1/notifications/stream`), and optional Web Push subscriptions.
- **Personal Timetable Views:** Materialized weekly/daily schedules for students and lecturers (`GET /api/v1/timetables/me`) that merge recurring slots with active `ScheduleOverride` records.

## 4. Architecture

Timy uses a modular monolith architecture inside Next.js App Router:

```mermaid
flowchart LR
  UI["Next.js Client Pages & Hooks"] -->|Typed JSON / Cookies| API["App Router API Handlers (/api/v1/*)"]
  API -->|Zod Validation + RBAC + CSRF| Services["Domain Services (src/server/services/*)"]
  Services -->|Prisma Transactions| DB[("PostgreSQL")]
  Services -->|Staged Import Files| Storage["Local / Vercel Blob Storage"]
  Services -->|Schedule Events| SSE["Event Bus & SSE Stream"]
```

- **Thin Route Handlers (`src/app/api/**`):** Handle HTTP parsing, CSRF (`assertSameOrigin`), authentication (`requireUser`), RBAC (`requireRole` / `requirePermission`), and Zod schema validation, then delegate to services.
- **Domain Services (`src/server/services/**`):** Encapsulate business rules, conflict detection (`conflicts.ts`), transactional writes (`timetable-entry-writes.ts`, `schedule-writes.ts`), import resolution (`imports.ts`), and catalog queries (`catalog.ts`).
- **Supporting Docs:** See [architecture.md](architecture.md) and [docs/architecture.md](docs/architecture.md) for detailed component diagrams and module boundaries.

## 5. Technology Stack & Key Choices

| Layer | Choice | Rationale |
| :--- | :--- | :--- |
| **Framework** | Next.js 14 (App Router) + React 18 | Co-locates typed API route handlers and SSR/client UI in one deployable TypeScript codebase. |
| **Language** | TypeScript 5 (`strict: true`) | End-to-end type safety across Zod schemas, Prisma models, services, and frontend API client. |
| **Database & ORM** | PostgreSQL + Prisma ORM 5 | Relational integrity for academic hierarchies, explicit migrations, and `Serializable` transactions for conflict-free slot writes. |
| **Validation** | Zod | Runtime request/environment validation with inferred TypeScript types. |
| **Auth** | `jose` (HS256 JWT) + `bcryptjs` | Stateless short-lived access tokens paired with revocable DB-backed refresh-token families. |
| **Testing** | Vitest + Playwright | Fast unit/integration test execution with Vitest and browser E2E support with Playwright. |

## 6. Repository Structure

```text
.
├── .github/workflows/       # CI pipeline (lint, typecheck, unit, PostgreSQL integration, build)
├── docs/                    # Architecture, API, security, database, and spec documents
├── prisma/
│   ├── migrations/          # Incremental PostgreSQL migrations
│   ├── schema.prisma        # Relational data model
│   └── seed.ts              # Idempotent development seed script
├── src/
│   ├── app/                 # Next.js App Router pages and /api/v1/* route handlers
│   ├── components/          # Reusable UI, layout, and timetable components
│   ├── contexts/            # Client AuthContext
│   ├── hooks/               # Client data-fetching and notification hooks
│   ├── legacy-pages/        # Role-specific dashboard and management views
│   ├── lib/                 # Shared DB client, typed API client, and utilities
│   └── server/              # Auth, config, errors, middleware, schemas, security, services, storage
└── tests/
    ├── unit/                # Pure domain, schema, parser, and security unit tests
    ├── integration/         # PostgreSQL-backed service and API route integration tests
    └── e2e/                 # Playwright end-to-end specs
```

## 7. Database & Domain Model

The Prisma schema ([prisma/schema.prisma](prisma/schema.prisma)) models:

- **Academic Hierarchy:** `School` → `Department` → `Programme` / `Cohort` / `Course` → `CourseOffering` (scoped to an `AcademicPeriod`).
- **Teaching & Enrollment:** `TeachingAssignment` (lecturer workload/roles) and `StudentEnrollment` (individual student unit registrations).
- **Scheduling:**
  - `TimetableEntry`: Recurring weekly slot (`day`, `startTime`, `endTime`, `venueId`, `lecturerId`, `offeringId`, `periodId`, `version`).
  - `ScheduleOverride`: Date-specific exception (`CANCELLED`, `POSTPONED`, `RESCHEDULED`) keyed by `(entryId, occurrenceDate)`.
  - `ScheduleChange`: Immutable audit trail of `before`/`after` snapshots with `(actorId, idempotencyKey)` uniqueness.
- **Ingestion:** `ImportJob` + `StagedTimetableEntry` + alias tables (`CourseAlias`, `VenueAlias`, `LecturerAlias`) for resolving raw spreadsheet rows before publishing.
- **Security & Notifications:** `User`, `AuthSession` (refresh token rotation & family revocation), `AuditLog`, `Notification`, `Announcement`, and `PushSubscription`.

See [docs/database.md](docs/database.md) for table relationships and indexing notes.

## 8. Local Setup

### Prerequisites

- **Node.js 22.13+** and **npm**
- **PostgreSQL 15+** (local instance or Docker via `docker compose up -d`)

### Steps

1. **Clone and install dependencies:**
   ```bash
   git clone https://github.com/rickmwas/timey.git
   cd timey
   npm ci
   ```
2. **Start PostgreSQL (optional via Docker Compose):**
   ```bash
   docker compose up -d
   ```
3. **Configure environment variables:**
   ```bash
   cp .env.example .env
   ```
   Fill in `DATABASE_URL`, `DIRECT_URL`, and a 32+ character `AUTH_SECRET` (see [Environment Configuration](#9-environment-configuration)).
4. **Generate Prisma client, apply migrations, and seed:**
   ```bash
   npx prisma generate
   npx prisma migrate deploy
   npm run prisma:seed
   ```
5. **Start the development server:**
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000).

## 9. Environment Configuration

Required variables (validated at startup by [src/server/config/env.ts](src/server/config/env.ts)):

| Variable | Required | Description |
| :--- | :--- | :--- |
| `DATABASE_URL` | Yes | PostgreSQL connection string (e.g. `postgresql://postgres:postgres@localhost:5432/timy_db?schema=public`). |
| `DIRECT_URL` | Yes | Direct PostgreSQL connection string for Prisma migrations. |
| `AUTH_SECRET` | Yes | Signing secret for JWT access tokens (minimum 32 characters in production). |
| `APP_URL` | Yes | Canonical origin URL used for cookie and CSRF origin checks (default `http://localhost:3000`). |
| `NODE_ENV` | No | `development`, `test`, or `production` (default `development`). |
| `STORAGE_LOCAL_DIR` | No | Directory for local staged import files (default `../timy-local-storage`). |
| `BLOB_READ_WRITE_TOKEN` | No | Vercel Blob token when running in serverless/Vercel environments. |
| `NEXT_PUBLIC_ENABLE_DEMO_MODE` | No | Set to `true` only to enable client-side demo credential fallback; defaults to disabled (`false`). |

See [.env.example](.env.example) for the complete template including optional `SEED_*` variables.

## 10. Development Commands

| Command | Purpose |
| :--- | :--- |
| `npm run dev` | Start Next.js development server |
| `npm run build` | Generate Prisma client and build production bundle |
| `npm run start` | Run production Next.js server |
| `npm run lint` | Run ESLint (`next lint`) |
| `npm run typecheck` | Run TypeScript type check (`tsc --noEmit`) |
| `npm run prisma:generate` | Regenerate Prisma Client |
| `npm run prisma:migrate:deploy` | Apply pending database migrations |
| `npm run prisma:seed` | Run idempotent database seed script |

## 11. Testing Instructions

- **Unit tests (no database required):**
  ```bash
  npm run test:unit
  ```
- **Integration tests (requires a running PostgreSQL database with migrations applied):**
  ```bash
  npx prisma migrate deploy
  npm run test:integration
  ```
- **All Vitest suites:**
  ```bash
  npm test
  ```
- **End-to-end Playwright tests:**
  ```bash
  npm run test:e2e
  ```

See [docs/testing.md](docs/testing.md) for test architecture details.

## 12. API Documentation

All API endpoints are versioned under `/api/v1/*` and return a consistent `{ success, data, error }` JSON envelope:

- `GET /api/health` — Database readiness check.
- `POST /api/v1/auth/login`, `register`, `refresh`, `logout`, `password`, `GET /api/v1/auth/me` — Session lifecycle.
- `GET /api/v1/catalog/academic-period`, `departments`, `cohorts`, `courses`, `lecturers` — Academic catalog reads.
- `GET /api/v1/venues`, `POST /api/v1/venues`, `PATCH /api/v1/venues/[id]`, `GET /api/v1/venues/availability` — Venue management & availability.
- `GET /api/v1/timetable-entries`, `POST /api/v1/timetable-entries`, `GET/PATCH /api/v1/timetable-entries/[id]` — Recurring timetable CRUD & conflict validation.
- `POST /api/v1/timetable-entries/[id]/reschedule`, `cancel`, `postpone` — Date-specific occurrence overrides.
- `POST /api/v1/timetables/validate-slot`, `GET /api/v1/timetables/me` — Conflict validation and personal schedules.
- `GET /api/v1/imports`, `POST /api/v1/imports/upload`, `validate`, `rows/[rowId]`, `publish`, `discard` — Bulk import staging & publishing.
- `GET /api/v1/notifications`, `stream`, `mark-all-read`, `[id]/read`, `GET/POST /api/v1/announcements` — Notifications & announcements.

Full endpoint contracts are documented in [openapi.yaml](openapi.yaml) and [docs/api.md](docs/api.md).

## 13. Diagrams & Specs

- System architecture: [architecture.md](architecture.md)
- Product & technical specifications: [docs/specs/](docs/specs/)

## 14. Current Limitations

- **PostgreSQL required for integration tests:** `npm run test:integration` executes against a real PostgreSQL instance and fails if no database is reachable on `DATABASE_URL`.
- **In-memory rate limiting:** Login and registration rate limits (`src/server/security/rate-limit.ts`) are stored in-memory per process; multi-instance deployments require a shared store such as Redis.
- **Secondary admin/role pages:** Some secondary views (such as `src/legacy-pages/admin/UserManagement.tsx` and `src/legacy-pages/officer/ConflictDetection.tsx`) retain optional offline/mock display fallbacks when `NEXT_PUBLIC_ENABLE_DEMO_MODE=true` or when offline.

## 15. Implemented vs. Planned Functionality

| Capability | Status | Notes |
| :--- | :--- | :--- |
| Auth, RBAC, CSRF, & Refresh Rotation | Implemented | DB-backed sessions with family revocation |
| Venue CRUD & Availability Checks | Implemented | Excludes maintenance/inactive rooms |
| Recurring Timetable CRUD & Conflict Engine | Implemented | Transactional venue, lecturer, cohort, and capacity checks |
| Occurrence Overrides (Reschedule/Cancel/Postpone) | Implemented | Versioned + `Idempotency-Key` protected |
| CSV/XLSX Import Staging & Publishing | Implemented | Alias resolution + row-level correction |
| Student & Lecturer Personal Timetables | Implemented | Materializes recurring slots + overrides |
| Scoped Announcements & SSE Notifications | Implemented | DB-backed notifications + optional Web Push |
| Distributed Rate Limiter (Redis) | Planned | Currently in-memory per instance |
| Automated Lecturer Substitution UI | Planned | `ScheduleChangeType.LECTURER_SUBSTITUTION` exists in schema |
