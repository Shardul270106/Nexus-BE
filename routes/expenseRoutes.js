const express = require('express');
const router = express.Router({ mergeParams: true });
const multer = require('multer');
const Expense = require('../models/Expense');
const Trip = require('../models/Trip');
const Participant = require('../models/Participant');
const AuditLog = require('../models/AuditLog');
const auth = require('../middleware/auth');
const { recalculateParticipantBalances } = require('../services/calculationService');
const { parseReceiptData } = require('../services/receiptService');

const storage = multer.memoryStorage();
const upload = multer({ storage });

const toCents = value => Math.round(Number(value) * 100);
const fromCents = value => value / 100;

const { buildExpenseShares } = require('../services/expenseShares');

// POST /api/v1/trips/:tripId/expenses - Create expense
router.post('/', auth, async (req, res) => {
  try {
    const { tripId } = req.params;
    const {
      description, merchant, category, amount, currency, date,
      payerId, participants, splitMethod, receiptUrl, aiParsed, aiConfidence,
      isSideQuest, sideQuestTitle, itineraryBlockId, subgroupTag
    } = req.body;

    const trip = await Trip.findById(tripId);
    if (!trip) {
      return res.status(404).json({ success: false, message: 'Trip not found.' });
    }

    if (trip.organizer_id.toString() !== req.user.userId && trip.settings && trip.settings.allowMemberExpenses === false) {
      return res.status(403).json({ success: false, message: 'The host has disabled members from adding expenses to this trip.' });
    }

    if (!description || amount === undefined || !payerId) {
      return res.status(400).json({ success: false, message: 'Description, amount, and payer are required.' });
    }

    const allParticipants = await Participant.find({ trip_id: tripId, status: { $in: ['active', 'confirmed'] } });
    if (trip.invitationMode === 'email' && String(trip.organizer_id) !== String(req.user.userId) &&
        !allParticipants.some(p => String(p.user_id) === String(req.user.userId))) {
      return res.status(403).json({ success: false, message: 'Join the trip before adding expenses.' });
    }
    const numAmount = fromCents(toCents(amount));
    if (!Number.isFinite(numAmount) || numAmount < 0) {
      return res.status(400).json({ success: false, message: 'Expense amount must be a valid non-negative amount.' });
    }

    // Validate payer
    const payer = allParticipants.find(p => p._id.toString() === payerId.toString());
    if (!payer) {
      return res.status(400).json({ success: false, message: 'Payer is not a valid participant in this trip.' });
    }

    const splitType = splitMethod || 'EQUAL';
    const expenseCurrency = currency || trip.currency || 'INR';
    if (expenseCurrency !== (trip.currency || 'INR')) {
      return res.status(400).json({ success: false, message: `Expense currency must match the trip currency (${trip.currency || 'INR'}) so settlement balances can be calculated correctly.` });
    }
    const splitParticipants = participants === undefined
      ? allParticipants.map(participant => ({ memberId: participant._id }))
      : participants;
    const shareResult = buildExpenseShares(splitParticipants, splitType, numAmount, allParticipants);
    if (shareResult.error) return res.status(400).json({ success: false, message: shareResult.error });

    const supportedCategories = ['ACCOMMODATION', 'FOOD', 'TRANSPORT', 'ACTIVITY', 'OTHER'];
    const normalizedCategory = String(category || 'OTHER').toUpperCase().trim();
    const expense = new Expense({
      tripId,
      payerId,
      description,
      merchant: merchant || '',
      category: supportedCategories.includes(normalizedCategory) ? normalizedCategory : 'OTHER',
      amount: numAmount,
      currency: expenseCurrency,
      date: date ? new Date(date) : new Date(),
      receiptUrl: receiptUrl || '',
      aiParsed: !!aiParsed,
      aiConfidence: aiConfidence || 0,
      isSideQuest: !!isSideQuest,
      sideQuestTitle: sideQuestTitle || '',
      itineraryBlockId: itineraryBlockId || null,
      subgroupTag: subgroupTag || '',
      participants: shareResult.participants,
      status: 'POSTED',
      approvalStatus: trip.settings?.requireHostApproval ? 'PENDING_APPROVAL' : 'APPROVED'
    });

    await expense.save();

    await recalculateParticipantBalances(tripId);

    await AuditLog.create({
      tripId,
      action: 'EXPENSE_CREATED',
      actorId: req.user.userId,
      actorName: req.user.name,
      target: { type: 'EXPENSE', id: expense._id.toString() },
      reason: `Added expense "${description}" for $${numAmount}`
    });

    res.status(201).json({ success: true, expense });
  } catch (err) {
    console.error('Create expense error:', err);
    res.status(500).json({ success: false, message: 'Server error creating expense.' });
  }
});

