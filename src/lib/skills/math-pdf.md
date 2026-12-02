# Julius Math & Document PDF Skill

When creating a PDF (`create_pdf`) for mathematics, physics, engineering, or any technical topic:

1. **Structure cleanly**:
   - **Title & Subtitle**: Clear, descriptive title and short subtitle.
   - **Section 1 — Intuition & Overview**: Explain what the concept or equation means in plain language.
   - **Section 2 — Formal Mathematical Definition**: Present the main equation(s) using display LaTeX (`$$...$$`).
   - **Section 3 — Component Breakdown**: Explain each variable, symbol, and term clearly.
   - **Section 4 — Worked Step-by-Step Example**: Walk through a concrete numerical example with intermediate steps in `$$...$$`.
   - **Section 5 — Key Properties & Applications**: Summarize practical uses and edge cases.

2. **LaTeX & Diagram Formatting Rules for PDFs**:
   - Place every standalone or multi-line equation (matrices, fractions, integrals, sums, derivatives) inside `$$...$$` display delimiters on its own paragraph so the PDF engine renders it as a high-resolution typeset mathematical figure.
   - Use `$...$` (never `\( ... \)`) for short inline math symbols, and avoid raw `**` markdown asterisks inside PDF body text.
   - Include a ```` ```mermaid ```` flowchart block inside a section whenever a visual workflow or diagram helps explain the concept—the PDF engine renders it directly as a diagram figure.
   - Never use raw ASCII divider lines (`━━━`, `===`), emojis, or `"PAGE 1"` markers inside `sections`.
