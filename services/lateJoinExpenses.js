const { buildExpenseShares } = require('./expenseShares');

function planLateJoin(expense, newcomer, people, selection) {
  const ids = [...new Set([...(expense.participants || []).map(p => String(p.memberId)), String(newcomer._id)])];
  const method = selection.splitMethod || expense.participants?.[0]?.shareType || 'EQUAL';
  if (!['EQUAL', 'WEIGHTED', 'CUSTOM', 'PERCENTAGE'].includes(method)) {
    return { error: 'Choose equal, weighted, exact or percentage.' };
  }
  const manual = ['CUSTOM', 'PERCENTAGE'].includes(method);
  const entries = manual ? selection.participants : ids.map(memberId => ({ memberId }));
  if (!Array.isArray(entries) || entries.length !== ids.length ||
      new Set(entries.map(p => String(p.memberId))).size !== ids.length ||
      entries.some(p => !ids.includes(String(p.memberId)))) {
    return { error: 'Include each original participant and the new member exactly once.' };
  }
  return buildExpenseShares(entries, method, expense.amount, people);
}

module.exports = { planLateJoin };
