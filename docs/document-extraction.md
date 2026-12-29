# Shared-chat document extraction

The chat attachment menu accepts bill images and PDFs, and itinerary PDFs. The import preview remains editable. Confirming saves the expense or itinerary and shares the original file and summary with the trip group when uploaded in shared chat.

## Render settings

Set these on the backend service and redeploy.

```dotenv
GROQ_API_KEY=your_groq_key
FEATURE_TRIP_ASSISTANT=true
FEATURE_DOCUMENT_IMPORT=true
```

The Groq key enables AI extraction. The document flow uses `openai/gpt-oss-120b` with streaming enabled. Keep the key on the backend. Poppler tools (`pdfinfo`, `pdftotext`, `pdftoppm`) and Tesseract English data are needed for PDF and image text extraction. `POPPLER_BIN_DIR` can point to the directory containing Poppler when it is outside the system PATH.

## Processing

- Bill images are read with Tesseract. Groq extracts fields from the OCR text, and printed totals and currency are checked for disagreements.
- PDFs use their embedded text where available. Pages with little text are rendered and read with Tesseract.
- Groq extracts structured bill fields or itinerary and booking entries. Invalid or unavailable responses fall back to local extraction.
- The preview shows Groq when it supplied the fields. Warnings identify extraction failures or conflicting bill totals and currencies. Review dates, prices, booking details and currency before confirming.
- Uploads are limited to 10 MB and PDFs to 30 pages. Long documents can require manual additions if the model times out or the 100-entry import limit is reached.

Groq receives extracted text when enabled. The GPT-OSS model takes text input. A successful local test does not verify the live Groq account. Test a sample bill and a scanned itinerary in the deployed app after configuring Render. Groq errors log the HTTP status when available.

Run the backend tests with `node --test test/*.test.js`. The optional PDF integration test can be enabled with `NEXUSTRIP_PDF_INTEGRATION=true`.
