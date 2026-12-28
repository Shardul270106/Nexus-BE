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
