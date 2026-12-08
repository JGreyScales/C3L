# Disposable in-memory PDF demonstration

This Module 3 server uses simulated accounts, sessions, course assignments and enrollment. It opens one SQLite `:memory:` database and loses all content at shutdown. It does not start the full C3L application or use real Module 1 or Module 2 records. The regular port-3103 demo and standard C3L startup retain their existing behavior.

## Start on Windows PowerShell

From this checkout:

```powershell
$env:NODE_ENV = 'development'
$env:C3L_PDF_MEMORY_DEMO = '1'
bun src/modules/03-content/demo.pdf-memory.server.ts
```

Open **http://127.0.0.1:3113/03-content/login**. Use the existing disposable demo passphrase `C3L-Demo-101` with the usernames `instructor`, `student`, or `unenrolled`. Use separate browser profiles so the instructor and student sessions stay independent.

1. Sign in as the instructor, open the workspace for `DEMO-101`, and create a module. Optionally add a learning unit.
2. Upload a small valid test PDF. Click **Publish**, then **Make visible**.
3. Sign in as the student in another browser profile and open Student Learning. Confirm the PDF is listed. **View PDF** should open the inline response in a new tab. Use a desktop browser with its built-in PDF viewer enabled. **Download PDF** should save the same uploaded file.
4. Open a PDF URL in a signed-out profile and then as `unenrolled`. Expect HTTP 401 and 403 respectively. Hide or unpublish the module as instructor and retry both actions as the student. Expect HTTP 404. These controls affect new requests. They cannot revoke a copy the student already saved.
5. Stop the launcher with Ctrl+C. Restarting starts with empty Module 3 data and new demo sessions.

## Request and storage limits

The server accepts only its numeric IPv4 loopback host. Mutations require its exact origin. The upload route accepts PDFs only and enforces the existing 20 MiB file limit. The Bun listener limits request bodies to 20 MiB plus 64 KiB of multipart overhead. An HTTP test verified 413 for an oversized Content-Length declaration before transmitting the body. Multipart parsing can still buffer allowed requests, and there is no aggregate concurrent memory or stored-content quota. Keep demo PDFs small. There is no file-backed upload or retrieval fallback.
