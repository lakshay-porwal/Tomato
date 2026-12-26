# Tomato Live — Frontend

Multi-page React + TypeScript + Vite + Tailwind CSS frontend for the Tomato Live backend.

## Setup

```bash
cd frontend
npm install
npm run dev
```

The dev server runs on `http://localhost:3000` (matching the backend's default `CORS_ORIGIN=http://localhost:3000`) and connects to `VITE_API_BASE_URL=http://localhost:4000` in `.env`.

## Production Build

```bash
npm run build
```
