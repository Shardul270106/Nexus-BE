const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { requestDocumentJson, normalizeReceipt, normalizeItems, parseObject } = require('../services/groqDocumentService');
const { extractReceipt, extractPdfText, splitDocumentText, receiptReviewWarnings } = require('../services/documentExtractionService');

function withApiKey(t) {
  const previous = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = 'test-key';
  t.after(() => {
    if (previous === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previous;
  });
}

test('streams OCR text to GPT-OSS and collects only the final content', async () => {
  let sent;
  const result = await requestDocumentJson('receipt', { text: 'Cafe Total INR 120' }, {
    apiKey: 'test-key', client: { chat: { completions: { create: async (body, options) => {
      sent = body;
      assert.equal(options.maxRetries, 0);
      return (async function* () {
        yield { choices: [{ delta: { reasoning: 'ignored' } }] };
        yield { choices: [{ delta: { content: '{"merchant":' } }] };
        yield { choices: [{ delta: { content: '"Cafe"}' }, finish_reason: 'stop' }] };
      })();
    } } } }
  });
  assert.equal(sent.model, 'openai/gpt-oss-120b');
  assert.equal(sent.stream, true);
  assert.equal(sent.max_completion_tokens, 2048);
  assert.equal(sent.reasoning_effort, 'medium');
  assert.match(sent.messages[0].content, /Cafe Total INR 120/);
  assert.equal(result.merchant, 'Cafe');
});

test('provider failures and malformed responses return a fallback signal', async () => {
  assert.equal(await requestDocumentJson('receipt', { text: 'bill' }, { apiKey: '' }), null);
  const client = { chat: { completions: { create: async () => { throw Error(); } } } };
  assert.equal(await requestDocumentJson('receipt', { text: 'bill' }, { apiKey: 'test', client }), null);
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

test('bill OCR is passed to Groq and checked against printed totals', async t => {
  withApiKey(t);
  const result = await extractReceipt(Buffer.from('image'), 'bill.png', 'image/png', {
    ollamaEnabled: false,
    recognize: async () => 'Cafe\nGrand Total INR 120.00',
    request: async (kind, input) => {
      assert.equal(input.text, 'Cafe\nGrand Total INR 120.00');
      assert.equal(input.image, undefined);
      return { merchant: 'Cafe', amount: 125, currency: 'INR', category: 'FOOD' };
    }
  });
  assert.equal(result.method, 'groq-text');
  assert.match(result.warnings[0].message, /total differs/i);
  const calls = [];
  const fallback = await extractReceipt(Buffer.from('image'), 'bill.png', 'image/png', {
    ollamaEnabled: false,
    recognize: async () => 'Cafe\nGrand Total INR 120.00',
    request: async (kind, input) => { calls.push(input); return null; }
  });
  assert.equal(calls.length, 1);
  assert.equal(fallback.method, 'image-ocr');
  assert.equal(fallback.amount, 120);
  assert.match(fallback.warnings[0].message, /AI extraction was unavailable/);
  assert.deepEqual(receiptReviewWarnings({ amount: 120, currency: 'USD' }, 'Grand Total INR 120.00').map(w => w.message.includes('currency')), [true]);
});

test('mixed PDFs retain native text and OCR individual scanned pages', async () => {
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
    recognizePage: async imagePath => imagePath.includes('render-2') ? 'Second page from OCR' : 'Third page from OCR'
  });
  assert.deepEqual(rendered, [2, 3]);
  assert.equal(result.method, 'pdf-mixed');
  assert.match(result.text, /First page[\s\S]*Second page[\s\S]*Third page/);
});

test('rejects truncated streamed responses', async () => {
  const { completeGroqText } = await import('../services/groqTextCompletion.mjs');
  const client = { chat: { completions: { create: async () => (async function* () {
    yield { choices: [{ delta: { content: '{' }, finish_reason: 'length' }] };
  })() } } };
  await assert.rejects(completeGroqText([], { client }), /did not finish/);
});

test('splits long documents without dropping content', () => {
  const text = 'line one\nline two\nline three\nline four';
  const chunks = splitDocumentText(text, 15);
  assert.equal(chunks.join(''), text);
  assert.ok(chunks.every(chunk => chunk.length <= 15));
});
