# Cipher web app

Start the [API and Saffron demo](../README.md) first. Run these commands from the repository root with Node 24 and Chrome.

```powershell
npm ci --prefix web
npm ci --prefix web/e2e
npm run format:check --prefix web
npm run lint --prefix web
npm run build --prefix web
npm test --prefix web/e2e
npm run dev --prefix web
```

Open http://localhost:5180. Vite forwards /api to the local API on port 8000. Set CIPHER_API to override the proxy target.

The employee browser check runs against the production build and a disposable app database. From the repository root, run `python web/e2e/employee.py` with the project environment activated and Saffron installed.

The development SQL presentation guide is opt-in with VITE_QUERY_DEMO=1. Production builds omit it. Keep real credentials out of Vite variables. A local demo persona switch can use CIPHER_DEMO_PASSWORD only when CIPHER_DEMO=1 is also set for Vite.
