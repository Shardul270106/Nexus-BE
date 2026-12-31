const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { nvidiaChat, readChatStream } = require('../services/nvidiaService');
const { requestNvidiaDocument } = require('../services/nvidiaDocumentService');
const { extractReceipt } = require('../services/documentExtractionService');
const { answerTripQuestion } = require('../services/tripAssistantService');

test('NVIDIA chat collects streamed content across chunk boundaries', async () => {
  let request;
  const bytes = Buffer.from('data: {"choices":[{"delta":{"content":"₹120"}}]}\n\ndata: [DONE]\n\n');
  const result = await nvidiaChat([{ role: 'user', content: 'Hello' }], {
    apiKey: 'test-key', post: async (url, payload, options) => {
      request = { url, payload, options };
      return { data: Readable.from([bytes.subarray(0, 38), bytes.subarray(38, 39), bytes.subarray(39)]) };
    }
  });
  assert.equal(result, '₹120');
  assert.equal(request.url, 'https://integrate.api.nvidia.com/v1/chat/completions');
  assert.equal(request.payload.model, 'qwen/qwen4-35b-a3b');
  assert.equal(request.options.headers.Authorization, 'Bearer test-key');
});

test('incomplete NVIDIA streams are not accepted', async () => {
  assert.equal(await readChatStream(Readable.from(['data: {"choices":[{"delta":{"content":"partial"}}]}\n'])), null);
  assert.equal(await readChatStream(Readable.from(['data: {"choices":[{"delta":{"content":"partial"},"finish_reason":"length"}]}\ndata: [DONE]\n'])), null);
});

test('NVIDIA document requests attach a data URL and parse JSON', async () => {
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const result = await requestNvidiaDocument('receipt', { image }, { chat: async messages => {
    assert.equal(messages[0].content[1].type, 'image_url');
    assert.equal(messages[0].content[1].image_url.url, 'data:image/png;base64,iVBORw==');
    return '{"merchant":"Cafe","amount":120}';
  } });
  assert.equal(result.amount, 120);
});

test('receipt prefers NVIDIA vision and checks the printed total', async () => {
  const result = await extractReceipt(Buffer.from('bill'), 'bill.png', 'image/png', {
    nvidiaEnabled: true, ollamaEnabled: false, recognize: async () => 'Cafe\nGrand Total INR 120',
    nvidiaRequest: async () => ({ merchant: 'Cafe', amount: 125, currency: 'INR' })
  });
  assert.equal(result.method, 'nvidia-vision');
  assert.match(result.warnings[0].message, /total differs/i);
});

test('assistant uses NVIDIA with retrieved records', async t => {
  const previous = process.env.ASSISTANT_LLM_ENABLED;
  process.env.ASSISTANT_LLM_ENABLED = 'true';
  t.after(() => { if (previous === undefined) delete process.env.ASSISTANT_LLM_ENABLED; else process.env.ASSISTANT_LLM_ENABLED = previous; });
  const data = { trip: { _id: 't1', name: 'Goa' }, itineraryBlocks: [{ _id: 'i1', title: 'Beach walk', date: '2026-07-20', category: 'ACTIVITY' }], participants: [] };
  const answer = await answerTripQuestion(data, 'When is the beach walk?', {
    nvidiaEnabled: true, ollamaEnabled: false, nvidia: async messages => {
      assert.match(messages[1].content, /Beach walk/);
      return 'The beach walk is on 2026-07-20.';
    }
  });
  assert.equal(answer.mode, 'nvidia');
  assert.ok(answer.sources.some(source => source.id === 'i1'));
});
