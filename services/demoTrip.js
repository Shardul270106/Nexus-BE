const Trip = require('../models/Trip');
const Participant = require('../models/Participant');
const Booking = require('../models/Booking');
const Expense = require('../models/Expense');
const { buildExpenseShares } = require('./expenseShares');
const { recalculateParticipantBalances } = require('./calculationService');

async function createDemoTrip(user) {
  const start = new Date();
  const day = n => new Date(start.getTime() + n * 86400000);
  const trip = await Trip.create({
    name: 'Thailand Ski & Beach Adventure 2026', destination: 'Phuket & Chiang Mai, Thailand',
    description: 'A sample trip with fictional travelers and shared expenses.',
    organizer_id: user.userId, start_date: start, end_date: day(7), currency: 'INR',
    budget: 4500, invitationMode: 'email', isDemo: true
  });
  const people = await Participant.create([
    { trip_id: trip._id, user_id: user.userId, name: user.name, email: user.email, status: 'active', arrival_date: start, departure_date: day(7) },
    ...[
      ['Alice Walker', 'alice.walker@example.com', 'STANDARD', 1],
      ['Bob Miller', 'bob.miller@example.com', 'STUDENT', 0.8],
      ['Charlie Zhang', 'charlie.zhang@example.com', 'SPONSOR', 1.2]
    ].map(([name, email, cost_tier, tier_multiplier]) => ({
      trip_id: trip._id, name, email, cost_tier, tier_multiplier, status: 'confirmed',
      arrival_date: start, departure_date: day(7)
    }))
  ]);
  const shares = amount => buildExpenseShares(people.map(p => ({ memberId: p._id })), 'EQUAL', amount, people).participants;
  for (const [description, total_cost, type, end] of [
    ['Grand Beach Resort Villa (4 Nights)', 1600, 'accommodation', 4],
    ['Private Island Catamaran Tour', 600, 'activity', 2]
  ]) {
    await Booking.create({
      trip_id: trip._id, description, type, location: 'Phuket, Thailand', total_cost, currency: 'INR',
      start_date: day(type === 'activity' ? 2 : 0), end_date: day(end), paid_by: people[0]._id,
      payment_status: 'paid_in_full', amount_paid: total_cost,
      assigned_participants: shares(total_cost).map(p => ({ participant_id: p.memberId, amount_owed: p.share }))
    });
  }
  for (const [description, amount, category, payer] of [
    ['Group Welcome Dinner & Drinks', 320, 'FOOD', 0],
    ['Airport Shuttle & Taxi Fare', 140, 'TRANSPORT', 1]
  ]) {
    await Expense.create({
      tripId: trip._id, description, amount, category, currency: 'INR',
      payerId: people[payer]._id, participants: shares(amount)
    });
  }
  await recalculateParticipantBalances(trip._id);
  return trip;
}

module.exports = { createDemoTrip };
