const { Ollama } = require('ollama');

function isOllamaEnabled() {
  return Boolean(process.env.OLLAMA_API_KEY?.trim());
}

async function ollamaChat(messages, { client, timeoutMs = 60000, apiKey = process.env.OLLAMA_API_KEY,
  model = process.env.OLLAMA_MODEL?.trim() || 'glm-5.3-flash', fetchRequest = globalThis.fetch, throwOnError = false } = {}) {
  if (!client && !apiKey?.trim()) return null;
  try {
    const ollama = client || new Ollama({
      host: 'https://ollama.com',
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
      fetch: (url, options) => fetchRequest(url, { ...options, signal: AbortSignal.timeout(timeoutMs) })
    });
    const response = await ollama.chat({ model, messages, stream: false, options: { temperature: 0 } });
    return response.message?.content?.trim() || null;
  } catch (error) {
    if (throwOnError) throw error;
    console.warn('[Ollama] Cloud request failed.', { status: error.status_code || error.status || 'unavailable' });
    return null;
  }
}

module.exports = { isOllamaEnabled, ollamaChat };
