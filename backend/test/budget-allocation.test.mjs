import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import request from "supertest";
import { budgetTotals, budgetBreakdown, toCents } from "../src/budget.mjs";
import { checkBudget } from "../src/payout-agent.mjs";
import { projectBudget } from "../src/workspace-store.mjs";

const password = "isolated-test-password";
const prefix = "/api/workspace";

// ── Pure canonical calculations ──────────────────────────────────────────────

test("budgetTotals counts verified funding, compensation, expenses, allocations and paid work once", () => {
  // 4 USDC budget, 4 USDC verified funding, no comp/expenses, one 1 USDC task.
  const project = {
    budget: 400, compensation: 0, expenses: [], funding: [{ amount: 400, transaction: null }],
    tasks: [{ id: "t", amount: 100, payout: { status: "pending" } }],
  };
  const t = projectBudget(project);
  assert.equal(t.total_budget, 400);
  assert.equal(t.allocated, 100);
  assert.equal(t.available, 300, "1 USDC task leaves 3 USDC available");
  assert.equal(t.unallocated, 300);
});

test("a task worth 1 USDC leaves the available balance reduced by exactly 1 USDC", () => {
  const before = projectBudget({ budget: 400, compensation: 0, expenses: [], funding: [{ amount: 400, transaction: null }], tasks: [] });
  assert.equal(before.available, 400);
  const after = projectBudget({
    budget: 400, compensation: 0, expenses: [], funding: [{ amount: 400, transaction: null }],
    tasks: [{ id: "t", amount: 100, payout: { status: "pending" } }],
  });
  assert.equal(after.available, 300);
});

test("available accounts for verified funding only, not the unfunded budget", () => {
  const p = { budget: 400, compensation: 0, expenses: [], funding: [{ amount: 300, transaction: null }], tasks: [] };
  const t = projectBudget(p);
  assert.equal(t.total_budget, 400);
  assert.equal(t.funded, 300);
  assert.equal(t.available, 300, "only verified funding is available");
  assert.equal(t.unallocated, 400, "unallocated budget is separate from funded availability");
});

test("contractor compensation and approved expenses reduce available; unapproved do not", () => {
  const p = {
    budget: 1000, compensation: 100, funding: [{ amount: 1000, transaction: null }],
    expenses: [
      { description: "Supplies", amount: 50, approved: true },
      { description: "Unapproved", amount: 999, approved: false },
    ],
    tasks: [{ id: "t", amount: 100, payout: { status: "pending" } }],
  };
  const t = projectBudget(p);
  assert.equal(t.expenses, 50);
  assert.equal(t.contractor_comp, 100);
  assert.equal(t.allocated, 100);
  assert.equal(t.available, 1000 - 50 - 100 - 100);
});

test("completed payouts are not double-counted", () => {
  const p = {
    budget: 1000, compensation: 0, expenses: [], funding: [{ amount: 1000, transaction: null }],
    tasks: [{ id: "t", amount: 200, payout: { status: "paid", amount: 200 } }],
  };
  const t = projectBudget(p);
  assert.equal(t.allocated, 200, "paid work remains allocated once");
  assert.equal(t.available, 800, "funding is not reduced again on payout");
  assert.equal(t.paid, 200);
  assert.equal(t.pending, 0);
});

test("sub-cent and invalid money is rejected", () => {
  assert.equal(toCents(1), 100);
  assert.equal(toCents(1.05), 105);
  assert.throws(() => toCents(1.234), /two decimal places/);
  assert.throws(() => toCents(-1));
  assert.throws(() => toCents("1"));
  assert.throws(() => toCents(NaN));
});

// ── checkBudget: single backend rule, actionable messages ────────────────────

const fundedProject = (over = {}) => ({
  budget: 400, compensation: 0, expenses: [], funding: [{ amount: 400, transaction: null }], tasks: [], ...over,
});

test("checkBudget accepts a 1 USDC task when 4 USDC is funded", () => {
  assert.doesNotThrow(() => checkBudget(fundedProject({ tasks: [{ id: "t", amount: 100, payout: { status: "pending" } }] })));
});

test("checkBudget rejects allocations exceeding verified funding with an actionable message", () => {
  assert.throws(
    () => checkBudget(fundedProject({ funding: [{ amount: 300, transaction: null }], tasks: [{ id: "t", amount: 400, payout: { status: "pending" } }] })),
    err => {
      assert.equal(err.status, 409);
      assert.match(err.message, /Project funds must cover expenses, compensation and all allocations/);
      assert.match(err.message, /Need 4 USDC total/);
      assert.match(err.message, /only 3 USDC verified/);
      assert.match(err.message, /Add 1 USDC more verified funding/);
      return true;
    });
});

