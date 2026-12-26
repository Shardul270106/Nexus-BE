const express = require('express');
const router = express.Router({ mergeParams: true });
const auth = require('../middleware/auth');
const Trip = require('../models/Trip');
const Participant = require('../models/Participant');
const { getShutterstockPhotos } = require('../services/shutterstockPhotos');
const { getCommonsPhotos } = require('../services/commonsPhotos');

router.get('/', auth, async (req, res) => {
  try {
    const trip = await Trip.findById(req.params.tripId).select('destination organizer_id co_organizers');
    if (!trip) return res.status(404).json({ success: false, message: 'Trip not found.' });
    const isOrganizer = trip.organizer_id?.toString() === req.user.userId ||
      (trip.co_organizers || []).some(id => id.toString() === req.user.userId);
    const memberMatch = [{ user_id: req.user.userId }];
    if (req.user.email) memberMatch.push({ email: req.user.email });
    const membership = isOrganizer ? true : await Participant.exists({ trip_id: trip._id, $or: memberMatch });
    if (!membership) return res.status(403).json({ success: false, message: 'Trip membership required.' });
    if (!trip.destination?.trim()) return res.json({ success: true, photos: [], status: 'empty' });

    let result = { photos: [], status: 'unavailable' };
    try {
      result = await getShutterstockPhotos(trip.destination);
    } catch (error) {
      console.warn('[Destination photos]', error.message);
    }
    if (result.photos.length < 3) {
      try {
        const fallback = await getCommonsPhotos(trip.destination, 3 - result.photos.length);
        result.photos.push(...fallback);
      } catch (error) {
        console.warn('[Destination photos fallback]', error.message);
      }
    }
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Could not load destination photos.' });
  }
});

module.exports = router;
