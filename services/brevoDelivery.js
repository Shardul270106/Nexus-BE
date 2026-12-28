async function sendViaBrevo({ sender, to, subject, text }, apiKey, request = fetch) {
  const response = await request('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ sender, to: [{ email: to }], subject, textContent: text }),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`Brevo delivery failed (HTTP ${response.status}).`);
}

module.exports = { sendViaBrevo };
