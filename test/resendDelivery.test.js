const test = require('node:test');
const assert = require('node:assert/strict');
const { sendViaResend } = require('../services/resendDelivery');

test('sends the invitation through Resend', async () => {
  await sendViaResend({ from: 'NexusTrip <invites@example.com>', to: 'member@example.com',
    subject: 'Invitation', text: 'Open the invitation.' }, 'test-key', async (url, options) => {
    assert.equal(url, 'https://api.resend.com/emails');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    assert.deepEqual(JSON.parse(options.body), { from: 'NexusTrip <invites@example.com>',
      to: ['member@example.com'], subject: 'Invitation', text: 'Open the invitation.' });
    return { ok: true };
  });
});

test('reports rejected delivery to the queue', async () => {
  await assert.rejects(sendViaResend({}, 'test-key', async () => ({ ok: false, status: 403 })), /HTTP 403/);
});
