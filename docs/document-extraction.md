# Shared-chat document extraction

The chat attachment menu accepts bill images and PDFs, and itinerary PDFs. The import preview remains editable. Confirming saves the expense or itinerary and shares the original file and summary with the trip group when uploaded in shared chat.

## Render settings

Set these on the backend service and redeploy.

```dotenv
APINEX_API_KEY=your_apinex_key
APINEX_MODEL=free/qwen4-35B-A3B
FEATURE_TRIP_ASSISTANT=true
FEATURE_DOCUMENT_IMPORT=true
```

The APInex key enables AI extraction. The model setting is optional and defaults to the Qwen ID above for this import flow. Keep the key on the backend. Existing Poppler tools (`pdfinfo`, `pdftotext`, `pdftoppm`) and Tesseract English data are still needed for local PDF and OCR fallback. `POPPLER_BIN_DIR` can point to the directory containing Poppler when it is outside the system PATH.

## Processing

- Bill images go to the configured vision model. Local OCR also checks printed totals and currency for disagreements.
- PDFs use their embedded text where available. Pages with little text are rendered and sent to the vision model for transcription, with Tesseract as a fallback.
- APInex extracts structured bill fields or itinerary and booking entries. Invalid or unavailable responses fall back to local extraction or the existing optional Groq itinerary path.
- The preview shows APInex when it supplied the fields. Warnings identify extraction failures or conflicting bill totals and currencies. Review dates, prices, booking details and currency before confirming.
- Uploads are limited to 10 MB and PDFs to 30 pages. Long documents can require manual additions if the model times out or the 100-entry import limit is reached.

APInex receives the document image or extracted text when enabled. Vision support and accuracy depend on the selected model and account. A successful local test does not verify the live APInex account. Test a sample bill and a scanned itinerary in the deployed app after configuring Render.

Run the backend tests with `node --test test/*.test.js`. The optional PDF integration test can be enabled with `NEXUSTRIP_PDF_INTEGRATION=true`.
