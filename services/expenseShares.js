const toCents = value => Math.round(Number(value) * 100);
const fromCents = value => value / 100;

function buildExpenseShares(rawParticipants, splitType, amount, eligibleParticipants) {
  if (!['EQUAL', 'WEIGHTED', 'PERCENTAGE', 'CUSTOM', 'BY_ITEM'].includes(splitType)) {
    return { error: 'Choose a supported expense split method.' };
  }
  if (!Array.isArray(rawParticipants) || rawParticipants.length === 0) {
    return { error: 'Select at least one participant for this expense.' };
  }
  const normalized = rawParticipants.map(item => {
    const memberId = item?.memberId || item;
    const participant = eligibleParticipants.find(person => String(person._id) === String(memberId));
    return { item, memberId, participant };
  });
  if (normalized.some(entry => !entry.participant)) return { error: 'One or more expense participants do not belong to this trip.' };
  if (new Set(normalized.map(entry => String(entry.memberId))).size !== normalized.length) {
    return { error: 'A participant cannot be included in an expense more than once.' };
  }

  const totalCents = toCents(amount);
  if (!Number.isFinite(totalCents) || totalCents < 0) return { error: 'Expense amount must be a valid non-negative amount.' };
  if (splitType === 'WEIGHTED') {
    const weights = normalized.map(({ participant }) => Number(participant.tier_multiplier || 1));
    if (weights.some(weight => !Number.isFinite(weight) || weight <= 0)) return { error: 'All multipliers must be positive.' };
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const exact = weights.map(weight => totalCents * weight / totalWeight);
    const shares = exact.map(Math.floor);
    let remainder = totalCents - shares.reduce((sum, value) => sum + value, 0);
    const order = exact.map((value, index) => ({ index, fraction: value - Math.floor(value) }))
      .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
    for (let i = 0; remainder > 0; i++, remainder--) shares[order[i % order.length].index]++;
    return { participants: normalized.map((entry, index) => ({
      memberId: entry.memberId, share: fromCents(shares[index]), shareType: splitType
    })) };
  }
  const cents = normalized.map(({ item }) => {
    if (splitType === 'EQUAL') return 0;
    if (splitType === 'PERCENTAGE') {
      const percentage = Number(item.customPercentage);
      return Number.isFinite(percentage) && percentage >= 0 ? toCents((totalCents / 100) * percentage) : NaN;
    }
    const amountValue = Number(item.customAmount ?? item.share ?? 0);
    return Number.isFinite(amountValue) && amountValue >= 0 ? toCents(amountValue) : NaN;
  });

  if (splitType === 'EQUAL') {
    const perPerson = Math.floor(totalCents / normalized.length);
    const shares = normalized.map(() => perPerson);
    shares[shares.length - 1] += totalCents - perPerson * shares.length;
    return { participants: normalized.map((entry, index) => ({ memberId: entry.memberId, share: fromCents(shares[index]), shareType: splitType })) };
  }

  if (cents.some(value => !Number.isFinite(value))) return { error: 'Every participant must have a valid non-negative share.' };
  if (splitType === 'PERCENTAGE') {
    const percentages = normalized.reduce((sum, { item }) => sum + Number(item.customPercentage), 0);
    if (Math.abs(percentages - 100) > 0.0001) return { error: 'Participant percentages must add up to 100%.' };
    const exact = normalized.map(({ item }) => (totalCents * Number(item.customPercentage)) / 100);
    const shares = exact.map(Math.floor);
    let remainder = totalCents - shares.reduce((sum, value) => sum + value, 0);
    const order = exact.map((value, index) => ({ index, fraction: value - Math.floor(value) }))
      .sort((a, b) => b.fraction - a.fraction || b.index - a.index);
    for (let index = 0; remainder > 0; index++, remainder--) shares[order[index % order.length].index]++;
    cents.splice(0, cents.length, ...shares);
  } else if (cents.reduce((sum, value) => sum + value, 0) !== totalCents) {
    return { error: 'Participant shares must add up exactly to the expense total.' };
  }

  return {
    participants: normalized.map(({ item, memberId }, index) => ({
      memberId,
      share: fromCents(cents[index]),
      shareType: splitType,
      ...(splitType === 'PERCENTAGE' ? { customPercentage: Number(item.customPercentage) } : {}),
      ...(splitType === 'CUSTOM' ? { customAmount: fromCents(cents[index]) } : {})
    }))
  };
}


module.exports = { buildExpenseShares };
