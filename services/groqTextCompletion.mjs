import { Groq } from 'groq-sdk';

export async function completeGroqText(messages, { client, timeoutMs = 45000 } = {}) {
  const groq = client || new Groq();
  const completion = await groq.chat.completions.create({
    messages,
    model: 'openai/gpt-oss-120b',
    temperature: 1,
    max_completion_tokens: 2048,
    top_p: 1,
    stream: true,
    reasoning_effort: 'medium',
    stop: null
  }, { timeout: timeoutMs, maxRetries: 0 });

  let content = '';
  for await (const chunk of completion) {
    const choice = chunk.choices?.[0];
    content += choice?.delta?.content || '';
    if (choice?.finish_reason && choice.finish_reason !== 'stop') {
      throw new Error('Groq did not finish the document response.');
    }
  }
  return content.trim();
}
