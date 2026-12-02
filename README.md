# Julius Web

An open-source conversational AI workspace powered by **Next.js 16**, **React 19**, **Tailwind CSS v4**, and **NVIDIA NIM** models — using your own server-side `NVIDIA_API_KEY` (no user API keys required).

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://github.com/codespaces/new?repo=LumenAgent/Julius-Web)
[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FLumenAgent%2FJulius-Web&env=NVIDIA_API_KEY)
[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/LumenAgent/Julius-Web)

---

## Run on GitHub (Uses Your `NVIDIA_API_KEY` Secret)

- **GitHub Codespaces:** https://github.com/codespaces/new?repo=LumenAgent/Julius-Web
  - Automatically injects `NVIDIA_API_KEY` from **Codespaces Secrets**, installs dependencies, and starts Julius on port `3000`.
- **1-Click Public Hosting (Vercel / Render):**
  - Click **Deploy with Vercel** or **Deploy to Render** above and set `NVIDIA_API_KEY` in the server environment variables so every visitor uses your key securely on the backend.

---

## Run Locally

```bash
git clone https://github.com/LumenAgent/Julius-Web.git
cd Julius-Web
cp .env.example .env.local
# Add NVIDIA_API_KEY inside .env.local
./start-julius.sh
```

Open `http://localhost:3000`.

---

## Docker

```bash
docker build -t julius-web .
docker run -p 3000:3000 -e NVIDIA_API_KEY=your_key julius-web
```

---

## License

MIT — Free and open-source.
