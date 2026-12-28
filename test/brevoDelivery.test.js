const test = require('node:test');
const assert = require('node:assert/strict');
const { sendViaBrevo } = require('../services/brevoDelivery');

test('sends a transactional invitation to one recipient', async () => {
  await sendViaBrevo({ sender: { name: 'NexusTrip', email: 'sender@example.com' },
    to: 'member@example.com', subject: 'Invitation', text: 'Open the invitation.' }, 'test-key', async (url, options) => {
    assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['api-key'], 'test-key');
    const body = JSON.parse(options.body);
    assert.deepEqual(body.to, [{ email: 'member@example.com' }]);
    assert.equal(body.textContent, 'Open the invitation.');
    return { ok: true };
  });
});

test('reports delivery errors to the queue', async () => {
  await assert.rejects(sendViaBrevo({}, 'test-key', async () => ({ ok: false, status: 429 })), /HTTP 429/);
});

test('prefers Brevo for queued invitations when other providers are configured', async () => {
  const previousEnv = { ...process.env };
  const previousFetch = global.fetch;
  try {
    Object.assign(process.env, {
      BREVO_API_KEY: 'test-brevo', BREVO_SENDER_EMAIL: 'sender@example.com',
      GMAIL_ACCESS_TOKEN: 'test-gmail', GMAIL_SENDER: 'sender@example.com',
      RESEND_API_KEY: 'test-resend', RESEND_FROM: 'sender@example.com',
      CLIENT_URL: 'https://nexustrip.vercel.app'
    });
    global.fetch = async (url, options) => {
      assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
      assert.equal(JSON.parse(options.body).textContent, 'Join the trip.\n\nhttps://nexustrip.vercel.app/invitations/123');
      return { ok: true };
    };
    const { sendNotificationEmail } = require('../services/emailService');
    await sendNotificationEmail({ email: 'member@example.com', title: 'Invitation',
      message: 'Join the trip.', path: '/invitations/123' });
  } finally {
    process.env = previousEnv;
    global.fetch = previousFetch;
  }
});
