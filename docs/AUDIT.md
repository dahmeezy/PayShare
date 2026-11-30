# PayShare comprehensive audit — functional, responsiveness, usability

Scope: this repository (`fix/comprehensive-audit`). The **deployed** Railway app and the
**original Figma** file are references, not sources of truth; this document records what was
found and fixed in the codebase, what was verified by running it, and what remains.

## How this was verified

- **Backend unit + integration**: `npm test` in `backend` — **38 tests, 0 failures** (26 existing +
  12 new regression tests in `backend/test/budget-allocation.test.mjs`). Payment/settlement/funding
  tests (`budget`, `payment-availability`, `payment-history`, `stellar-settlement`, `workspace`,
  `auth`) all pass. No test data, wallets, env files or production records were modified; tests use
  isolated temporary `PAYSHARE_WORKSPACE_FILE` / `PAYSHARE_USERS_FILE`.
- **Frontend unit**: `node --test frontend/prototype/navigation.test.mjs` — 4 passing.
- **Real browser E2E (Playwright Chromium)**: existing `frontend/test/mvp.cjs` full
  client→contractor→worker workflow in **Simulation** mode, desktop 1440 and mobile 390 —
  **passes** in both. It exercises registration, onboarding, contractor + worker invitations,
  accepting invitations, funding, expense, budget, assignment, submission, contractor approval,
  client confirmation, payout simulation, refresh and sign-out, and checks **no horizontal overflow**
  at 360/390/768/1024/1440 and no broken assets / browser exceptions.
- **Responsiveness sweep**: an automated scan (not just simulated width) of **848 page states**
  (all key screens × roles × light/dark × widths **320/360/375/390/414/768/1024/1440**) —
  **0 document-level horizontal overflow**, after fixes. Screenshots captured (see `frontend/review/audit/`).
- **Environment**: Windows 11, Node 26, Playwright Chromium (`chromium-1248`). **Mobile Safari and
  Brave could not be run here**; **no physical phone**; **no real Stellar testnet payment** was
  submitted; **Figma file is not programmatically accessible** (403 without a Figma token). See
  *Remaining limitations*.

## 1. Budget allocation bug — root cause

Reported: assigning a **1 USDC** task shows **“Unallocated after this task: 3 USDC”** but submitting
returns **“Project funds must cover expenses, compensation and all allocations.”**

### Root cause

Frontend and backend used **different bases** for “unallocated”:

- **Frontend** computed unallocated against the **total project budget** (`unallocated = worker_pool
  − allocated`, where `worker_pool = budget − expenses − contractor compensation`). A project can be
  budgeted but **not fully funded**; the display ignored **verified funding**.
- **Backend** (`checkBudget`) requires **`allocated + expenses + contractor_comp ≤ funded`**, where
  `funded` is **verified funding only**. When `funded < budget`, the UI could show a positive
  unallocated balance while the server correctly rejected the task.
- The worker-pool check and the funded check were split across `budgetBreakdown()` (which **throws**
  a plain `Error`, not a `projectError`) and `checkBudget()`, producing **two different messages**
  and an inconsistent status, and no **actionable** detail.
- `amount()` required **integer cents** but the error said “USDC amount with up to two decimal
  places”; `unallocated` vs `available` naming was unclear.

### Fix

- **One canonical, non-throwing calculation** `budgetTotals()` in `backend/src/budget.mjs`
  (integer **cents**; approved documented expenses only; `paid` counted once). `budgetBreakdown()`
  (workshop app) still throws on overspend and is unchanged in contract. The `worker_pool < 0 ||
  allocated > worker_pool` invariant and `allocated + expenses + contractor_comp ≤ funded` are
  checked **consistently**; `budgetBreakdown` no longer throws a raw `Error` inside `checkBudget`.
