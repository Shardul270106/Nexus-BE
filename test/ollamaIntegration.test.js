const test = require('node:test');
const assert = require('node:assert/strict');
const { ollamaChat } = require('../services/ollamaService');
const { requestOllamaDocument } = require('../services/ollamaDocumentService');
const { extractReceipt, extractItinerary } = require('../services/documentExtractionService');
const { answerTripQuestion } = require('../services/tripAssistantService');

test('Ollama SDK sends cloud chat with model, bearer key and image', async () => {
  let sent;
  const result = await ollamaChat([{ role: 'user', content: 'Read bill', images: [Buffer.from('bill').toString('base64')] }], {
    apiKey: 'test-key', model: 'glm-5.3-flash', fetchRequest: async (url, options) => {
      sent = { url, headers: new Headers(options.headers), body: JSON.parse(options.body) };
      return new Response(JSON.stringify({ message: { content: 'Bill read' }, done: true }), { status: 200 });
    }
  });
  assert.equal(result, 'Bill read');
  assert.equal(new URL(sent.url).href, 'https://ollama.com/api/chat');
  assert.equal(sent.headers.get('authorization'), 'Bearer test-key');
  assert.equal(sent.body.model, 'glm-5.3-flash');
  assert.equal(sent.body.messages[0].images[0], 'YmlsbA==');
  assert.equal(sent.body.stream, false);
});

test('chat checks can report cloud payment errors without a live request', async () => {
  await assert.rejects(ollamaChat([{ role: 'user', content: 'test' }], {
    apiKey: 'test-key', model: 'glm-5.3-flash', throwOnError: true,
    fetchRequest: async () => new Response(JSON.stringify({ error: 'Payment required' }), { status: 402 })
  }), error => error.status_code === 402 || error.status === 402);
});

test('document prompts attach images and recover JSON wrapped in prose', async () => {
  let message;
  const result = await requestOllamaDocument('receipt', { image: Buffer.from('bill') }, {
    chat: async messages => { message = messages[0]; return 'Result: {"merchant":"Cafe","amount":120}'; }
  });
  assert.equal(message.images[0], 'YmlsbA==');
  assert.equal(result.merchant, 'Cafe');
  assert.equal(result.amount, 120);
});

test('bill vision is preferred and OCR checks the total', async () => {
  const result = await extractReceipt(Buffer.from('bill'), 'bill.png', 'image/png', {
    ollamaEnabled: true, recognize: async () => 'Cafe\nGrand Total INR 120.00',
    ollamaRequest: async (kind, input) => {
      assert.equal(kind, 'receipt');
      assert.ok(input.image);
      return { merchant: 'Cafe', amount: 125, currency: 'INR', category: 'FOOD' };
    }
  });
  assert.equal(result.method, 'ollama-vision');
  assert.match(result.warnings[0].message, /total differs/i);
});

test('Ollama failure falls back to OCR text and Groq when configured', async t => {
  const original = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = 'test-key';
  t.after(() => { if (original === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = original; });
  const result = await extractReceipt(Buffer.from('bill'), 'bill.png', 'image/png', {
    ollamaEnabled: true, recognize: async () => 'Cafe\nGrand Total INR 120.00',
    ollamaRequest: async () => null,
    request: async (kind, input) => { assert.match(input.text, /Grand Total/); return { merchant: 'Cafe', amount: 120, currency: 'INR' }; }
  });
  assert.equal(result.method, 'groq-text');
  assert.equal(result.amount, 120);
});

test('itinerary extraction uses the preferred model and flags foreign booking costs', async () => {
  const result = await extractItinerary(Buffer.from('pdf'), {
    currency: 'INR', aiEnabled: true,
    pdfExtract: async () => ({ text: 'Hotel booking USD 100', pages: 1, method: 'pdf-text' }),
    requestPreferred: async (kind, input) => {
      assert.equal(kind, 'itinerary');
      assert.match(input.text, /Hotel booking/);
      return { method: 'ollama-text', data: [{ kind: 'booking', title: 'Hotel', cost: 100, currency: 'USD' }] };
    }
  });
  assert.equal(result.method, 'ollama-text');
  assert.equal(result.items[0].cost, null);
  assert.match(result.warnings[0].message, /USD 100/);
});

test('opt-in RAG assistant uses Ollama with retrieved records and sources', async t => {
  const old = process.env.ASSISTANT_LLM_ENABLED;
  process.env.ASSISTANT_LLM_ENABLED = 'true';
  t.after(() => { if (old === undefined) delete process.env.ASSISTANT_LLM_ENABLED; else process.env.ASSISTANT_LLM_ENABLED = old; });
  const data = { trip: { _id: 't1', name: 'Goa' }, itineraryBlocks: [{ _id: 'i1', title: 'Beach walk', date: '2026-07-20', category: 'ACTIVITY' }], participants: [] };
  const answer = await answerTripQuestion(data, 'When is the beach walk?', {
    ollamaEnabled: true, ollama: async messages => { assert.match(messages[1].content, /Beach walk/); return 'The beach walk is on 2026-07-20.'; }
  });
  assert.equal(answer.mode, 'ollama');
  assert.ok(answer.sources.some(source => source.id === 'i1'));
});
