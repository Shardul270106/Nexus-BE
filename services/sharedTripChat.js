function sharedActionSummary(type, payload = {}, result) {
  if (type === 'expense.create') {
    return `Added expense: ${payload.description || 'Expense'} · ${payload.currency || ''} ${Number(payload.amount || 0).toFixed(2)}`.trim();
  }
  if (type === 'itinerary.add') return `Added to itinerary: ${payload.title || 'Activity'} · ${payload.date || ''}`.trim();
  if (type === 'document.import') {
    const count = Array.isArray(payload.items) ? payload.items.length : 0;
    return `Imported an itinerary document with ${count} ${count === 1 ? 'entry' : 'entries'}.`;
  }
  return 'Updated the trip.';
}

module.exports = { sharedActionSummary };
