# Trip assistant foundation

The foundation provides draft persistence, an outbox, document metadata and a first itinerary draft action. The read-only trip assistant is available behind a feature flag.

## Collections

- `ActionDraft` stores a preview, creator, trip, expiry, optional target version and execution result.
- `OutboxEvent` stores retryable events with a unique key and a processing lease.
- `TripDocument` stores import metadata and processing state. File storage and upload processing remain to be connected.

Existing trip, expense and booking documents are unchanged. No data migration is run. MongoDB must support multi-document transactions for draft execution. Verify the deployment supports transactions before enabling it.

## Draft lifecycle

Create a validated preview with `createDraft`. A confirmation handler can call `executeDraft` with a transaction-aware domain function. The handler must use the supplied session for all database writes, reuse the existing business rules, and return a serializable result. Supply a target-version reader for drafts that modify an existing record.

Successful execution records an audit entry and an outbox event in the same transaction. An already executed draft returns its stored result. Pending drafts expire after 30 minutes and can be cancelled. External calls must happen outside the transaction.

## Outbox

`processNextEvent` claims one event, calls the supplied handler and records completion or a retry. Handlers must support repeated delivery. Failed events stop retrying after eight attempts. A scheduler and event handlers are still needed to run the queue.

## Feature settings

All flags default to off. The corresponding environment variables are listed below.

```text
FEATURE_TRIP_ASSISTANT=false
FEATURE_RAG_INDEXING=false
FEATURE_DOCUMENT_IMPORT=false
FEATURE_ITINERARY_VOTING=false
FEATURE_DAILY_WEATHER=false
FEATURE_BOOKING_REMINDERS=false
```

Set `FEATURE_TRIP_ASSISTANT=true` to show the private assistant tab. Set `FEATURE_RAG_INDEXING=true` to enable MongoDB index reconciliation. The other flags reserve settings for later phases.

## Action drafts

Create an itinerary preview with `POST /api/v1/trips/:tripId/action-drafts` using `type: "itinerary.add"` and a `payload` containing `title`, `date` and optional `location`, `category`, `startTime`, `endTime`, `estimatedCost` and `notes`.

Use `GET .../action-drafts/:id` to view the preview and `POST .../action-drafts/:id/confirm` or `/cancel` to resolve it. Other action types are reserved for later phases. Confirmation requires a MongoDB deployment supporting transactions.

## Read-only assistant

The chat uses `GET` and `POST /api/v1/trips/:tripId/assistant/messages`. Send a JSON object with a `message` string to ask a question. Conversations are stored per user and trip.

The initial retrieval implementation uses local hashed word vectors and cosine similarity. It provides lexical matching, with a 60-second reconciliation worker when indexing is enabled. It can answer balance questions directly from current participant values. Semantic embeddings and a hosted vector service remain future choices.

Set `ASSISTANT_LLM_ENABLED=true` to opt into the existing Groq integration. `ASSISTANT_LLM_MODEL` can override the default model. Without it, the assistant returns matching records. Enabling the model sends the question and selected record text to Groq.

The current indexing worker handles assistant action events and periodically reconciles trip records. Group chat and n8n connectivity remain unconnected.

## Receipt and itinerary imports

Enable `FEATURE_TRIP_ASSISTANT=true` and `FEATURE_DOCUMENT_IMPORT=true` to show attachment controls in the assistant. Selecting a bill runs OCR. Selecting an itinerary PDF extracts its entries. Both flows show editable fields and a final draft before saving.

Receipt totals, dates and currencies that cannot be identified are left for the user to enter. Expense splits use the existing calculation service. Itinerary imports create itinerary blocks and, for entries marked as bookings, booking records. The host selects booking participants, status and any payer. A repeated file hash is rejected after import. Existing entries and overlapping start times produce warnings.

PDF extraction requires Poppler's `pdfinfo` and `pdftoppm` on the server. Set `POPPLER_BIN_DIR` if they are outside the executable search path. If `pdftotext` is available, text extraction is attempted first. Otherwise pages are rendered and read by Tesseract. Files are limited to 10 MB and PDFs to 30 pages.

The default itinerary parser recognizes lines with explicit dates. Enabling `ASSISTANT_LLM_ENABLED=true` uses the existing Groq integration for richer extraction and sends extracted PDF text to Groq. Unknown fields still require review.

Only document metadata and extracted fields are retained in MongoDB. Original file bytes are not retained. Booking and itinerary times use the existing app's date and time fields, which do not yet store IANA time zones.

Run the optional generated-PDF integration test with `NEXUSTRIP_PDF_INTEGRATION=true` and `node --test test/pdfExtraction.integration.test.js`. Confirmed writes require a MongoDB deployment supporting transactions.

## Group planning

Set `FEATURE_ITINERARY_VOTING=true` to show Group Planning. Participants can chat, publish place suggestions or create polls. The eligible voter list is captured when a poll opens. Each eligible person can change one vote until the 48-hour deadline.

Place approval can use majority, organizer or both. Majority requires more than half of eligible voters. At closing, the worker adds approved places to the itinerary, or marks a conflict for organizer review. General polls use the most votes, with no winner on a tie. Notifications are in-app only.

The worker runs every minute while the backend is running. MongoDB transactions are required. The assistant also offers a local packing checklist based on itinerary categories and activities.
