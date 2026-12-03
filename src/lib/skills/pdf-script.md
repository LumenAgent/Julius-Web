# Julius Custom PDF Scripting Skill (`generate_custom_pdf`)

Use `generate_custom_pdf` when `create_pdf`'s section layout cannot express what the user wants—such as custom tables, engineering/CAD title blocks, invoices, certificates, forms, multi-column sheets, custom vector borders/diagrams, or programmatic edits over `uploadedPdfBytes`.

## Available Sandbox Globals
- `doc`: Pre-initialized A4 `jsPDF({ unit: 'pt', format: 'a4', compress: true })` instance (595.28 × 841.89 pt).
- `jsPDF`: Constructor for custom page sizes/orientations (e.g. `const custom = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' }); return custom.output('arraybuffer');` or `new Uint8Array(custom.output('arraybuffer'))`).
- `PDFDocument`, `StandardFonts`, `rgb`, `degrees` from `pdf-lib`.
- `uploadedPdfBytes`: `Uint8Array | null` containing the latest uploaded PDF bytes (if any).
- `renderLatexToPng(latex)` / `renderMermaidToPng(code, title)` -> `{ data: Buffer, widthPx, heightPx } | null`.
- `loadSavedTemplate(name)`: Loads a previously saved custom script string if you want to inspect or reuse it.

## Returning PDF Bytes
- If you mutate `doc`, you don't need to return anything (or `return doc.output('arraybuffer')`).
- If you create a new `jsPDF` or use `PDFDocument`, `return await pdfDoc.save()` (returns `Uint8Array`).

## Saving Reusable Scripts
- Pass `saveTemplateName` (e.g. `"cad-title-block"`, `"invoice-template"`, `"certificate-a4"`) whenever creating a reusable layout so future requests can reuse or adapt the script.

## Clean Alignment & Margin Pattern (`jsPDF` / `pdf-lib`)
- Always define `margin = 44`, `pageW = doc.internal.pageSize.getWidth()`, `pageH = doc.internal.pageSize.getHeight()`, `usableW = pageW - margin * 2`.
- Draw crisp table/title-block borders with `doc.setDrawColor(40, 40, 45); doc.setLineWidth(0.8); doc.rect(x, y, w, h)`.
- Vertically center single-line cell text at `y + cellH / 2 + fontSize * 0.35`, and horizontally center with `{ align: 'center' }` at `x + cellW / 2`.
- Always check `if (y + blockH > pageH - margin) { doc.addPage(); y = margin; }` before drawing rows so content never overflows off the page.
