const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const Tesseract = require('tesseract.js');
const { localRegexParser, extractFinancialAmountsFromText } = require('./receiptService');
const { requestDocumentJson, normalizeReceipt, normalizeItems } = require('./groqDocumentService');
const { isOllamaEnabled } = require('./ollamaService');
const { requestOllamaDocument } = require('./ollamaDocumentService');
const { isNvidiaEnabled } = require('./nvidiaService');
const { requestNvidiaDocument } = require('./nvidiaDocumentService');

const runFile = promisify(execFile);
const MAX_PAGES = 30;

function documentHash(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function recognizeImage(image) {
  const result = await Tesseract.recognize(image, 'eng', { logger: () => {} });
  return result.data.text.trim();
}

async function extractPdfWithVision(buffer) {
  if (!isNvidiaEnabled() && !isOllamaEnabled()) return extractPdfText(buffer);
  let nvidiaAvailable = isNvidiaEnabled();
  let ollamaAvailable = !nvidiaAvailable && isOllamaEnabled();
  let available = true;
  const deadline = Date.now() + 45000;
  return extractPdfText(buffer, { recognizePage: async imagePath => {
    const remaining = deadline - Date.now();
    if (available && remaining > 0) {
      const input = { image: await fs.readFile(imagePath) };
      const options = { timeoutMs: Math.min(20000, remaining) };
      if (nvidiaAvailable) {
        const text = await requestNvidiaDocument('transcription', input, options);
        if (text?.trim()) return text;
        nvidiaAvailable = false;
      }
      if (ollamaAvailable && Date.now() < deadline) {
        const text = await requestOllamaDocument('transcription', input, { timeoutMs: Math.min(20000, deadline - Date.now()) });
        if (text?.trim()) return text;
        ollamaAvailable = false;
      }
      available = false;
    }
    return recognizeImage(imagePath);
  } });
}

async function requestPreferredDocument(kind, input, { nvidiaRequest = requestNvidiaDocument, nvidiaEnabled = isNvidiaEnabled(), ollamaRequest = requestOllamaDocument, groqRequest = requestDocumentJson, ollamaEnabled = isOllamaEnabled() && !isNvidiaEnabled(), timeoutMs = 60000 } = {}) {
  const normalize = kind === 'receipt' ? normalizeReceipt : normalizeItems;
  if (nvidiaEnabled) {
    const data = normalize(await nvidiaRequest(kind, input, { timeoutMs }));
    if (data && (kind !== 'itinerary' || data.length)) return { data, method: input.image ? 'nvidia-vision' : 'nvidia-text' };
  }
  if (ollamaEnabled) {
    const data = normalize(await ollamaRequest(kind, input, { timeoutMs }));
    if (data && (kind !== 'itinerary' || data.length)) return { data, method: input.image ? 'ollama-vision' : 'ollama-text' };
  }
  if (input.text && process.env.GROQ_API_KEY) {
    const data = normalize(await groqRequest(kind, input, { timeoutMs: Math.min(45000, timeoutMs) }));
    if (data && (kind !== 'itinerary' || data.length)) return { data, method: 'groq-text' };
  }
  return null;
}

// Poppler is used when available. Scanned pages and installations without
// pdftotext fall back to the existing Tesseract integration.
async function extractPdfText(buffer, { runCommand = runFile, recognizePage = recognizeImage } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nexustrip-pdf-'));
  const input = path.join(directory, 'document.pdf');
  const bin = name => process.env.POPPLER_BIN_DIR ? path.join(process.env.POPPLER_BIN_DIR, name) : name;
  try {
    await fs.writeFile(input, buffer);
    let info;
    try {
      info = await runCommand(bin('pdfinfo'), [input], { timeout: 30000, maxBuffer: 1024 * 1024 });
    } catch {
      throw new Error('PDF extraction requires Poppler (pdfinfo and pdftoppm) on the server.');
    }
    const pages = Number(info.stdout.match(/Pages:\s*(\d+)/)?.[1]);
    if (!pages || pages > MAX_PAGES) throw new Error('PDFs must contain between 1 and 30 pages.');
    let pageTexts = [];
    try {
      const { stdout } = await runCommand(bin('pdftotext'), ['-layout', input, '-'], { timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
      pageTexts = stdout.split('\f');
    } catch {
      // Some Poppler installations provide only rendering tools.
    }
    const texts = [];
    let ocrPages = 0;
    for (let page = 1; page <= pages; page++) {
      const nativeText = (pageTexts[page - 1] || '').trim();
      if (nativeText.length >= 30) { texts.push(nativeText); continue; }
      const prefix = path.join(directory, `render-${page}`);
      await runCommand(bin('pdftoppm'), ['-f', String(page), '-l', String(page), '-singlefile', '-scale-to', '1800', '-png', input, prefix], {
        timeout: 120000, maxBuffer: 1024 * 1024
      });
      const imagePath = prefix + '.png';
      texts.push(await recognizePage(imagePath)); ocrPages++;
    }
    const method = ocrPages ? (ocrPages === pages ? 'pdf-ocr' : 'pdf-mixed') : 'pdf-text';
    return { text: texts.join('\n\n').trim(), pages, method };
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

function printedDate(text) {
  const iso = String(text).match(/\b(20[0-9]{2})-([01][0-9])-([0-3][0-9])\b/);
  const numeric = String(text).match(/\b([0-3]?[0-9])[/-]([01]?[0-9])[/-](20[0-9]{2})\b/);
  const named = String(text).match(/\b([0-3]?[0-9])\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20[0-9]{2})\b/i);
  const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const value = iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : named
    ? `${named[3]}-${String(months.indexOf(named[2].toLowerCase()) + 1).padStart(2, '0')}-${named[1].padStart(2, '0')}`
    : numeric && Number(numeric[1]) > 12 ? `${numeric[3]}-${numeric[2].padStart(2, '0')}-${numeric[1].padStart(2, '0')}` : '';
  const parsed = new Date(value);
  return value && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : '';
}

function printedCurrency(text) {
  const code = String(text).match(/\b(INR|USD|EUR|GBP|CAD|AUD|JPY)\b/i);
  if (code) return code[1].toUpperCase();
  if (/₹|\bRs\.?\s*[0-9]|\bCGST\b|\bSGST\b|\bGSTIN\b/i.test(text)) return 'INR';
  if (String(text).includes('€')) return 'EUR';
  if (String(text).includes('£')) return 'GBP';
  return '';
}

function receiptReviewWarnings(receipt, text) {
  if (!text) return [];
  const amounts = extractFinancialAmountsFromText(text);
  const printedTotal = amounts.explicitGrandTotal || amounts.standaloneTotal;
  const currency = printedCurrency(text);
  const warnings = [];
  if (printedTotal > 0 && receipt.amount > 0 && Math.abs(printedTotal - receipt.amount) >= 0.01) {
    warnings.push({ message: 'The extracted total differs from the printed total detected by OCR. Check the amount.' });
  }
  if (currency && receipt.currency && currency !== receipt.currency) {
    warnings.push({ message: 'The extracted currency differs from the currency detected in the bill. Check the currency.' });
  }
  return warnings;
}

function enrichReceiptFromText(receipt, text) {
  if (!text) return receipt;
  const total = extractFinancialAmountsFromText(text).explicitGrandTotal;
  return { ...receipt, amount: receipt.amount || (total > 0 ? total : null), currency: receipt.currency || printedCurrency(text) };
}

async function extractReceipt(buffer, filename, mediaType, { recognize = recognizeImage, request = requestDocumentJson,
  nvidiaRequest = requestNvidiaDocument, nvidiaEnabled = isNvidiaEnabled(), ollamaRequest = requestOllamaDocument, ollamaEnabled = isOllamaEnabled() && !isNvidiaEnabled(), pdfExtract = extractPdfWithVision } = {}) {
  if (mediaType !== 'application/pdf' && (nvidiaEnabled || ollamaEnabled)) {
    const ocr = recognize(buffer).catch(() => '');
    const vision = await requestPreferredDocument('receipt', { image: buffer }, { nvidiaRequest, nvidiaEnabled, ollamaRequest, ollamaEnabled, timeoutMs: 30000 });
    const text = await ocr;
    if (vision) {
      const result = enrichReceiptFromText(vision.data, text);
      return { ...result, method: vision.method, warnings: receiptReviewWarnings(result, text) };
    }
    return finishReceiptFromText(text, 'image-ocr', filename, { request, nvidiaRequest, nvidiaEnabled, ollamaRequest, ollamaEnabled });
  }
  const extracted = mediaType === 'application/pdf'
    ? await pdfExtract(buffer)
    : { text: await recognize(buffer).catch(() => ''), method: 'image-ocr' };
  return finishReceiptFromText(extracted.text, extracted.method, filename, { request, nvidiaRequest, nvidiaEnabled, ollamaRequest, ollamaEnabled });
}

async function finishReceiptFromText(text, method, filename, { request, nvidiaRequest, nvidiaEnabled, ollamaRequest, ollamaEnabled }) {
  if (!text?.trim()) throw new Error('No readable text was found on the bill.');
  const ai = await requestPreferredDocument('receipt', { text: text.slice(0, 60000) }, { groqRequest: request, nvidiaRequest, nvidiaEnabled, ollamaRequest, ollamaEnabled });
  if (ai) {
    const result = enrichReceiptFromText(ai.data, text);
    return { ...result, method: ai.method, sourceMethod: method, warnings: receiptReviewWarnings(result, text) };
  }
  const parsed = localRegexParser(text, filename);
  const amounts = extractFinancialAmountsFromText(text);
  const explicitTotal = amounts.explicitGrandTotal || amounts.standaloneTotal || null;
  return {
    merchant: parsed.merchant || '', category: parsed.category || 'OTHER',
    date: printedDate(text), currency: printedCurrency(text),
    amount: explicitTotal > 0 ? explicitTotal : null,
    confidence: Number(parsed.confidence || 0), method,
    warnings: [{ message: 'AI extraction was unavailable. Review the locally extracted bill details.' }]
  };
}

function fallbackItinerary(text) {
  const lines = String(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const items = [];
  for (const line of lines) {
    const date = printedDate(line);
    if (!date) continue;
    const kind = /flight|airline|train|bus|hotel|resort|stay/i.test(line) ? 'booking' : 'itinerary';
    const bookingType = /hotel|resort|stay/i.test(line) ? 'accommodation' : 'transportation';
    items.push({
      kind, title: line.slice(0, 160), date, endDate: '', startTime: '', endTime: '',
      location: '', category: kind === 'booking' ? (bookingType === 'accommodation' ? 'ACCOMMODATION' : 'TRANSPORT') : 'ACTIVITY',
      bookingType, provider: '', reference: '', cost: null, notes: ''
    });
  }
  return items.slice(0, 100);
}

async function extractItinerary(buffer, { currency = '', pdfExtract = extractPdfWithVision,
  requestPreferred = requestPreferredDocument, aiEnabled = isNvidiaEnabled() || isOllamaEnabled() || Boolean(process.env.GROQ_API_KEY) } = {}) {
  const extracted = await pdfExtract(buffer);
  if (!extracted.text.trim()) throw new Error('No readable text was found in the PDF.');
  if (aiEnabled) {
    const chunks = splitDocumentText(extracted.text);
    const deadline = Date.now() + 90000;
    const items = [];
    let successful = 0;
    let incomplete = false;
    let available = true;
    let method = '';
    for (const chunk of chunks) {
      const remaining = deadline - Date.now();
      const result = available && remaining > 0
        ? await requestPreferred('itinerary', { text: chunk }, { timeoutMs: Math.min(45000, remaining) }) : null;
      if (result) { items.push(...result.data); successful++; method = method && method !== result.method ? 'mixed-ai' : result.method; }
      else { items.push(...fallbackItinerary(chunk)); incomplete = true; available = false; }
    }
    if (successful) {
      const unique = [...new Map(items.map(item => [JSON.stringify(item), item])).values()];
      const warnings = incomplete || unique.length > 100 ? [{ message: 'Some entries may need manual review or addition.' }] : [];
      for (const item of unique) {
        if (item.kind === 'booking' && item.cost > 0 && currency && item.currency !== currency.toUpperCase()) {
          warnings.push({ message: `${item.title}: the document shows ${item.currency || 'an unknown currency'} ${item.cost}. Enter the cost in ${currency} after checking it.` });
          item.cost = null;
        }
      }
      return { items: unique.slice(0, 100), method, sourceMethod: extracted.method, pages: extracted.pages,
        warnings };
    }
  }
  return { items: fallbackItinerary(extracted.text), method: extracted.method, pages: extracted.pages,
    warnings: [{ message: 'AI extraction was unavailable or returned no entries. Review and add entries manually.' }] };
}

function splitDocumentText(text, maxLength = 45000) {
  const chunks = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + maxLength, text.length);
    if (end < text.length) {
      const boundary = text.lastIndexOf('\n', end);
      if (boundary > start + maxLength / 2) end = boundary + 1;
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

module.exports = { documentHash, extractPdfText, extractReceipt, extractItinerary, printedDate, printedCurrency, fallbackItinerary, splitDocumentText, receiptReviewWarnings };
