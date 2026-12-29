const express = require('express');
const router = express.Router();
const Trip = require('../models/Trip');
const Participant = require('../models/Participant');
const Expense = require('../models/Expense');
const Booking = require('../models/Booking');
const ItineraryBlock = require('../models/ItineraryBlock');
const AuditLog = require('../models/AuditLog');
const LedgerEntry = require('../models/LedgerEntry');
const Payment = require('../models/Payment');
const Refund = require('../models/Refund');
const Settlement = require('../models/Settlement');
const Invitation = require('../models/Invitation');
const Notification = require('../models/Notification');
const auth = require('../middleware/auth');
const { recalculateParticipantBalances } = require('../services/calculationService');
const { createDemoTrip } = require('../services/demoTrip');
const { isFeatureEnabled } = require('../services/assistantFeatures');
const { answerTripQuestion } = require('../services/tripAssistantService');
const AssistantMessage = require('../models/AssistantMessage');
const KnowledgeChunk = require('../models/KnowledgeChunk');
const ActionDraft = require('../models/ActionDraft');
const OutboxEvent = require('../models/OutboxEvent');
const TripDocument = require('../models/TripDocument');
const TripPoll = require('../models/TripPoll');
const TripGroupMessage = require('../models/TripGroupMessage');
const { createPoll, voteOnPoll, resolvePlace } = require('../services/tripCoordinationService');
const { createDraft, executeDraft, cancelDraft } = require('../services/actionDraftService');
const { previewItineraryAddition, executeItineraryAddition } = require('../services/itineraryDraftAction');
const { documentHash, extractReceipt, extractItinerary } = require('../services/documentExtractionService');
const { storeTripFile, removeTripFile, openTripFile } = require('../services/tripFileStorage');
const { prepareExpense, prepareImport, findImportWarnings, findExpenseWarnings, importContextVersion, ensureDocumentAvailable, executeExpenseDraft, executeImportDraft } = require('../services/documentDraftActions');
const multer = require('multer');
const documentUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });

function receiveDocument(req, res, next) {
  documentUpload.single('file')(req, res, error => {
    if (error) return res.status(400).json({ success: false, message: 'Upload one file up to 10 MB.' });
    next();
  });
}

// Helper to generate unique readable invite code
const generateInviteCode = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'EXP-';
  for (let i = 0; i < 4; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
};

// POST /api/v1/trips - Create trip
router.post('/', auth, async (req, res) => {
  try {
    const {
      name, description, destination, start_date, end_date, currency,
      budget, cost_sharing_model, refund_policy, rounding_method, settings
    } = req.body;

    if (!name || !start_date || !end_date) {
      return res.status(400).json({ success: false, message: 'Please provide trip name, start date, and end date.' });
    }

    // Ensure unique inviteCode
    let inviteCode = generateInviteCode();
    while (await Trip.findOne({ inviteCode })) {
      inviteCode = generateInviteCode();
    }

    const trip = new Trip({
      name,
      description: description || '',
      destination: destination || '',
      organizer_id: req.user.userId,
      inviteCode,
      invitationMode: 'email',
      start_date: new Date(start_date),
      end_date: new Date(end_date),
      currency: currency || 'USD',
      budget: budget || 0,
      cost_sharing_model: cost_sharing_model || 'equal',
      refund_policy: refund_policy || 'full',
      rounding_method: rounding_method || 'last_person',
      settings: settings || {}
    });

    await trip.save();

    // Auto-create Organizer as first confirmed participant
    const hostParticipant = new Participant({
      trip_id: trip._id,
      user_id: req.user.userId,
      name: req.user.name,
      email: req.user.email,
      phone: req.user.phone || '',
      upi_id: req.user.upi_id || '',
      venmo_handle: req.user.venmo_handle || '',
      status: 'active',
      arrival_date: trip.start_date,
      departure_date: trip.end_date
    });
    await hostParticipant.save();

    // Log action
    await AuditLog.create({
      tripId: trip._id,
      action: 'TRIP_CREATED',
      actorId: req.user.userId,
      actorName: req.user.name,
      target: { type: 'TRIP', id: trip._id.toString() },
      reason: 'Created new group trip'
    });

    res.status(201).json({ success: true, trip, hostParticipant });
  } catch (err) {
    console.error('Create trip error:', err);
    res.status(500).json({ success: false, message: 'Server error creating trip.' });
  }
});

