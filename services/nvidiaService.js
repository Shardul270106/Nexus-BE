const axios = require('axios');
const { StringDecoder } = require('node:string_decoder');

function isNvidiaEnabled() {
  return Boolean(process.env.NVIDIA_API_KEY?.trim());
}

async function readChatStream(stream) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let content = '';
  let finished = false;
  let truncated = false;
  function consume(line) {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (data === '[DONE]') { finished = true; return; }
    if (!data) return;
    const event = JSON.parse(data);
    if (event.error) throw new Error('NVIDIA stream returned an error.');
    const choice = event.choices?.[0];
    if (typeof choice?.delta?.content === 'string') content += choice.delta.content;
    if (choice?.finish_reason) {
      finished = true;
      if (choice.finish_reason === 'length') truncated = true;
    }
  }
  for await (const chunk of stream) {
    pending += decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const lines = pending.split(/\r?\n/);
    pending = lines.pop();
    for (const line of lines) consume(line);
  }
  pending += decoder.end();
  if (pending) consume(pending);
  return finished && !truncated ? content.trim() || null : null;
}

async function nvidiaChat(messages, { apiKey = process.env.NVIDIA_API_KEY,
  model = process.env.NVIDIA_MODEL?.trim() || 'qwen/qwen4-35b-a3b',
  timeoutMs = 60000, post = axios.post, throwOnError = false } = {}) {
  if (!apiKey?.trim()) return null;
  try {
    const response = await post('https://integrate.api.nvidia.com/v1/chat/completions', {
      model, messages, max_tokens: 4096, stream: true, temperature: 0.5, top_p: 1,
      chat_template_kwargs: { enable_thinking: false }
    }, {
      headers: { Authorization: `Bearer ${apiKey.trim()}`, Accept: 'text/event-stream' },
      responseType: 'stream', timeout: timeoutMs, signal: AbortSignal.timeout(timeoutMs)
    });
    return await readChatStream(response.data);
  } catch (error) {
    if (throwOnError) throw error;
    console.warn('[NVIDIA] Request failed.', { status: error.response?.status || 'unavailable' });
    return null;
  }
}

module.exports = { isNvidiaEnabled, nvidiaChat, readChatStream };
