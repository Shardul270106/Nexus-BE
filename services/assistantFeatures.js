const featureVariables = {
  assistant: 'FEATURE_TRIP_ASSISTANT',
  indexing: 'FEATURE_RAG_INDEXING',
  documentImport: 'FEATURE_DOCUMENT_IMPORT',
  voting: 'FEATURE_ITINERARY_VOTING',
  weather: 'FEATURE_DAILY_WEATHER',
  reminders: 'FEATURE_BOOKING_REMINDERS'
};

function isFeatureEnabled(feature, env = process.env) {
  const variable = featureVariables[feature];
  return Boolean(variable && String(env[variable] || '').toLowerCase() === 'true');
}

module.exports = { isFeatureEnabled, featureVariables };