router.post('/demo', auth, async (req, res, next) => {
  try {
    const trip = await createDemoTrip(req.user);
    res.status(201).json({ success: true, trip });
  } catch (err) { next(err); }
});

// POST /api/v1/trips/join - Member joins trip with invite code
router.post('/join', auth, async (req, res) => {
  try {
    const { inviteCode } = req.body;
    if (!inviteCode || !inviteCode.trim()) {
      return res.status(400).json({ success: false, message: 'Please provide a valid Trip Invite Code.' });
    }

    const cleanCode = inviteCode.trim().toUpperCase();
    const trip = await Trip.findOne({ inviteCode: cleanCode });
    if (!trip) {
      return res.status(404).json({ success: false, message: 'No trip found matching this invite code. Please check with your host.' });
    }
    if (trip.invitationMode === 'email') {
      return res.status(400).json({ success: false, message: 'This trip requires an email invitation from its owner.' });
    }

    // Check if user is already a participant
    let participant = await Participant.findOne({
      trip_id: trip._id,
      $or: [{ user_id: req.user.userId }, { email: req.user.email.toLowerCase() }]
    });

    if (participant) {
      if (!participant.user_id) {
        participant.user_id = req.user.userId;
        await participant.save();
      }
      return res.json({
        success: true,
        message: `You are already part of "${trip.name}"!`,
        tripId: trip._id,
        trip
      });
    }

    // Create participant for member
    participant = new Participant({
      trip_id: trip._id,
      user_id: req.user.userId,
      name: req.user.name,
      email: req.user.email.toLowerCase(),
      phone: req.user.phone || '',
      upi_id: req.user.upi_id || '',
      venmo_handle: req.user.venmo_handle || '',
      status: 'confirmed',
      arrival_date: trip.start_date,
      departure_date: trip.end_date,
      cost_tier: 'STANDARD',
      tier_multiplier: 1.0
    });
    await participant.save();

    await recalculateParticipantBalances(trip._id);

    await AuditLog.create({
      tripId: trip._id,
      action: 'MEMBER_JOINED',
      actorId: req.user.userId,
      actorName: req.user.name,
      target: { type: 'PARTICIPANT', id: participant._id.toString() },
      reason: `${req.user.name} joined trip via invite code ${cleanCode}`
    });

    res.status(201).json({
      success: true,
      message: `Successfully joined "${trip.name}"!`,
      tripId: trip._id,
      trip
    });
  } catch (err) {
    console.error('Join trip error:', err);
    res.status(500).json({ success: false, message: 'Server error joining trip.' });
  }
});

// GET /api/v1/trips - List all trips for logged-in user
router.get('/', auth, async (req, res) => {
  try {
    // Find participants matching user_id or email
    const participantRecords = await Participant.find({
      status: { $in: ['active', 'confirmed'] },
      $or: [{ user_id: req.user.userId }, { email: req.user.email.toLowerCase() }]
    });
    const tripIds = participantRecords.map(p => p.trip_id);

    const trips = await Trip.find({
      $or: [{ organizer_id: req.user.userId }, { _id: { $in: tripIds } }]
    }).populate('organizer_id', 'name email').sort({ createdAt: -1 });

    // Backfill inviteCode for any legacy trips
    for (const t of trips) {
      if (!t.inviteCode) {
        t.inviteCode = generateInviteCode();
        await t.save();
      }
    }

    // Attach isOrganizer flag
    const formattedTrips = trips.map(t => {
      const orgId = t.organizer_id?._id ? t.organizer_id._id.toString() : t.organizer_id?.toString();
      const isOrganizer = orgId === req.user.userId.toString();
      return {
        ...t.toObject(),
        isOrganizer
      };
    });

    res.json({ success: true, trips: formattedTrips });
  } catch (err) {
    console.error('List trips error:', err);
    res.status(500).json({ success: false, message: 'Server error fetching trips.' });
  }
});

