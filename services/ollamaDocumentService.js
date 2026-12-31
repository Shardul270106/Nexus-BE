const { ollamaChat } = require('./ollamaService');
const { documentPrompts, parseObject } = require('./groqDocumentService');

async function requestModelDocument(kind, { text = '', image } = {}, { chat = ollamaChat, timeoutMs = 60000 } = {}) {
  const prompt = kind === 'transcription'
    ? 'Transcribe the visible document faithfully. Preserve labels, dates, amounts and table rows. Return only the text, marking unreadable sections as [unreadable].'
    : documentPrompts[kind];
  if (!prompt || (!text.trim() && !image)) return null;
  const message = { role: 'user', content: `${prompt}${text ? '\n\nDocument text:\n' + text : '\n\nRead the attached document image.'}` };
  if (image) message.images = [image.toString('base64')];
  const started = Date.now();
  const result = await chat([message], { timeoutMs });
  if (kind === 'transcription' || !result) return kind === 'transcription' ? result : null;
  const parsed = parseObject(result);
  if (parsed) return parsed;
  const object = result.match(/\{[\s\S]*\}/)?.[0];
  if (object && parseObject(object)) return parseObject(object);
  const remaining = timeoutMs - (Date.now() - started);
  if (remaining < 5000) return null;
  const repaired = await chat([{ role: 'user', content: `${prompt}\n\nConvert this extraction into the requested JSON object only.\n${result.slice(0, 12000)}` }], { timeoutMs: remaining });
  return parseObject(repaired);
}

module.exports = { requestOllamaDocument: requestModelDocument, requestModelDocument };
