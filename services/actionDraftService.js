const ActionDraft = require('../models/ActionDraft');
const AuditLog = require('../models/AuditLog');
const { enqueueEvent } = require('./outboxService');

const DEFAULT_TTL_MS = 30 * 60 * 1000;

function draftStateError(status, expiresAt, now = new Date()) {
  if (status === 'executed') return null;
  if (status !== 'pending') return 'This draft is no longer pending.';
  if (new Date(expiresAt).getTime() <= now.getTime()) return 'This draft has expired.';
  return null;
}

// Callers supply an already validated preview and the current trip and user.
async function createDraft({ tripId, createdBy, type, payload, targetVersion = null }, now = new Date()) {
  return ActionDraft.create({
    tripId, createdBy, type, payload, targetVersion,
    expiresAt: new Date(now.getTime() + DEFAULT_TTL_MS)
  });
}

// The caller provides a transaction-aware domain handler. All database changes
// made by the handler must use the supplied session.
async function executeDraft({ draftId, tripId, actorId, handler, getTargetVersion, now = new Date() }) {
  const session = await ActionDraft.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const draft = await ActionDraft.findOne({ _id: draftId, tripId, createdBy: actorId }).session(session);
      if (!draft) throw new Error('Draft not found.');
      if (draft.status === 'executed') {
        result = draft.result;
        return;
      }
      const stateError = draftStateError(draft.status, draft.expiresAt, now);
      if (stateError) throw new Error(stateError);
      if (typeof handler !== 'function') throw new Error('A domain handler is required.');
      if (draft.targetVersion !== null && draft.targetVersion !== undefined) {
        if (typeof getTargetVersion !== 'function') throw new Error('A target version reader is required.');
        const currentVersion = await getTargetVersion(draft, session);
        if (String(currentVersion) !== String(draft.targetVersion)) throw new Error('The target changed. Create a new preview.');
      }
      draft.status = 'executing';
      await draft.save({ session });
      result = await handler(draft, session);
      draft.status = 'executed';
      draft.result = result;
      draft.executedAt = now;
      await draft.save({ session });
      await AuditLog.create([{
        tripId, actorId, action: 'ASSISTANT_ACTION_CONFIRMED',
        target: { type: 'ACTION_DRAFT', id: String(draft._id) },
        reason: draft.type
      }], { session });
      await enqueueEvent({
        key: 'action:' + draft._id,
        tripId, type: 'assistant.action.executed',
        sourceType: 'action_draft', sourceId: String(draft._id),
        payload: { actionType: draft.type }
      }, { session });
    });
    return result;
  } finally {
    await session.endSession();
  }
}

async function cancelDraft({ draftId, tripId, actorId }) {
  return ActionDraft.findOneAndUpdate(
    { _id: draftId, tripId, createdBy: actorId, status: 'pending' },
    { status: 'cancelled' }, { new: true }
  );
}

module.exports = { createDraft, executeDraft, cancelDraft, draftStateError, DEFAULT_TTL_MS };