// GET /api/v1/trips/:tripId - Get single trip details with stats
async function getTripWorkspace(req, res) {
  try {
    const trip = await Trip.findById(req.params.tripId).populate('organizer_id', 'name email');
    if (!trip) {
      return res.status(404).json({ success: false, message: 'Trip not found.' });
    }

    if (!trip.inviteCode) {
      trip.inviteCode = generateInviteCode();
      await trip.save();
    }

    const participants = await Participant.find({ trip_id: trip._id });
    if (trip.invitationMode === 'email' &&
        String(trip.organizer_id?._id || trip.organizer_id) !== String(req.user.userId) &&
        !participants.some(p => ['active', 'confirmed'].includes(p.status) && String(p.user_id) === String(req.user.userId))) {
      return res.status(403).json({ success: false, message: 'Join this trip by accepting an invitation first.' });
    }
    const coordinationRequest = req.path.includes('/coordination') && !req.path.endsWith('/coordination/assistant');
    const expenses = coordinationRequest ? [] : await Expense.find({ tripId: trip._id, status: { $ne: 'DELETED' } }).populate('payerId', 'name email');
    const bookings = coordinationRequest ? [] : await Booking.find({ trip_id: trip._id, status: { $ne: 'cancelled' } });
    const itineraryBlocks = coordinationRequest ? [] : await ItineraryBlock.find({ trip_id: trip._id }).lean();

    // Ensure balances are updated
    if (!coordinationRequest) await recalculateParticipantBalances(trip._id);
    const updatedParticipants = coordinationRequest ? participants : await Participant.find({ trip_id: trip._id });

    const totalExpenseCost = expenses.reduce((sum, e) => sum + e.amount, 0);
    const totalBookingCost = bookings.reduce((sum, b) => sum + b.total_cost, 0);

    // Current user's participant profile
    const myParticipant = updatedParticipants.find(p =>
      ['active', 'confirmed'].includes(p.status) &&
      ((p.user_id && p.user_id.toString() === req.user.userId) ||
        (trip.invitationMode !== 'email' && p.email === req.user.email))
    );

    if (req.path.includes('/coordination')) {
      const sharedChat = isFeatureEnabled('assistant');
      const voting = isFeatureEnabled('voting');
      if (!sharedChat && !voting) return res.status(404).json({ success: false, message: 'Group planning is disabled.' });
      const isHost = String(trip.organizer_id?._id || trip.organizer_id) === String(req.user.userId);
      if (!myParticipant && !isHost) return res.status(403).json({ success: false, message: 'Join the trip first.' });
      try {
        if (req.method === 'GET') {
          const messages = await TripGroupMessage.find({ tripId: trip._id }).sort({ createdAt: -1, _id: -1 }).limit(100).lean();
          const polls = await TripPoll.find({
            tripId: trip._id,
            $or: [
              { _id: { $in: messages.filter(m => m.pollId).map(m => m.pollId) } },
              { status: { $in: ['open', 'needs_review'] } }
            ]
          }).lean();
          return res.json({ success: true, messages: messages.reverse(), polls });
        }
        if (req.path.endsWith('/messages')) {
          const text = String(req.body.text || '').trim();
          if (!text || text.length > 2000) throw new Error('Enter a message up to 2,000 characters.');
          const message = await TripGroupMessage.create({
            tripId: trip._id, userId: req.user.userId, senderName: req.user.name || 'Traveler', text
          });
          return res.status(201).json({ success: true, message });
        }
        if (req.path.endsWith('/assistant')) {
          if (!sharedChat) return res.status(404).json({ success: false, message: 'Trip assistant is disabled.' });
          const question = String(req.body.message || '').trim();
          if (!question || question.length > 2000) throw new Error('Enter a question up to 2,000 characters.');
          const answer = await answerTripQuestion({ trip, participants: updatedParticipants, expenses, bookings, itineraryBlocks }, question);
          const messages = await TripGroupMessage.create([
            { tripId: trip._id, userId: req.user.userId, senderName: req.user.name || 'Traveler', kind: 'message', text: question },
            { tripId: trip._id, senderName: 'NexusTrip Assistant', kind: 'assistant', text: answer.text, sources: answer.sources }
          ]);
          return res.status(201).json({ success: true, messages });
        }
        if (!voting) return res.status(404).json({ success: false, message: 'Voting is disabled.' });
        if (req.path.endsWith('/polls')) {
          const poll = await createPoll({ trip, participants, actor: req.user, isHost, input: req.body });
          return res.status(201).json({ success: true, poll });
        }
        if (req.path.endsWith('/votes') || req.path.endsWith('/decision')) {
          const poll = await voteOnPoll({
            tripId: trip._id, pollId: req.params.pollId, userId: req.user.userId,
            option: req.body.option, decision: req.path.endsWith('/decision'), isHost
          });
          return res.json({ success: true, poll });
        }
        if (req.path.endsWith('/resolve')) {
          if (!isHost) return res.status(403).json({ success: false, message: 'Only the organizer can resolve a conflict.' });
          if (typeof req.body.accept !== 'boolean') throw new Error('Choose whether to add the place.');
          const poll = await resolvePlace({ tripId: trip._id, pollId: req.params.pollId, accept: req.body.accept });
          return res.json({ success: true, poll });
        }
      } catch (error) { return res.status(400).json({ success: false, message: error.message }); }
    }

    if (req.path.endsWith('/documents')) {
      if (!isFeatureEnabled('assistant') || !isFeatureEnabled('documentImport')) {
        return res.status(404).json({ success: false, message: 'Document import is disabled.' });
      }
      const isHost = String(trip.organizer_id?._id || trip.organizer_id) === String(req.user.userId);
      if (!myParticipant && !isHost) return res.status(403).json({ success: false, message: 'Join the trip first.' });
      const kind = req.body.kind;
      const file = req.file;
      if (!file || !['receipt', 'itinerary'].includes(kind)) return res.status(400).json({ success: false, message: 'Choose a bill or itinerary file.' });
      if (kind === 'itinerary' && !isHost) return res.status(403).json({ success: false, message: 'Only the host can import an itinerary.' });
      const allowed = kind === 'itinerary' ? ['application/pdf'] : ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
      if (!allowed.includes(file.mimetype)) return res.status(400).json({ success: false, message: 'Unsupported document format.' });
      const contentHash = documentHash(file.buffer);
      const existing = await TripDocument.findOne({ tripId: trip._id, contentHash });
      if (existing?.status === 'imported') return res.status(409).json({ success: false, message: 'This file was already imported.' });
      if (existing && existing.kind !== kind) return res.status(409).json({ success: false, message: 'This file was already classified differently.' });
      let storedKey = '';
      try {
        const extractedData = kind === 'receipt'
          ? await extractReceipt(file.buffer, file.originalname, file.mimetype)
          : await extractItinerary(file.buffer, { currency: trip.currency });
        if (req.body.shareToGroup === 'true' && !existing?.storageKey) storedKey = await storeTripFile(file, trip._id, req.user.userId);
        const doc = await TripDocument.findOneAndUpdate({ tripId: trip._id, contentHash, status: { $ne: 'imported' } }, {
          $set: { extractedData, status: 'review', ...(storedKey ? { storageKey: storedKey } : {}) },
          $setOnInsert: { uploadedBy: req.user.userId, kind, originalName: file.originalname, sizeBytes: file.size, mediaType: file.mimetype }
        }, { upsert: true, new: true, setDefaultsOnInsert: true });
        const warnings = [...(extractedData.warnings || []), ...(kind === 'itinerary' ? findImportWarnings(extractedData.items, itineraryBlocks, bookings) : [])];
        return res.json({ success: true, documentId: doc._id, extractedData, warnings });
      } catch (error) {
        if (storedKey) await removeTripFile(storedKey).catch(() => {});
        return res.status(400).json({ success: false, message: error.message });
      }
    }

    if (req.path.includes('/action-drafts')) {
      if (!isFeatureEnabled('assistant')) return res.status(404).json({ success: false, message: 'Trip assistant is disabled.' });
      if (!myParticipant && String(trip.organizer_id?._id || trip.organizer_id) !== String(req.user.userId)) {
        return res.status(403).json({ success: false, message: 'Join this trip to use action drafts.' });
      }
      const actorId = req.user.userId;
      const tripId = trip._id;
      try {
        if (req.method === 'POST' && !req.params.draftId) {
          const type = req.body.type;
          const isHost = String(trip.organizer_id?._id || trip.organizer_id) === String(actorId);
          const input = req.body.payload || {};
          let payload;
          if (type === 'expense.create') {
            if (!isHost && trip.settings?.allowMemberExpenses === false) return res.status(403).json({ success: false, message: 'Members cannot add expenses.' });
            await ensureDocumentAvailable(input.documentId, tripId, 'receipt');
            const { shares, ...expense } = await prepareExpense(input, trip);
            payload = { ...expense, documentId: input.documentId || null };
          } else if (type === 'document.import') {
            if (!isHost) return res.status(403).json({ success: false, message: 'Only the host can import an itinerary.' });
            if (!input.documentId) throw new Error('An itinerary document is required.');
            await ensureDocumentAvailable(input.documentId, tripId, 'itinerary');
            payload = prepareImport(input, trip);
          } else if (type === 'itinerary.add') {
            if (!isHost) return res.status(403).json({ success: false, message: 'Only the trip host can add itinerary blocks through this action.' });
            payload = previewItineraryAddition(input, trip);
          } else return res.status(400).json({ success: false, message: 'This action type is not available yet.' });
          const targetVersion = type === 'document.import' ? importContextVersion(itineraryBlocks, bookings) : null;
          const draft = await createDraft({ tripId, createdBy: actorId, type, payload, targetVersion, shareToGroup: req.body.shareToGroup === true });
          const warnings = type === 'document.import' ? findImportWarnings(payload.items, itineraryBlocks, bookings)
            : type === 'expense.create' ? findExpenseWarnings(payload, expenses) : [];
          return res.status(201).json({ success: true, draft, warnings });
        }
        if (req.params.draftOperation === 'cancel') {
          const draft = await cancelDraft({ draftId: req.params.draftId, tripId, actorId });
          return draft ? res.json({ success: true, draft }) : res.status(404).json({ success: false, message: 'Pending draft not found.' });
        }
        if (req.params.draftOperation === 'confirm') {
          const result = await executeDraft({
            draftId: req.params.draftId, tripId, actorId, actorName: req.user.name,
            getTargetVersion: async (_, session) => {
              const blocks = await ItineraryBlock.find({ trip_id: tripId }).session(session);
              const activeBookings = await Booking.find({ trip_id: tripId, status: { $ne: 'cancelled' } }).session(session);
              return importContextVersion(blocks, activeBookings);
            },
            handler: async (draft, session) => {
              const currentTrip = await Trip.findById(tripId).session(session);
              if (!currentTrip) throw new Error('Trip not found.');
              const isHost = String(currentTrip.organizer_id) === String(actorId);
              if (draft.type === 'expense.create') {
                if (!isHost && currentTrip.settings?.allowMemberExpenses === false) throw new Error('Members cannot add expenses.');
                return executeExpenseDraft(draft, session, currentTrip);
              }
              if (!isHost) throw new Error('Only the trip host can import itinerary items.');
              if (draft.type === 'document.import') return executeImportDraft(draft, session, currentTrip);
              if (draft.type === 'itinerary.add') return executeItineraryAddition(draft, session, currentTrip);
              throw new Error('This action type is not available yet.');
            }
          });
          return res.json({ success: true, result });
        }
        const draft = await ActionDraft.findOne({ _id: req.params.draftId, tripId, createdBy: actorId });
        return draft ? res.json({ success: true, draft }) : res.status(404).json({ success: false, message: 'Draft not found.' });
      } catch (error) {
        return res.status(400).json({ success: false, message: error.message });
      }
    }

    if (req.path.endsWith('/assistant/messages')) {
      if (!isFeatureEnabled('assistant')) return res.status(404).json({ success: false, message: 'Trip assistant is disabled.' });
      if (!myParticipant && String(trip.organizer_id?._id || trip.organizer_id) !== String(req.user.userId)) {
        return res.status(403).json({ success: false, message: 'Join this trip to use the assistant.' });
      }
      const scope = { tripId: trip._id, userId: req.user.userId };
      if (req.method === 'GET') {
        const messages = await AssistantMessage.find(scope).sort({ createdAt: -1 }).limit(50).lean();
        return res.json({ success: true, messages: messages.reverse() });
      }
      const question = typeof req.body.message === 'string' ? req.body.message.trim() : '';
      if (!question || question.length > 2000) {
        return res.status(400).json({ success: false, message: 'Enter a question of up to 2,000 characters.' });
      }
      const answer = await answerTripQuestion({
        trip, participants: updatedParticipants, expenses, bookings, itineraryBlocks
      }, question);
      const messages = await AssistantMessage.create([
        { ...scope, role: 'user', text: question },
        { ...scope, role: 'assistant', ...answer }
      ]);
      return res.json({ success: true, messages });
    }

    res.json({
      success: true,
      assistantEnabled: isFeatureEnabled('assistant'),
      documentImportEnabled: isFeatureEnabled('assistant') && isFeatureEnabled('documentImport'),
      groupPlanningEnabled: isFeatureEnabled('voting'),
      trip,
      participants: updatedParticipants,
      expenses,
      bookings,
      itineraryBlocks: itineraryBlocks || [],
      myParticipant,
      stats: {
        totalSpent: totalExpenseCost + totalBookingCost,
        totalExpenses: totalExpenseCost,
        totalBookings: totalBookingCost,
        budget: trip.budget || 0,
        budgetUsedPercentage: trip.budget > 0 ? Math.round(((totalExpenseCost + totalBookingCost) / trip.budget) * 100) : 0,
        participantCount: updatedParticipants.length
      }
    });
  } catch (err) {
    console.error('Get trip error:', err);
    res.status(500).json({ success: false, message: 'Server error fetching trip details.' });
  }
}