- **`projectBudget()`** now returns `funded` and **`available` = max(0, verifiedFunded − expenses −
  contractor_comp − allocated)`**, plus `available_raw`. **Completed payouts remain in `allocated`
  and are never subtracted again** — no double counting. (`unallocated`, budget-pool based, kept
  for compatibility; `available` is the actionable number.)
- **`checkBudget()`** (`backend/src/payout-agent.mjs`) is the **single backend rule** used by task
  creation, budget changes, expense entry and payouts. Specific `projectError` (409) messages,
  e.g. `Project funds must cover expenses, compensation and all allocations. Need 4 USDC total
  (allocations 4 USDC + expenses 0 USDC + compensation 0 USDC); only 3 USDC verified. Add 1 USDC
  more verified funding, reduce the amount, or lower expenses/compensation.` Budget can still be set
  before money arrives; committed obligations must be funded.
- **`amount()`** validates `typeof number`, finite, safe integer (whole **cents**), range; accurate
  actionable message. **Backend financial validation is not bypassed.**
- **Frontend** task form shows a **live “Unallocated after this task: X USDC”** (or “This is X USDC
  more than the available balance”) using the **same** `available` value, marks `aria-invalid`, and
  **blocks submit** client-side; the server still re-validates.
- **`workspaceFile()`** is now read lazily so `PAYSHARE_WORKSPACE_FILE` is honored regardless of
  module load order (isolated test environments; no behavior change otherwise).

### Regression tests (`backend/test/budget-allocation.test.mjs`, 12)

- 1 USDC task on 4 USDC funded project → **3 USDC available**, `available` == backend `checkBudget`.
- verified funding only; `unallocated` (budget) separate from `available` (funded).
- contractor compensation + approved expenses counted; unapproved ignored.
- **completed payouts not double-counted**.
- sub-cent / non-number / negative money rejected; `toCents`.
- `checkBudget`: accepts 1 USDC when funded; rejects exceeding funded with actionable text;
  counts compensation + expenses; `worker_pool`; works after a committed task; payout.
- End-to-end API: `Unallocated after this task: 3 USDC`, second task rejected with backend message.

## 2. Mobile responsiveness

Audited every screen/role at **320/360/375/390/414/768/1024/1440**, light + dark. Fixed:

- **Horizontal overflow**: `#screen { overflow-x: clip; }`, `max-width` on content, `overflow-wrap`,
  table scroll `.demo-table-scroll`, `min-width:0`. Result: **0 document overflow** in scan.
- **Modal positioning**: authored `Scrim` was `width:1440px` → `inset:0; width:100%; height:100%;
  max-width:none`; `Modal max-width:calc(100% - 32px)`; `top:24px` mobile; dialog `max-height`.
- **Clipped content**: `f32 white-space:nowrap` → `normal`; `overflow-wrap:anywhere`.
- **Oversized inputs / excessive spacing**: `.demo-input` `width:100%; min-width:0; max-width:100%`.
- **Light/dark**: `theme-adapted` tokens; **dialogs rendered outside `#screen` now respect dark
  mode** (`#screen.appearance-dark ~ dialog…`); `color-scheme`.
- **My budget-preview note** inserted outside the flex `Field` (it had collapsed the payment input
  to width 0 — caught by the E2E suite).
- Mobile tables/transaction history use horizontal scroll with keyboard-focusable region; navigation
  mobile variants (`mc*`/`mw*`/`md*`, bottom nav, compact role menu); safe-area not regressed.

Existing MVP re-run confirms no regressions on mobile.

## 3. Functional audit (roles)

Verified against the running app + API + E2E. **Working**: registration/auth (session cookie,
role checks, rate limiting, password rules); project creation + funding; **simulated funding**;
**Stellar testnet funding verification** (network, USDC issuer/contract, amount, source, destination,
**hash memo**, duplicate-tx rejection, project-age check); contractor + worker invitations
(single-use, 7-day expiry, supersede, email+role match, decline); budget visibility; task
assign + edit-safe create; worker submit; contractor approve/reject; **client confirmation**
(`clientApprovalRequired`); payout authorization; **prevention of duplicate payouts** (status +
attempt + `candidateTx` + lock); **pending/failed/processing** + **reconcile**; payment history;
role-scoped data (workers don’t see others’ funds); settings/profile; per-role navigation.

**Incomplete features are detected and clearly communicated** (not silently broken), matching
project docs: notifications delivery; email verification; password recovery delivery; attachments /
file & voice; allocation change requests; task reassignment; deadlines; exports; AI summary (only
when configured; never authorizes payment); Freighter wallet connection; “Can be reassigned”.
**Freighter is not present in this codebase** (funding = manual testnet transfer + hash, server
verified; payouts = server-side testnet payer + x402 facilitator; never asks for a private key;
never moves funds without explicit contractor authorization + `PAYSHARE_ENABLE_TESTNET_PAYOUTS`).

## 4. Payment infrastructure (Stellar / USDC / x402 / Freighter)

Preserved. Re-verified `workspace-settlement`, `stellar-settlement`, `funding`, `money-api`.
**Correct funding verification; accurate balances (canonical `available`); correct payment
eligibility; duplicate-payment prevention; pending transaction + network-timeout handling
(`processing`→`failed`, locked, reconcile, no auto retry); clear statuses (`pending`/`simulated`/
`processing`/`paid`/`failed`, “Simulated · No funds moved” vs “Verified payment”); authorization &
role permissions; accurate history; simulated vs testnet clearly distinguished; never executes
blockchain payments without explicit authorization; `PAYSHARE_ENABLE_TESTNET_PAYOUTS` gate.**
No Freighter integration exists to preserve (documented). No real testnet payment executed.

