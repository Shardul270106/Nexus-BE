# NexusTrip n8n integration

The first workflow creates an in-app notification for the trip organizer after a confirmed assistant action. It covers expense creation, itinerary additions and itinerary document imports. It does not send email or push notifications, monitor transport services, or schedule daily weather and booking reminders.

## Set up

1. In n8n, import `n8n/confirmed-actions.json` from the backend repository.
2. Publish the workflow and copy the **Production URL** from its NexusTrip Webhook node.
3. Set `N8N_WEBHOOK_URL` to that URL in the Render backend service's Environment settings, then deploy the latest backend.
4. With the assistant enabled, confirm a new expense or itinerary action in a test trip. Check the n8n execution and the organizer's in-app notifications.

The production webhook must return the response produced by the workflow's **Return notification** node. The workflow routes actions by `actionType` and returns an `accepted` flag, title and message. The backend writes the notification to the current organizer's in-app inbox.

## Delivery behavior

When the URL is configured, new supported confirmed actions receive an independent `n8nDelivery` state on their outbox event. RAG indexing still uses the original outbox state. The worker checks the queue every minute, retries with increasing delays, and marks delivery failed after eight attempts. Notification writes use a stable key to avoid duplicate inbox entries when an event is retried.

Events created before configuration are not sent automatically. To inspect a test, look at the event's `n8nDelivery.status`, `attempts` and `nextAttemptAt` in MongoDB and the corresponding n8n execution. Failed deliveries require investigation and deliberate requeueing. Without the URL, the worker stays off.

## Workflow contract

The webhook receives event and trip identifiers, the action type and timestamp. It returns JSON with `accepted: true`, `title` and `message`. The workflow can be edited in n8n while retaining this response contract. The backend does not send bill contents or expense amounts in the event.

The initial integration is covered by local contract tests. Import and execution in a live n8n instance and a deployed MongoDB environment still need verification.