router.get('/:tripId/assistant/messages', auth, getTripWorkspace);
router.get('/:tripId/coordination', auth, getTripWorkspace);
router.post('/:tripId/coordination/messages', auth, getTripWorkspace);
router.post('/:tripId/coordination/assistant', auth, getTripWorkspace);
router.post('/:tripId/coordination/polls', auth, getTripWorkspace);
router.post('/:tripId/coordination/polls/:pollId/votes', auth, getTripWorkspace);
router.post('/:tripId/coordination/polls/:pollId/decision', auth, getTripWorkspace);
router.post('/:tripId/coordination/polls/:pollId/resolve', auth, getTripWorkspace);
router.post('/:tripId/assistant/messages', auth, getTripWorkspace);
router.post('/:tripId/documents', auth, receiveDocument, getTripWorkspace);
router.get('/:tripId/documents/:documentId/file', auth, async (req, res) => {
  try {
    const trip = await Trip.findById(req.params.tripId).select('organizer_id invitationMode').lean();
    if (!trip) return res.status(404).json({ success: false, message: 'Trip not found.' });
    const member = String(trip.organizer_id) === String(req.user.userId) || await Participant.exists({
      trip_id: trip._id, status: { $in: ['active', 'confirmed'] },
      $or: [{ user_id: req.user.userId }, ...(trip.invitationMode !== 'email' ? [{ email: req.user.email }] : [])]
    });
    if (!member) return res.status(403).json({ success: false, message: 'Join the trip first.' });
    const doc = await TripDocument.findOne({ _id: req.params.documentId, tripId: trip._id, status: 'imported', sharedAt: { $ne: null } }).lean();
    if (!doc?.storageKey) return res.status(404).json({ success: false, message: 'Shared file not found.' });
    res.type(doc.mediaType);
    res.attachment(doc.originalName);
    const stream = openTripFile(doc.storageKey);
    stream.on('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); });
    stream.pipe(res);
  } catch { if (!res.headersSent) res.status(400).json({ success: false, message: 'Unable to open the file.' }); }
});
router.post('/:tripId/action-drafts', auth, getTripWorkspace);
router.get('/:tripId/action-drafts/:draftId', auth, getTripWorkspace);
router.post('/:tripId/action-drafts/:draftId/:draftOperation(confirm|cancel)', auth, getTripWorkspace);
router.get('/:tripId', auth, getTripWorkspace);

// PUT /api/v1/trips/:tripId - Update trip details & settings
router.put('/:tripId', auth, async (req, res) => {
  try {
    const trip = await Trip.findById(req.params.tripId);
    if (!trip) {
      return res.status(404).json({ success: false, message: 'Trip not found.' });
    }

    // Check authorization (must be organizer or co-organizer)
    if (trip.organizer_id.toString() !== req.user.userId) {
      return res.status(403).json({ success: false, message: 'Only the organizer can modify trip settings.' });
    }

    const {
      name, description, destination, start_date, end_date, currency,
      budget, status, cost_sharing_model, refund_policy, rounding_method, settings
    } = req.body;

    if (name) trip.name = name;
    if (description !== undefined) trip.description = description;
    if (destination !== undefined) trip.destination = destination;
    if (start_date) trip.start_date = new Date(start_date);
    if (end_date) trip.end_date = new Date(end_date);
    if (currency) trip.currency = currency;
    if (budget !== undefined) trip.budget = budget;
    if (status) trip.status = status;
    if (cost_sharing_model) trip.cost_sharing_model = cost_sharing_model;
    if (refund_policy) trip.refund_policy = refund_policy;
    if (rounding_method) trip.rounding_method = rounding_method;
    if (settings) trip.settings = { ...trip.settings, ...settings };

    await trip.save();

    await AuditLog.create({
      tripId: trip._id,
      action: 'TRIP_UPDATED',
      actorId: req.user.userId,
      actorName: req.user.name,
      target: { type: 'TRIP', id: trip._id.toString() },
      reason: 'Updated trip parameters'
    });

    res.json({ success: true, trip });
  } catch (err) {
    console.error('Update trip error:', err);
    res.status(500).json({ success: false, message: 'Server error updating trip.' });
  }
});

// DELETE /api/v1/trips/:tripId - Permanently delete entire trip
router.delete('/:tripId', auth, async (req, res) => {
  try {
    const trip = await Trip.findById(req.params.tripId);
    if (!trip) {
      return res.status(404).json({ success: false, message: 'Trip not found.' });
    }
    if (trip.organizer_id.toString() !== req.user.userId) {
      return res.status(403).json({ success: false, message: 'Only the trip host can delete this trip.' });
    }

    const tripId = trip._id;

    const storedDocuments = await TripDocument.find({ tripId, storageKey: { $nin: ['', null] } }).select('storageKey').lean();
    for (const doc of storedDocuments) await removeTripFile(doc.storageKey);

    // Permanently remove all trip-related collections and data
    await Promise.all([
      Participant.deleteMany({ trip_id: tripId }),
      Expense.deleteMany({ tripId: tripId }),
      Booking.deleteMany({ trip_id: tripId }),
      AuditLog.deleteMany({ tripId: tripId }),
      LedgerEntry.deleteMany({ trip_id: tripId }),
      Payment.deleteMany({ trip_id: tripId }),
      Refund.deleteMany({ trip_id: tripId }),
      Settlement.deleteMany({ tripId: tripId }),
      Invitation.deleteMany({ tripId }),
      Notification.deleteMany({ tripId }),
      AssistantMessage.deleteMany({ tripId }),
      KnowledgeChunk.deleteMany({ tripId }),
      ActionDraft.deleteMany({ tripId }),
      OutboxEvent.deleteMany({ tripId }),
      TripDocument.deleteMany({ tripId }),
      TripPoll.deleteMany({ tripId }),
      TripGroupMessage.deleteMany({ tripId }),
      Trip.findByIdAndDelete(tripId)
    ]);

    res.json({ success: true, message: `Trip "${trip.name}" and all associated records have been permanently deleted.` });
  } catch (err) {
    console.error('Delete trip error:', err);
    res.status(500).json({ success: false, message: 'Server error deleting trip.' });
  }
});

module.exports = router;
