const test = require('node:test');
const assert = require('node:assert/strict');
const PDFDocument = require('pdfkit');
const { extractPdfText } = require('../services/documentExtractionService');

test('extracts a generated itinerary PDF', { skip: process.env.NEXUSTRIP_PDF_INTEGRATION !== 'true', timeout: 120000 }, async () => {
  const pdf = new PDFDocument();
  const chunks = [];
  pdf.on('data', chunk => chunks.push(chunk));
  const finished = new Promise(resolve => pdf.on('end', resolve));
  pdf.fontSize(20).text('Goa itinerary');
  pdf.text('Museum visit 2026-07-21');
  pdf.end();
  await finished;
  const result = await extractPdfText(Buffer.concat(chunks));
  assert.equal(result.pages, 1);
  assert.match(result.text, /Museum/i);
});
