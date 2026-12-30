require('dotenv').config();
const { isOllamaEnabled, ollamaChat } = require('../services/ollamaService');

async function main() {
  if (!isOllamaEnabled()) {
    console.error('Set OLLAMA_API_KEY in backend/.env or the backend environment.');
    process.exitCode = 1;
    return;
  }
  try {
    const reply = await ollamaChat([{ role: 'user', content: 'Reply with a short greeting.' }], {
      model: 'glm-5.3-flash', throwOnError: true
    });
    if (!reply) throw new Error('Ollama returned no reply.');
    console.log(reply);
  } catch (error) {
    const status = error.status_code || error.status;
    const messages = {
      401: 'Ollama rejected the API key.',
      402: 'Ollama requires paid usage or additional credits. Check billing and stop here.',
      404: 'Ollama could not find the model.',
      429: 'Ollama reported a usage or rate limit. Stop and check your usage.'
    };
    console.error(messages[status] || 'Could not connect to Ollama or receive a reply.');
    process.exitCode = 1;
  }
}

main();
