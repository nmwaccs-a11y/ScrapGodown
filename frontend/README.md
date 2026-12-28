# Frontend

React and Vite web app. It talks to the [backend](../backend/README.md) only through the Supabase API, using a publishable key and the staff member's login. See [DESIGN.md](DESIGN.md) for the visual rules.

## Connect and build

1. Copy `.env.example` to `.env.local`. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` for the project. The publishable key is safe in a browser. Never put a secret or `service_role` key here.
2. Run `npm ci`, then `npm run build`.
3. Deploy `dist/` to an HTTPS host. On Vercel, the repository's `vercel.json` already builds this folder. Any other host that builds from the repository needs its root directory set to `frontend`.

The host's origin must match `CUSTODY_APP_ORIGIN` and the Auth URLs in the backend settings. Slip QR codes hold the slip details as plain text and no link. To confirm a slip is genuine, open its number in the app and compare the seal. Older slips carry a link, which still opens the app.

Without those two variables, `npm run dev` starts the synthetic demo. The demo is the only code that reads files from `../backend`, and connected builds leave it out.

## Test

`npm test`