// GET /api/v1/trips/:tripId/expenses - List expenses
router.get('/', auth, async (req, res) => {
  try {
    const { tripId } = req.params;
    const { category, status } = req.query;

    const filter = { tripId };
    if (category) filter.category = category;
    if (status) filter.status = status;
    else filter.status = { $ne: 'DELETED' };

    const expenses = await Expense.find(filter)
      .populate('payerId', 'name email')
      .populate('participants.memberId', 'name email')
      .sort({ date: -1 });

    res.json({ success: true, expenses });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error fetching expenses.' });
  }
});

// GET /api/v1/trips/:tripId/expenses/:eid - Single expense details
router.get('/:eid', auth, async (req, res) => {
  try {
    const { tripId, eid } = req.params;
    const expense = await Expense.findOne({ _id: eid, tripId })
      .populate('payerId', 'name email')
      .populate('participants.memberId', 'name email');

    if (!expense) {
      return res.status(404).json({ success: false, message: 'Expense not found.' });
    }

    res.json({ success: true, expense });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error fetching expense details.' });
  }
});

// PUT /api/v1/trips/:tripId/expenses/:eid - Edit expense
router.put('/:eid', auth, async (req, res) => {
  try {
    const { tripId, eid } = req.params;
    const expense = await Expense.findOne({ _id: eid, tripId });
    if (!expense) {
      return res.status(404).json({ success: false, message: 'Expense not found.' });
    }

    const trip = await Trip.findById(tripId);
    if (!trip) {
      return res.status(404).json({ success: false, message: 'Trip not found.' });
    }

    const isHost = trip.organizer_id.toString() === req.user.userId;
    if (!isHost) {
      if (!expense.isSideQuest) {
        return res.status(403).json({ success: false, message: 'Only the trip host can edit general expenses. Members can only edit their own side quests.' });
      }
      const memberPart = await Participant.findOne({
        trip_id: tripId,
        $or: [{ user_id: req.user.userId }, { email: req.user.email.toLowerCase() }]
      });
      if (!memberPart) {
        return res.status(403).json({ success: false, message: 'You are not a participant in this trip.' });
      }
    }

    const { description, merchant, category, amount, currency, date, payerId, participants, splitMethod, isSideQuest, sideQuestTitle } = req.body;
    const changes = [];
    const normalizedAmount = amount === undefined ? expense.amount : fromCents(toCents(amount));
    const amountChanged = amount !== undefined && normalizedAmount !== Number(expense.amount);
    const previousIds = (expense.participants || []).map(p => String(p.memberId));
    const tripParticipants = (await Participant.find({ trip_id: tripId })).filter(p =>
      ['active', 'confirmed'].includes(p.status) || previousIds.includes(String(p._id)) || String(p._id) === String(expense.payerId)
    );

    if (description && description !== expense.description) {
      changes.push({ field: 'description', before: expense.description, after: description });
      expense.description = description;
    }
    if (merchant !== undefined && merchant !== expense.merchant) {
      changes.push({ field: 'merchant', before: expense.merchant, after: merchant });
      expense.merchant = merchant;
    }
    if (category && category !== expense.category) {
      changes.push({ field: 'category', before: expense.category, after: category });
      expense.category = category;
    }
    if (amount !== undefined && (!Number.isFinite(Number(amount)) || Number(amount) < 0)) {
      return res.status(400).json({ success: false, message: 'Expense amount must be a valid non-negative amount.' });
    }
    if (amountChanged) {
      changes.push({ field: 'amount', before: expense.amount, after: normalizedAmount });
      expense.amount = normalizedAmount;
    }
    if (payerId && payerId.toString() !== expense.payerId.toString()) {
      if (!tripParticipants.some(participant => String(participant._id) === String(payerId))) {
        return res.status(400).json({ success: false, message: 'Payer is not a valid participant in this trip.' });
      }
      changes.push({ field: 'payerId', before: expense.payerId, after: payerId });
      expense.payerId = payerId;
    }
    if (date) expense.date = new Date(date);
    if (isSideQuest !== undefined) expense.isSideQuest = !!isSideQuest;
    if (sideQuestTitle !== undefined) expense.sideQuestTitle = sideQuestTitle || '';
    if (itineraryBlockId !== undefined) expense.itineraryBlockId = itineraryBlockId || null;
    if (subgroupTag !== undefined) expense.subgroupTag = subgroupTag || '';

    if (participants !== undefined || splitMethod !== undefined || amountChanged) {
      const splitType = splitMethod || expense.participants[0]?.shareType || 'EQUAL';
      const splitParticipants = participants === undefined
        ? expense.participants.map(participant => ({
          memberId: participant.memberId,
          share: participant.share,
          customAmount: participant.customAmount,
          customPercentage: participant.customPercentage
        }))
        : participants;
      const shareResult = buildExpenseShares(splitParticipants, splitType, expense.amount, tripParticipants);
      if (shareResult.error) return res.status(400).json({ success: false, message: shareResult.error });
      changes.push({ field: 'participants', before: expense.participants.length, after: shareResult.participants.length });
      expense.participants = shareResult.participants;
    }

    if (changes.length > 0) {
      expense.editHistory.push({
        editedAt: new Date(),
        editedBy: req.user.userId,
        changes
      });
    }

    await expense.save();
    await recalculateParticipantBalances(tripId);

    await AuditLog.create({
      tripId,
      action: 'EXPENSE_EDITED',
      actorId: req.user.userId,
      actorName: req.user.name,
      target: { type: 'EXPENSE', id: eid },
      changes,
      reason: `Edited expense "${expense.description}"`
    });

    res.json({ success: true, expense });
  } catch (err) {
    console.error('Edit expense error:', err);
    res.status(500).json({ success: false, message: 'Server error editing expense.' });
  }
});

