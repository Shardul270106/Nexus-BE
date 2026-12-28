const nodemailer = require('nodemailer');

async function sendViaGmail({ from, to, subject, text }, accessToken, request = fetch) {
  const mailer = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
  const { message } = await mailer.sendMail({ from, to, subject, text });
  const response = await request('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: message.toString('base64url') }),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`Gmail delivery failed (HTTP ${response.status}).`);
}

module.exports = { sendViaGmail };
