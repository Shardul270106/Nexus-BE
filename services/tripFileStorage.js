const mongoose = require('mongoose');
const { GridFSBucket, ObjectId } = mongoose.mongo;
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

function bucket() {
  return new GridFSBucket(mongoose.connection.db, { bucketName: 'tripAttachments' });
}

async function storeTripFile(file, tripId, userId) {
  const stream = bucket().openUploadStream(file.originalname, {
    metadata: { tripId, uploadedBy: userId, mediaType: file.mimetype }
  });
  await pipeline(Readable.from(file.buffer), stream);
  return String(stream.id);
}

async function removeTripFile(key) {
  await bucket().delete(new ObjectId(key));
}

function openTripFile(key) {
  return bucket().openDownloadStream(new ObjectId(key));
}

module.exports = { storeTripFile, removeTripFile, openTripFile };