// DELETE /api/v1/trips/:tripId/expenses/:eid - Soft delete expense
router.delete('/:eid', auth, async (req, res) => {
  try {
    const { tripId, eid } = req.params;
    const expense = await Expense.findOne({ _id: eid, tripId });
    if (!expense) {
      return res.status(404).json({ success: false, message: 'Expense not found.' });
    }

    const trip = await Trip.findById(tripId);
    if (!trip) {
      return res.status(404).json({ success: false, message: 'Trip not found.' });
    }

    const isHost = trip.organizer_id.toString() === req.user.userId;
    if (!isHost) {
      if (!expense.isSideQuest) {
        return res.status(403).json({ success: false, message: 'Only the trip host can delete general expenses. Members can only delete their own side quests.' });
      }
      const memberPart = await Participant.findOne({
        trip_id: tripId,
        $or: [{ user_id: req.user.userId }, { email: req.user.email.toLowerCase() }]
      });
      if (!memberPart) {
        return res.status(403).json({ success: false, message: 'You are not a participant in this trip.' });
      }
    }

    expense.status = 'DELETED';
    await expense.save();

    await recalculateParticipantBalances(tripId);

    await AuditLog.create({
      tripId,
      action: 'EXPENSE_DELETED',
      actorId: req.user.userId,
      actorName: req.user.name,
      target: { type: 'EXPENSE', id: eid },
      reason: `Deleted expense "${expense.description}" ($${expense.amount})`
    });

    res.json({ success: true, message: 'Expense deleted successfully.', expense });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error deleting expense.' });
  }
});

// POST /api/v1/receipts/parse-receipt - Production Groq AI Receipt & Bill Parser
router.post('/parse-receipt', auth, upload.single('receipt'), async (req, res) => {
  try {
    const file = req.file;
    const fileName = file ? file.originalname : (req.body.fileName || 'receipt.jpg');
    const mimeType = file ? file.mimetype : 'image/jpeg';
    const rawTextInput = req.body.rawText || req.body.text || '';

    const parsedData = await parseReceiptData(
      file ? file.buffer : null,
      fileName,
      mimeType,
      rawTextInput
    );

    res.json({
      success: true,
      extractedData: parsedData,
      message: 'Receipt parsed successfully using Groq AI.'
    });
  } catch (err) {
    console.error('[Parse Receipt API Error]:', err);
    res.status(500).json({
      success: false,
      message: err.message || 'Failed to process receipt with AI parser.'
    });
  }
});


module.exports = router;
