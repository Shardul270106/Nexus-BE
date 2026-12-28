async function sendViaResend({ from, to, subject, text }, apiKey, request = fetch) {
  const response = await request('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject, text }),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`Resend delivery failed (HTTP ${response.status}).`);
}

module.exports = { sendViaResend };
