const test = require('node:test');
const assert = require('node:assert/strict');
const { sendViaGmail } = require('../services/gmailDelivery');

test('sends a MIME invitation through Gmail', async () => {
  await sendViaGmail({ from: 'sender@example.com', to: 'member@example.com',
    subject: 'Invitation', text: 'Open the invitation.' }, 'test-token', async (url, options) => {
    assert.equal(url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    const mime = Buffer.from(JSON.parse(options.body).raw, 'base64url').toString();
    assert.match(mime, /To: member@example.com/i);
    assert.match(mime, /Subject: Invitation/i);
    assert.match(mime, /Open the invitation\./);
    return { ok: true };
  });
});

test('reports Gmail rejection to the queue', async () => {
  await assert.rejects(sendViaGmail({ from: 'sender@example.com', to: 'member@example.com',
    subject: 'Invitation', text: 'Join' }, 'test-token', async () => ({ ok: false, status: 401 })), /HTTP 401/);
});