test("checkBudget counts compensation and expenses and rejects exceeding total budget", () => {
  // comp 1 + expense 1 + task 2.5 = 4.5 > 4 USDC total budget
  assert.throws(
    () => checkBudget(fundedProject({ compensation: 100, expenses: [{ description: "x", amount: 100, approved: true }],
      tasks: [{ id: "t", amount: 250, payout: { status: "pending" } }] })),
    err => err.status === 409 && /Project funds must cover expenses, compensation and all allocations/.test(err.message));
  // comp 1 + expense 1 = 2 <= 4 is fine with no tasks (budget can be set before money arrives)
  assert.doesNotThrow(() => checkBudget(fundedProject({ compensation: 100, expenses: [{ description: "x", amount: 100, approved: true }], tasks: [] })));
  // ...but comp + expense exceeding the total budget is rejected
  assert.throws(
    () => checkBudget(fundedProject({ compensation: 100, expenses: [{ description: "x", amount: 100, approved: true }],
      funding: [{ amount: 150, transaction: null }], tasks: [], budget: 150 })),
    err => err.status === 409);
});

test("checkBudget still holds for payouts after a task is already committed", () => {
  // 1 USDC task + everything else fits; payout itself does not change totals.
  const p = fundedProject({ tasks: [{ id: "t", amount: 100, status: "approved", payout: { status: "pending" } }] });
  assert.doesNotThrow(() => checkBudget(p));
});

// ── budgetBreakdown (shared workshop app) remains intact ─────────────────────

test("budgetBreakdown throws when allocations exceed the worker pool", () => {
  assert.throws(() => budgetBreakdown({ budget: 10, expenses: 0, contractorPay: 0, workers: [{ id: "a", allocation: 11 }] }), /Budget exceeded/);
});

// ── End-to-end regression: frontend `available` == backend enforcement ───────

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "payshare-budget-"));
  process.env.PAYSHARE_WORKSPACE_FILE = join(dir, "workspace.json");
  process.env.PAYSHARE_USERS_FILE = join(dir, "users.json");
  process.env.PAYSHARE_SECURE_COOKIES = "false";
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = await import("../src/workspace-store.mjs");
  await store.initializeWorkspace();
  return { createApp: (await import("../src/server.mjs")).createApp };
}

test("API: 1 USDC task on a funded project reports 3 USDC available and a clear error when it doesn't fit", async t => {
  const { createApp } = await setup(t);
  const app = createApp();
  const account = async (who, role) => {
    const agent = request.agent(app);
    const email = who + "@example.test";
    await agent.post("/api/register").send({ name: who, email, role, password }).expect(201);
    return { agent, email };
  };
  const client = await account("Client", "client");
  const contractor = await account("Contractor", "contractor");
  const worker = await account("Worker", "worker");

  const { body: project } = await client.agent.post(prefix + "/projects").send({ name: "T", budget: 400, mode: "preview" }).expect(201);
  const base = prefix + "/projects/" + project.id;
  await client.agent.post(base + "/invitations").send({ role: "contractor", email: contractor.email }).expect(200)
    .then(async res => contractor.agent.post(prefix + "/invitations/respond").send({ token: res.body.token, decision: "accept" }).expect(200));
  await contractor.agent.post(base + "/invitations").send({ role: "worker", email: worker.email }).expect(200)
    .then(async res => worker.agent.post(prefix + "/invitations/respond").send({ token: res.body.token, decision: "accept" }).expect(200));
  const members = (await contractor.agent.get(prefix + "/projects").expect(200)).body.find(p => p.id === project.id).members;
  const workerId = members.find(m => m.role === "worker").id;

  // 4 USDC project budget; record 4 USDC simulated funding.
  await client.agent.post(base + "/funding").send({ amount: 400 }).expect(200);

  // Before any task: available == 4 USDC.
  let view = (await contractor.agent.get(prefix + "/projects").expect(200)).body.find(p => p.id === project.id);
  assert.equal(view.funded, 400);
  assert.equal(view.totals.available, 400);

  // Assign a task worth 1 USDC (100 cents). Same value the frontend previews.
  await contractor.agent.post(base + "/tasks").send({
    title: "Tiny", description: "One dollar", workerId: workerId, allocation: 100, clientApprovalRequired: false,
  }).expect(200);

  view = (await contractor.agent.get(prefix + "/projects").expect(200)).body.find(p => p.id === project.id);
  // Frontend "Unallocated after this task: 3 USDC" == backend available == 3 USDC.
  assert.equal(view.totals.allocated, 100);
  assert.equal(view.totals.available, 300, "Unallocated after this task: 3 USDC");

  // A second task exceeding remaining available is rejected by backend validation (not bypassed).
  await contractor.agent.post(base + "/tasks").send({
    title: "Too big", description: "x", workerId: workerId, allocation: 400, clientApprovalRequired: false,
  }).expect(409).expect(res => {
    assert.match(res.body.error, /Project funds must cover expenses, compensation and all allocations/);
  });
});

