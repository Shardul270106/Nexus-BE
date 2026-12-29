const ACTION_TYPES = new Set(['expense.create', 'document.import', 'itinerary.add']);

function shouldQueueN8n(event) {
  return event?.type === 'assistant.action.executed'
    && event.sourceType === 'action_draft'
    && ACTION_TYPES.has(event.payload?.actionType);
}

function buildN8nEvent(event) {
  if (!shouldQueueN8n(event)) throw new Error('Unsupported automation event.');
  return {
    eventId: String(event._id),
    key: event.key,
    type: event.type,
    tripId: String(event.tripId),
    sourceType: event.sourceType,
    sourceId: event.sourceId,
    actionType: event.payload.actionType,
    occurredAt: new Date(event.createdAt).toISOString()
  };
}

function readN8nResponse(body) {
  if (!body || body.accepted !== true || typeof body.title !== 'string' || typeof body.message !== 'string') {
    throw new Error('Invalid automation response.');
  }
  const title = body.title.trim();
  const message = body.message.trim();
  if (!title || title.length > 100 || !message || message.length > 400) {
    throw new Error('Invalid automation notification.');
  }
  return { title, message };
}

module.exports = { shouldQueueN8n, buildN8nEvent, readN8nResponse };
