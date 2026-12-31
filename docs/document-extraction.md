# Shared-chat document extraction

The chat attachment menu accepts bill images and PDFs, and itinerary PDFs. The import preview remains editable. Confirming saves the expense or itinerary and shares the original file and summary with the trip group when uploaded in shared chat.

## Render settings

Set these on the backend service and redeploy.

```dotenv
NVIDIA_API_KEY=your_nvidia_api_key
NVIDIA_MODEL=qwen/qwen4-35b-a3b
OLLAMA_API_KEY=your_ollama_cloud_key
OLLAMA_MODEL=glm-5.3-flash
GROQ_API_KEY=your_optional_groq_key
FEATURE_TRIP_ASSISTANT=true
FEATURE_DOCUMENT_IMPORT=true
ASSISTANT_LLM_ENABLED=true
```

NVIDIA is preferred when `NVIDIA_API_KEY` is set. Its default model is `qwen/qwen4-35b-a3b`. Ollama is used only when NVIDIA is not configured. Groq can process extracted text when `GROQ_API_KEY` is set. Remove `OLLAMA_API_KEY` if you want to avoid Ollama Cloud requests. Keep keys on the backend. Poppler tools (`pdfinfo`, `pdftotext`, `pdftoppm`) and Tesseract English data are needed for local PDF and OCR fallback. `POPPLER_BIN_DIR` can point to the directory containing Poppler when it is outside the system PATH.

## Processing

- Bill images go to NVIDIA vision when configured, otherwise to Ollama if configured. Local OCR checks printed totals and currency for disagreements.
- PDFs use embedded text where available. Pages with little text are rendered for the configured vision provider, then Tesseract if it fails.
- NVIDIA extracts bill fields and itinerary or booking entries when configured. The flow can fall back to Groq on extracted text, then local extraction.
- The preview shows the provider that supplied the fields. Review dates, prices, booking details and currency before confirming.
- NVIDIA is used for document extraction, including uploads from shared chat. With `ASSISTANT_LLM_ENABLED=true`, assistant replies use the existing Ollama or Groq configuration. The local retrieval response remains available.
- Uploads are limited to 10 MB and PDFs to 30 pages. Long documents can require manual additions if the model times out or the 100-entry import limit is reached.

Configured document providers receive document images or text. The assistant's configured provider receives retrieved trip records. Cloud usage may incur charges. Responses are parsed and validated before preview. Local tests do not verify a live cloud account. Test a sample bill and a scanned itinerary after deploying. Provider errors log the status when available.

Run the backend tests with `node --test test/*.test.js`. The optional PDF integration test can be enabled with `NEXUSTRIP_PDF_INTEGRATION=true`.

After setting the Render variables, run `npm run test:ollama` in the backend service shell to check cloud text extraction with a synthetic bill. This makes a cloud request. Upload a sample bill image in shared chat to verify vision separately.

Run `npm run test:ollama:chat` from the backend directory to request and print a real GLM 5.3 Flash reply. This uses the same server-side client as the app and may consume cloud credits.
