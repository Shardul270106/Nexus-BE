const test = require('node:test');
const assert = require('node:assert/strict');
const { buildExpenseShares } = require('../services/expenseShares');
const { planLateJoin } = require('../services/lateJoinExpenses');

const people = [
  { _id: 'a', tier_multiplier: 1 },
  { _id: 'b', tier_multiplier: 2 },
  { _id: 'c', tier_multiplier: 1 }
];
const entries = people.map(p => ({ memberId: p._id }));
const sumCents = shares => shares.reduce((sum, p) => sum + Math.round(p.share * 100), 0);

test('equal and weighted shares preserve the full amount in cents', () => {
  for (const method of ['EQUAL', 'WEIGHTED']) {
    const result = buildExpenseShares(entries, method, 100.01, people);
    assert.equal(result.error, undefined);
    assert.equal(sumCents(result.participants), 10001);
  }
  const weighted = buildExpenseShares(entries, 'WEIGHTED', 100, people);
  assert.deepEqual(weighted.participants.map(p => p.share), [25, 50, 25]);
});

test('manual splits validate totals and duplicate participants', () => {
  assert.ok(buildExpenseShares([{ memberId: 'a', customAmount: 9 }], 'CUSTOM', 10, people).error);
  assert.ok(buildExpenseShares([{ memberId: 'a', customPercentage: 50 }], 'PERCENTAGE', 10, people).error);
  assert.ok(buildExpenseShares([{ memberId: 'a' }, { memberId: 'a' }], 'EQUAL', 10, people).error);
  const result = buildExpenseShares([
    { memberId: 'a', customPercentage: 33.33 },
    { memberId: 'b', customPercentage: 66.67 }
  ], 'PERCENTAGE', 10.01, people);
  assert.equal(sumCents(result.participants), 1001);
});

test('late joining includes only original participants and the newcomer', () => {
  const expense = { amount: 90, participants: [
    { memberId: 'a', share: 45, shareType: 'EQUAL' },
    { memberId: 'b', share: 45, shareType: 'EQUAL' }
  ] };
  const result = planLateJoin(expense, people[2], people, { splitMethod: 'EQUAL' });
  assert.deepEqual(result.participants.map(p => p.share), [30, 30, 30]);
  assert.ok(planLateJoin(expense, people[2], people, {
    splitMethod: 'CUSTOM', participants: [{ memberId: 'a', customAmount: 90 }]
  }).error);
});
