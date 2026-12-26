const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const Notification = require('../models/Notification');

router.use(auth);
router.get('/', async (req, res, next) => {
  try {
    const notifications = await Notification.find({ userId: req.user.userId, inApp: true })
      .sort({ createdAt: -1 }).limit(100);
    res.json({ success: true, notifications });
  } catch (err) { next(err); }
});
router.post('/:id/read', async (req, res, next) => {
  try {
    await Notification.updateOne({ _id: req.params.id, userId: req.user.userId, inApp: true }, { readAt: new Date() });
    res.json({ success: true });
  } catch (err) { next(err); }
});
module.exports = router;
