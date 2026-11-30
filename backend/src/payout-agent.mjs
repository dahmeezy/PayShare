import { StrKey } from "@stellar/stellar-sdk";
import { projectError } from "./project-store.mjs";
import { projectBudget } from "./workspace-store.mjs";

const usdc = cents => (cents / 100).toFixed(2).replace(/\.00$/, "") + " USDC";

// One canonical check used for task creation, budget changes, expenses and payouts.
// Money is integer cents. Verified funding must cover contractor compensation,
// approved expenses and every task allocation, counted once. Completed payouts
// remain part of `allocated`; they are never added on top of the funding again.
export function checkBudget(project) {
  const totals = projectBudget(project);
  const required = totals.allocated + totals.expenses + totals.contractor_comp;
  const fundedCents = totals.funded;
  const totalBudget = totals.total_budget;

  if (totals.worker_pool < 0) {
    throw projectError(
      "Project funds must cover expenses, compensation and all allocations. " +
      `Approved expenses (${usdc(totals.expenses)}) + contractor compensation (${usdc(totals.contractor_comp)}) ` +
      `exceed the total budget (${usdc(totalBudget)}). Lower them or raise the budget.`, 409);
  }
  if (totals.allocated > totals.worker_pool) {
    throw projectError(
      "Project funds must cover expenses, compensation and all allocations. " +
      `Allocations (${usdc(totals.allocated)}) exceed the worker pool (${usdc(totals.worker_pool)}). ` +
      `Reduce allocations, lower expenses/compensation, or raise the budget.`, 409);
  }
  // Funding must cover expenses, compensation and every allocation once there is
  // committed work (or before payout). Budget can be set before money arrives.
  if (project.tasks.length > 0 && required > fundedCents) {
    const shortfall = required - fundedCents;
    throw projectError(
      "Project funds must cover expenses, compensation and all allocations. " +
      `Need ${usdc(required)} total (allocations ${usdc(totals.allocated)} + expenses ${usdc(totals.expenses)} + ` +
      `compensation ${usdc(totals.contractor_comp)}); only ${usdc(fundedCents)} verified. ` +
      `Add ${usdc(shortfall)} more verified funding, reduce the amount, or lower expenses/compensation.`, 409);
  }
}

// Both modes use the same decision. AI summaries never authorize or submit payouts.
export function payoutTerms(project, task) {
  if (task.status !== "approved") throw projectError("Contractor approval is required", 409);
  if (task.clientApprovalRequired && !task.clientApprovedAt) throw projectError("Client confirmation is required", 409);
  if (task.payout.status !== "pending") throw projectError("A payout already exists for this task", 409);
  if (project.mode === "testnet" && (!StrKey.isValidEd25519PublicKey(task.recipient || "") || task.recipient === project.payer)) {
    throw projectError("Assign the task with a valid worker Stellar wallet", 409);
  }
  checkBudget(project);
  return { amount: task.amount, recipient: task.recipient, payer: project.payer };
}
