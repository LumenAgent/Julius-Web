# Julius In-Place PDF Editing Skill (`edit_pdf`)

Use `edit_pdf` whenever the user uploads a PDF and asks to change, update, replace, redact, or fix text, names, dates, roll numbers, or title block fields inside that PDF.

## Core Rules
1. **Never replace an uploaded PDF with a text summary via `create_pdf`**. Always preserve every original page, drawing, CAD sheet, image, and table border by calling `edit_pdf`.
2. **Apply all requested field changes atomically in a single `edit_pdf` call** using `edits`:
   ```json
   {
     "filename": "cad-sheets-updated",
     "edits": [
       { "findText": "DAVID JULIUS", "replaceText": "Yathishwar" },
       { "findText": "2026506074", "replaceText": "2026506132" }
     ]
   }
   ```
3. **All pages by default**: `edit_pdf` automatically searches every page's selectable text spans and OCR word bounding boxes (with OCR-tolerant fuzzy matching and cross-page title-block propagation if one page had noisy OCR) so all slides/sheets are updated consistently.
4. **Match formatting cleanly**: Match uppercase/title-case style when appropriate unless the user explicitly specified exact casing (e.g., `"Yathishwar"` vs `"YATHISHWAR"`).
5. **Fallback for image-only regions without OCR hits**: If `edit_pdf` reports no matching text for a specific non-OCR element, inspect the attached page images carefully and supply `replacements` with `xPercent`, `yPercent`, `widthPercent`, `heightPercent` (measured from top-left `0–100`) and omit `page` to apply across all sheets.
6. **Verify before replying**: Confirm `editsApplied` in the tool result covers all expected pages/fields before presenting the edited PDF to the user.
