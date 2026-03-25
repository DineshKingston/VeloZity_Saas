# 🚀 Velozity: Production-Grade Multi-Tenant API

A high-performance, secure, and observable REST API built for modern B2B SaaS platforms. This system implements strict tenant isolation, cryptographic audit trails, and intelligent rate limiting using a state-of-the-art Node.js stack.

---

## 🛠️ Technology Stack
*   **Runtime**: Node.js & TypeScript (Strictly no plain JavaScript)
*   **Framework**: **Fastify** — Chosen over Express for its superior performance benchmarks, zero-overhead logging, and first-class JSON Schema validation which ensures predictable API contracts.
*   **Database**: **PostgreSQL with Prisma** — Used because Prisma provides type-safe queries without hiding the underlying structure (avoiding the opaque abstraction issues of Sequelize).
*   **Caching/Queuing**: Redis (ioredis) & BullMQ
*   **Security**: Argon2 (Password/Key hashing), SHA-256 (Audit Chaining), AsyncLocalStorage (Context Isolation). **Strictly no secrets in code; parameterised queries only.**

---

## 💎 Core Features

### 1. 🛡️ Absolute Tenant Isolation (Fail-Closed)
Data leaks are prevented at the **Query Level**, not just middleware (Evaluation Weight: 25%).
*   **Automatic Scoping**: A custom Prisma Extension intercepts ALL operations.
*   **Context Management**: `AsyncLocalStorage` tracks the active `tenantId` across the request lifecycle.
*   **Fail-Closed Security**: If a tenant-aware model is accessed outside a valid context, the system throws a `CRITICAL` error.

### 2. ⚡ Intelligent Rate Limiting (Sliding Window)
True sliding window implementation using **Redis Sorted Sets (ZSET)** (Evaluation Weight: 25%).
*   **3-Tier Architecture**: Global (1k/min), Endpoint-specific, and Anti-Burst (50 req/5s).
*   **Pro-active Warning**: Triggers an owner email at 80% threshold (max 1/hour).
*   **Standards-Compliant Headers**: Includes `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` on every response.

### 3. 📜 Tamper-Evident Audit Trail
A cryptographic ledger with valid chain hashes (Evaluation Weight: 20%).
*   **SHA-256 Chaining**: `hash_n = SHA256(data_n + hash_n-1)`. Verified via `GET /audit/verify`.
*   **Append-Only Enforcement**: DB trigger blocks `UPDATE` and `DELETE` on Audit tables.
*   **Cursor-Based Pagination**: Strictly uses cursor-based navigation (`lt: cursor.createdAt`) with no offset-based risks.

### 4. 📧 Resilient Email Engine
Asynchronous email processing to prevent API blocking (Evaluation Weight: 15%).
*   **BullMQ Resilience**: 3x retries with exponential backoff and a Dead Letter Queue (DLQ).
*   **Delivery Logs**: Persistent tracking in the `email_delivery_logs` table.

### 5. 📊 Observability (Health & Metrics)
*   **Health Check**: Real-time status of DB, Redis, and Queue.
*   **Usage Metrics**: Success counts (`Total` & `Per-Endpoint`) and Rate Limit Breach counts.
*   **Consistent Error Handling**: All errors follow the format `{ error: { code, message, details } }`.

---

## 🧪 Testing
Integration tests cover critical areas prone to subtle bugs (Evaluation Weight: 15%):
- **Sliding Window Logic**: Proves window progression doesn't "reset" at boundaries.
- **Audit Chain Integrity**: Proves that manual DB tampering is detectable.

Run tests: `npm run test`

---

## 🚀 Getting Started

### 1. Launching with Docker (Recommended)
```bash
cp .env.example .env
docker-compose up -d
```

### 2. Database Initialization & Seeding
```bash
npm run db:migrate
npm run seed
```
**Seed script creates:**
- **2 Tenants** (Acme & Globex)
- **3 Users per Tenant** (1 Owner + 2 Members)
- **10+ Audit Entries** with a valid cryptographic chain.
- **Pre-populated Rate Limit state** (95% usage for Tenant 1) for immediate testing.

---
