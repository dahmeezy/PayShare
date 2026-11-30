// Keep money calculations in cents to avoid floating-point rounding problems.
export function toCents(amount) {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
    throw new Error("Amount must be a non-negative number");
  }
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents) || Math.abs(amount * 100 - cents) > 0.000001) {
    throw new Error("Amount must have at most two decimal places");
  }
  return cents;
}

// Only approved, documented expenses count against the budget.
export function approvedExpenseTotal(expenses) {
  return expenses.reduce((total, expense) => {
    if (!expense.approved) return total;
    if (typeof expense.description !== "string" || !expense.description.trim()) {
      throw new Error("Approved expenses need a description");
    }
    return total + toCents(expense.amount);
  }, 0);
}

// Canonical, non-throwing breakdown shared by every caller. Money is integer cents.
// `paid` counts worker allocations that have completed payout; paid work stays in
// `allocated` so it is never counted twice.
export function budgetTotals(project, payouts = {}) {
  const totalBudget = toCents(project.budget);
  const expenses = Array.isArray(project.expenses)
    ? approvedExpenseTotal(project.expenses)
    : toCents(project.expenses);
  const contractorComp = toCents(project.contractorPay);
  const workerPool = totalBudget - expenses - contractorComp;
  const allocated = project.workers.reduce((sum, worker) => sum + toCents(worker.allocation), 0);
  const paid = project.workers.reduce((sum, worker) =>
    sum + (payouts[worker.id]?.status === "paid" ? toCents(worker.allocation) : 0), 0);
  return {
    total_budget: totalBudget,
    expenses,
    contractor_comp: contractorComp,
    worker_pool: workerPool,
    allocated,
    paid,
    pending: allocated - paid,
    unallocated: workerPool - allocated,
  };
}

export function budgetBreakdown(project, payouts = {}) {
  const totals = budgetTotals(project, payouts);
  if (totals.worker_pool < 0 || totals.allocated > totals.worker_pool) {
    throw new Error("Budget exceeded: expenses, compensation and allocations cannot exceed the budget");
  }
  return totals;
}