## 5. Figma / UX audit

Connected app uses original Figma-derived screens + live data. **Figma file not accessible
programmatically (403 without token)** — compared against in-repo `frontend/prototype/views/*` +
`SCREENS.md`. Authored mock text is replaced with real data; unsupported authored controls are
hidden or show a clear “unavailable” message; loading / empty / error / confirmation / recovery
states; actionable errors; “what to do next”. **Prioritized usability over blind layout.**

## Bugs discovered & root causes (this session)

1. **Budget “unallocated” vs “available” mismatch** (§1) — root cause above.
2. `checkBudget` `projectBudget→budgetBreakdown` throws plain `Error`, not `projectError`; split
   worker-pool/funded checks; opaque message → unified + actionable 409.
3. `amount()` integer-cents vs misleading USDC message; missing `typeof` check.
4. No `available` balance; `unallocated` ignored verified funding.
5. No frontend “Unallocated after this task” + blocking (deployed variant); added backend-consistent.
6. `PAYSHARE_WORKSPACE_FILE` bound at module load → lazy.
7. **My `poolNote` first inserted inside flex `Field`** collapsed input width → moved outside
   (caught by E2E).
8. Modal `Scrim` `width:1440px` overflow; `f32` `nowrap`; dark-mode `<dialog>` not adapted; no
   `overflow-x` guard → CSS fixes.
9. `unallocated`/`worker_pool` vs `available` naming clarified.

## Fixes implemented

Backend `budget.mjs`, `workspace-store.mjs`, `payout-agent.mjs`, `workspace-api.mjs`.
Frontend `live-details.mjs`, `live.mjs`, `live.css`. New `backend/test/budget-allocation.test.mjs`.
Screenshots `frontend/review/audit/`. This document.

## Actual test results

- `npm test` (backend): **38 pass / 0 fail**.
- `node --test frontend/prototype/navigation.test.mjs`: **4 pass**.
- Playwright `mvp.cjs` desktop: **pass**; mobile (`PAYSHARE_MVP_MOBILE=1`): **pass**.
- Responsiveness scan: **848 states, 0 horizontal overflow**; screenshots saved.
- No real testnet payment, no Figma API diff, no Safari/Brave, no physical device (see below).

## Remaining limitations

- **Not verified on mobile Safari, Brave, or a physical phone**; Chromium only; keyboard/safe-area/
  `svh` behavior needs on-device QA. Horizontal-overflow + layout verified programmatically.
- **Figma not diffed** (no API token; 403); matched in-repo Figma-derived markup + docs instead.
- **No real Stellar testnet payout** submitted; facilitator/ledger verified with **mock** facilitator
  + test ledger (as existing tests do); real testnet needs funded payer + trustline + facilitator
  key. **Freighter not implemented** (not in scope of this codebase); manual hash + server check.
- **Notifications, email verification, password recovery delivery, attachments, voice, allocation
  change, reassignment, deadlines, exports** are **unavailable and labeled**, not implemented.
- **`unallocated` (budget-pool) vs `available` (funded)**: `available` is the actionable number;
  some legacy Figma labels still show `unallocated`.
- `checkBudget` keeps original semantics (budget settable before funding; committed obligations
  must be funded) — verified against all existing tests + E2E.
- Single-instance + local JSON persistence (documented); no multi-instance locking.

## Deployment requirements

- Node.js 22+; `npm ci`; `npm start`; **one instance**; persistent volume; `PAYSHARE_USERS_FILE` +
  `PAYSHARE_WORKSPACE_FILE` on it; `npm run init:workspace` once; back up both together;
  `PAYSHARE_SECURE_COOKIES=true` over HTTPS; `PORT`. (Per README.)
- Simulation works with no extra config. **Testnet payouts only** with `PAYSHARE_ENABLE_TESTNET_
  PAYOUTS=true`, Stellar testnet `STELLAR_NETWORK`/`STELLAR_NETWORK_PASSPHRASE`, Circle testnet
  `USDC_CONTRACT_ID`, funded testnet `STELLAR_SECRET_KEY` payer with XLM + USDC trustline, and a
  matching x402 facilitator (`FACILITATOR*`; OpenZeppelin needs `FACILITATOR_PRIMARY_API_KEY`).
  **No secrets in repo/env changes; none added.** Keep `PAYSHARE_ENABLE_TESTNET_PAYOUTS` off for
  simulation-only demo. **Not claiming full functionality; workflows verified in Simulation +
  mock testnet; real testnet + device QA outstanding.**
