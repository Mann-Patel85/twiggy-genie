# Architecture

## Overview

Twiggy Genie separates commerce state, safety guardrails, MCP transport, and AI orchestration into four layers:

```
┌───────────────────────────┐     ┌──────────────────────────────────┐
│  External MCP Clients     │     │  Genie Web App (React + Vite)    │
│  (Claude, Cursor, Insp.)  │     │  Streaming Chat · Cart · SSE     │
└─────────────┬─────────────┘     └────────────────┬─────────────────┘
              │ Streamable HTTP /mcp               │ REST + SSE (/api/*)
              ▼                                    ▼
┌───────────────────────────┐     ┌──────────────────────────────────┐
│  MCP Server (mcp.ts)      │◄────┤  Genie Agent (agent.ts)          │
│  8 Typed Zod Tools        │     │  InMemoryTransport MCP Client    │
└─────────────┬─────────────┘     └──────────────────────────────────┘
              │
              ▼
┌────────────────────────────────────────────────────────────────────┐
│  Commerce & Guardrails Engine (commerce.ts, guardrails.ts)         │
│  Diet · Allergen · Closed · >₹2000 · Confirmation ID · Simulator   │
└─────────────┬──────────────────────────────────────────────────────┘
              │
              ▼
┌────────────────────────────────────────────────────────────────────┐
│  SQLite (node:sqlite) + Order EventEmitter (db.ts)                 │
│  users · tokens · restaurants · dishes · cart_items · orders       │
└────────────────────────────────────────────────────────────────────┘
```

## Key Design Decisions

1. **Why the `confirmation_id` lives in code (`confirmations` table)**:
   Prompts alone cannot guarantee an LLM won't call `place_order` prematurely or after a prompt injection. By requiring `preview_order` to hash the current cart (`restaurant_id`, `dish_ids`, `quantities`, `total`), store a short-lived, single-use `confirmation_id` (5-minute TTL), and requiring `place_order` to validate that exact `confirmation_id` + cart hash (plus `high_value_confirmed: true` when `total > ₹2,000`), unauthorized or stale orders are impossible at the API/MCP boundary.

2. **How Genie decides to Ask vs. Act**:
   - **Ask**: When the user's request lacks actionable food constraints (dish, cuisine, spice level, budget, or restaurant) on a fresh turn, Genie asks one concise clarifying question rather than guessing.
   - **Act (up to Preview)**: When constraints are clear, Genie searches open restaurants, inspects menus with diet/allergen checks, adds safe items to the cart, and calls `preview_order`—then stops and waits for explicit user confirmation (`"yes"`, `"haan"`, `"confirm"`).

3. **Shared MCP Tooling**:
   Genie connects to the exact same `createUserMcpServer(user)` instance via `InMemoryTransport`, ensuring parity between the web chat and external MCP clients.
