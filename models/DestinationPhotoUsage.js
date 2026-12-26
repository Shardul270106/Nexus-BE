const mongoose = require('mongoose');

const usageSchema = new mongoose.Schema({
  _id: String,
  reservations: { type: Number, default: 0 }
});

module.exports = mongoose.model('DestinationPhotoUsage', usageSchema);
