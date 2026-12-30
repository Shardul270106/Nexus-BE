require('dotenv').config();
const { isOllamaEnabled } = require('../services/ollamaService');
const { requestOllamaDocument } = require('../services/ollamaDocumentService');
const { normalizeReceipt } = require('../services/groqDocumentService');

async function main() {
  if (!isOllamaEnabled()) {
    console.error('Set OLLAMA_API_KEY on the backend first.');
    process.exitCode = 1;
    return;
  }
  const result = normalizeReceipt(await requestOllamaDocument('receipt', {
    text: 'Test Cafe\nDate: 2026-07-21\nGrand Total INR 120.00'
  }));
  if (!result || result.amount !== 120 || result.currency !== 'INR') {
    console.error('Ollama text extraction did not return the expected fields. Check backend logs and the cloud model.');
    process.exitCode = 1;
    return;
  }
  console.log('Ollama text extraction passed using a synthetic bill. Test an image in shared chat to verify vision.');
}

main().catch(() => {
  console.error('Ollama check failed.');
  process.exitCode = 1;
});
