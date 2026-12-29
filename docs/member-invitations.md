# Member invitations

The owner opens People, selects Add Member, and enters an email and an optional cost multiplier. Existing NexusTrip accounts are added directly. For unregistered emails, the invitation remains pending until the recipient signs in with that email and accepts or declines.

An invitation expires after seven days. The server queues a reminder on day five while it remains pending. The owner can resend or cancel a pending invitation and invite again after a decline, expiry or cancellation.

Active members can be selected for new expenses. A late joiner can be included in selected previous expenses from the owner's invitation list. The owner previews and confirms the revised shares. Equal and multiplier splits are calculated automatically. Exact and percentage splits are entered manually. Recorded settlement payments are preserved.

The People page also supports leaving, removal and ownership transfer. A member must have a zero balance before leaving or being removed. Historical records remain in the trip.

## Email and notifications

The server uses the existing email transport and queues delivery attempts in the database. The invitation list displays the initial email delivery state. The server checks the queue and invitation deadlines every minute while running. Owner notifications appear in the app and are queued for email.

Without a configured sender, automatic emails remain queued. The owner can use Copy Link or Open Email App on a pending invitation to share it manually. The email app opens a draft for the owner to send.

Set `CLIENT_URL` to the deployed frontend's public address so email links open the correct site. The frontend host must serve the application for invitation routes.

Invitation and queued notification delivery prefers Brevo's transactional HTTPS API when both `BREVO_API_KEY` and `BREVO_SENDER_EMAIL` are set. The sender must be accepted by Brevo. Brevo may rewrite a free Gmail sender address. Set `CLIENT_URL` to the public frontend URL. Keep credentials on the backend.

Without Brevo configured, the app uses Gmail when `GMAIL_ACCESS_TOKEN` and `GMAIL_SENDER` are set. The sender must match the authorized Gmail account. This transport accepts an already authorized access token. Access tokens expire, and this implementation does not renew them. For continuous delivery, a token renewal mechanism is still required.

Without Brevo or Gmail configured, the app uses Resend's HTTPS API when both `RESEND_API_KEY` and `RESEND_FROM` are set. Use a sender on your verified domain, for example `NexusTrip <invites@yourdomain.com>`. The `onboarding@resend.dev` sender is limited to testing with the Resend account's own email address.

When no HTTPS provider is configured, the existing Nodemailer SMTP transport uses `EMAIL_USER` and `EMAIL_PASS`, with optional `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, and `SMTP_SECURE`. Render Free blocks outbound SMTP ports 465 and 587, so use an HTTPS integration on that plan. Welcome and login-alert emails still use SMTP.

The invitation page currently requires sign-in or account creation for both accepting and declining.

## Verification

Run the expense allocation tests from the backend with `node --test test/expenseShares.test.js`. For an end-to-end check, create a trip, invite a second account, open the delivered link, accept or decline, and verify the owner's notification and the People list. Check a late-join preview and confirm that recorded payments remain unchanged.
