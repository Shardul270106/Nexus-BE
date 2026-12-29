const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { requestDocumentJson, normalizeReceipt, normalizeItems, parseObject } = require('../services/apinexDocumentService');
const { extractReceipt, extractPdfText, splitDocumentText, receiptReviewWarnings } = require('../services/documentExtractionService');

function withApiKey(t) {
  const previous = process.env.APINEX_API_KEY;
  process.env.APINEX_API_KEY = 'test-key';
  t.after(() => {
    if (previous === undefined) delete process.env.APINEX_API_KEY;
    else process.env.APINEX_API_KEY = previous;
  });
}

test('sends the configured model and image content to APInex', async () => {
  let sent;
  const result = await requestDocumentJson('receipt', { image: Buffer.from('image'), mediaType: 'image/png' }, {
    apiKey: 'test-key', model: 'free/qwen4-35B-A3B', fetch: async (url, options) => {
      assert.equal(url, 'https://api.apinex.bond/v1/chat/completions');
      sent = JSON.parse(options.body);
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{"merchant":"Cafe"}' } }] }) };
    }
  });
  assert.equal(sent.model, 'free/qwen4-35B-A3B');
  assert.equal(sent.messages[1].content[1].image_url.url, 'data:image/png;base64,aW1hZ2U=');
  assert.equal(result.merchant, 'Cafe');
});

test('provider failures and malformed responses return a fallback signal', async () => {
  assert.equal(await requestDocumentJson('receipt', { text: 'bill' }, { apiKey: '', fetch: () => { throw Error(); } }), null);
  assert.equal(await requestDocumentJson('receipt', { text: 'bill' }, { apiKey: 'test', fetch: async () => ({ ok: false }) }), null);
  assert.equal(await requestDocumentJson('receipt', { text: 'bill' }, { apiKey: 'test', fetch: async () => { throw Error(); } }), null);
  assert.equal(parseObject('not JSON'), null);
  assert.deepEqual(parseObject('```json\n{"items":[]}\n```'), { items: [] });
});

test('normalizes fields without inventing missing dates, amounts or categories', () => {
  assert.equal(normalizeReceipt({ amount: null }), null);
  assert.deepEqual(normalizeReceipt({ merchant: ' Cafe ', amount: 42, currency: 'inr', date: '2026-02-30', category: 'bogus' }),
    { merchant: 'Cafe', amount: 42, currency: 'INR', date: '', category: 'OTHER' });
  const items = normalizeItems({ items: [{ title: 'Train', kind: 'booking', date: '2026-07-21', startTime: '25:00', cost: -1 }, { title: '' }] });
  assert.equal(items.length, 1);
  assert.equal(items[0].date, '2026-07-21');
  assert.equal(items[0].startTime, '');
  assert.equal(items[0].cost, null);
  assert.equal(items[0].bookingType, 'other');
});

test('bill vision is checked against OCR and falls back to text when unavailable', async t => {
  withApiKey(t);
  const result = await extractReceipt(Buffer.from('image'), 'bill.png', 'image/png', {
    recognize: async () => 'Cafe\nGrand Total INR 120.00',
    request: async () => ({ merchant: 'Cafe', amount: 125, currency: 'INR', category: 'FOOD' })
  });
  assert.equal(result.method, 'apinex-vision');
  assert.match(result.warnings[0].message, /total differs/i);
  const calls = [];
  const fallback = await extractReceipt(Buffer.from('image'), 'bill.png', 'image/png', {
    recognize: async () => 'Cafe\nGrand Total INR 120.00',
    request: async (kind, input) => { calls.push(input); return input.image ? null : { merchant: 'Cafe', amount: 120, currency: 'INR' }; }
  });
  assert.equal(calls.length, 2);
  assert.equal(fallback.method, 'apinex-text');
  assert.equal(fallback.amount, 120);
  assert.deepEqual(receiptReviewWarnings({ amount: 120, currency: 'USD' }, 'Grand Total INR 120.00').map(w => w.message.includes('currency')), [true]);
});

test('mixed PDFs retain native text and use vision or OCR for individual scanned pages', async () => {
  const rendered = [];
  const result = await extractPdfText(Buffer.from('pdf'), {
    runCommand: async (command, args) => {
      if (command.endsWith('pdfinfo')) return { stdout: 'Pages: 3\n' };
      if (command.endsWith('pdftotext')) return { stdout: 'First page has enough native text for extraction.\f\f\f' };
      const page = Number(args[1]);
      rendered.push(page);
      await fs.writeFile(args.at(-1) + '.png', String(page));
      return { stdout: '' };
    },
    transcribePage: async image => image.toString() === '2' ? 'Second page from vision' : null,
    recognizePage: async () => 'Third page from OCR'
  });
  assert.deepEqual(rendered, [2, 3]);
  assert.equal(result.method, 'pdf-mixed');
  assert.match(result.text, /First page[\s\S]*Second page[\s\S]*Third page/);
});

test('splits long documents without dropping content', () => {
  const text = 'line one\nline two\nline three\nline four';
  const chunks = splitDocumentText(text, 15);
  assert.equal(chunks.join(''), text);
  assert.ok(chunks.every(chunk => chunk.length <= 15));
});
