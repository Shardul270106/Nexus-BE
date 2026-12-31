const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { nvidiaChat, readChatStream } = require('../services/nvidiaService');
const { requestNvidiaDocument } = require('../services/nvidiaDocumentService');
const { extractReceipt } = require('../services/documentExtractionService');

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

test('NVIDIA extracts itinerary entries from PDF text', async () => {
  const result = await requestNvidiaDocument('itinerary', { text: 'Beach walk 2026-07-20' }, {
    chat: async messages => {
      assert.match(messages[0].content, /Beach walk 2026-07-20/);
      return '{"items":[{"kind":"itinerary","title":"Beach walk","date":"2026-07-20"}]}';
    }
  });
  assert.equal(result.items[0].title, 'Beach walk');
  assert.equal(result.items[0].date, '2026-07-20');
});
