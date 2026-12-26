# Member invitations

New trips use email invitations. The owner opens People, selects Add Member, and enters an email and an optional cost multiplier. The invitation remains pending until the recipient signs in with that email and accepts or declines.

An invitation expires after seven days. The server queues a reminder on day five while it remains pending. The owner can resend or cancel a pending invitation and invite again after a decline, expiry or cancellation.

Active members can be selected for new expenses. A late joiner can be included in selected previous expenses from the owner's invitation list. The owner previews and confirms the revised shares. Equal and multiplier splits are calculated automatically. Exact and percentage splits are entered manually. Recorded settlement payments are preserved.

The People page also supports leaving, removal and ownership transfer. A member must have a zero balance before leaving or being removed. Historical records remain in the trip.

## Email and notifications

The server uses the existing email transport and queues delivery attempts in the database. The invitation list displays the initial email delivery state. The server checks the queue and invitation deadlines every minute while running. Owner notifications appear in the app and are queued for email.

Without a configured sender, automatic emails remain queued. The owner can use Copy Link or Open Email App on a pending invitation to share it manually. The email app opens a draft for the owner to send.

Set the existing client URL setting to the deployed frontend's public address so email links open the correct site. The frontend host must serve the application for invitation routes. Email delivery requires a working configured mail transport. The Gmail API is not integrated by this change.

The invitation page currently requires sign-in or account creation for both accepting and declining.

## Verification

Run the expense allocation tests from the backend with `node --test test/expenseShares.test.js`. For an end-to-end check, create a trip, invite a second account, open the delivered link, accept or decline, and verify the owner's notification and the People list. Check a late-join preview and confirm that recorded payments remain unchanged.
