# Julius Web

A dark, focused, open-source conversational AI workspace built with **Next.js 16**, **React 19**, **Tailwind CSS v4**, and **NVIDIA NIM** models — featuring streaming reasoning, live web search, native multimodal vision, interactive HTML/SVG artifacts, KaTeX math, Mermaid diagrams, SVG charts, and high-DPI PDF document generation.

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://github.com/codespaces/new?repo=LumenAgent/Julius-Web)
[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FLumenAgent%2FJulius-Web&env=NVIDIA_API_KEY)
[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/LumenAgent/Julius-Web)

---

## Live Links

- **GitHub Pages (Static Web UI):** https://lumenagent.github.io/Julius-Web/
- **GitHub Codespaces (Full Server on GitHub with `NVIDIA_API_KEY` Secret):** https://github.com/codespaces/new?repo=LumenAgent/Julius-Web
- **Repository:** https://github.com/LumenAgent/Julius-Web

> **How GitHub Hosting Works:** GitHub Pages hosts static client assets (`HTML/CSS/JS`) and does not run a Node.js backend or expose GitHub Actions Secrets at runtime. To run the full server with `NVIDIA_API_KEY` directly on GitHub, launch a **GitHub Codespace** (which reads `NVIDIA_API_KEY` from Codespaces Secrets automatically), or use **Settings → Connection** in the GitHub Pages app to point to your local server, Render/Vercel backend, local Ollama, or any OpenAI-compatible API.

---

## Features

- **Multi-Model NVIDIA NIM Routing** (`Nemotron 3.5 Lightning`, `Mistral Large 4`, `Nemotron 3.5 Super VL`, `Kimi K3.1 Pro`, `Nemotron 3 Nano Omni`) with adjustable thinking effort (`Off`, `Medium`, `High`) and response tone (`Balanced`, `Concise`, `Explanatory`, `Formal`).
- **Rich Live Rendering**:
  - `katex` inline and display math rendering
  - Interactive `chart` blocks (`bar`, `line`, `pie`, `scatter`)
  - `mermaid` diagram rendering with 1-click SVG export
  - Sandboxed `artifact-html` / `svg` live UI preview with fullscreen mode
- **Server & Client Tools**:
  - `web_search` (Wikipedia, DuckDuckGo Instant, Google News RSS)
  - `create_pdf` (Typeset PDF generator with embedded MathJax equations & Mermaid diagrams via `jsPDF` + `sharp`)
  - `create_diagram` (Crisp downloadable PNG diagrams)
  - `generate_image` (FLUX image generation)
- **Workspace Productivity**:
  - Sidebar chat search (`Cmd/Ctrl + K`), Projects organizer, Custom Instructions, Light/Dark themes
  - Clipboard image paste (`Ctrl/Cmd + V`), drag-and-drop image upload, live camera modal, voice dictation & read-aloud
  - Export individual chats to Markdown (`.md`) and backup/restore entire workspaces as JSON
  - Shareable text-snapshot links (`#share=...`)

---

## Run Locally

```bash
git clone https://github.com/LumenAgent/Julius-Web.git
cd Julius-Web
cp .env.example .env.local
# Add your NVIDIA_API_KEY inside .env.local
./start-julius.sh
```

Or manually:

```bash
pnpm install
pnpm dev
```

Open `http://localhost:3000`.

---

## Self-Hosting & Free Cloud Options

- **GitHub Codespaces (Free on GitHub):** Click **Open in GitHub Codespaces** above. Add `NVIDIA_API_KEY` in GitHub Repository/User Codespaces Secrets and port `3000` starts automatically.
- **Vercel / Render (Free Node.js hosting):** Use the one-click deploy buttons above and set `NVIDIA_API_KEY` in environment variables.
- **Docker:**
  ```bash
  docker build -t julius-web .
  docker run -p 3000:3000 -e NVIDIA_API_KEY=your_key julius-web
  ```

---

## License

MIT — Free and open-source.
