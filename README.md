# TripSlip QR Fast — Local + Google Sheets Setup

Standalone mobile-first Next.js + TypeScript PWA with **zero Gemini / AI API keys**, **instant live rear-camera QR extraction**, and **fast 3-value weighbridge entry** synced to Google Sheets and Excel (`.xlsx`).

## 1. Google Sheet Setup — Option A: Apps Script (Recommended, 2 minutes)
No Google Cloud Console or Service Account JSON key needed (avoids `iam.disableServiceAccountKeyCreation`).

1. Create a new Google Sheet (e.g. `TripSlip QR Ledger`).
2. Open **Extensions → Apps Script** inside the Sheet.
3. Paste the contents of [`google-apps-script/Code.gs`](./google-apps-script/Code.gs) into `Code.gs` and click **Save**.
4. Open **Project Settings** (gear icon) → **Script Properties** → click **Add script property**:
   - Property: `APP_SECRET`
   - Value: any strong secret (at least 8 chars, e.g. generated with `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`)
5. Click **Deploy → New deployment** → type **Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Authorize once if prompted, then copy the **Web app URL** (ends with `/exec`).

## 1b. Alternative — Option B: Service Account
1. Create a Google Sheet and copy its **Spreadsheet ID** from the URL:
   `https://docs.google.com/spreadsheets/d/<SPREADSHEET_ID>/edit`
2. Go to [Google Cloud Console](https://console.cloud.google.com/) → enable **Google Sheets API**.
3. Create a Service Account → download JSON key → share the Sheet with `client_email` as **Editor**.

## 2. Configure `.env.local` in Project Root
Copy `.env.example` to `.env.local` and fill in your values (Apps Script example):

```env
APP_PASSWORD=your_gate_password
AUTH_SECRET=replace_with_at_least_32_random_characters_123456

GOOGLE_APPS_SCRIPT_URL=https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec
GOOGLE_APPS_SCRIPT_SECRET=same_APP_SECRET_value_from_script_properties
GOOGLE_SHEETS_TAB_NAME=Trips

ALLOW_LOCAL_LEDGER=false
```

## 3. Run Locally
Require Node.js 20+:
```bash
npm install
npm run dev
```
Open `http://localhost:3000`.

### Testing Live Phone Camera (`getUserMedia`) Against Local PC
Android Chrome blocks `getUserMedia` on plain `http://192.168.x.x:3000`. Use one of these clean options when testing from your phone locally:
- **USB `adb reverse` (Fastest for Android Chrome):** Plug Android phone via USB (USB debugging on) → run `adb reverse tcp:3000 tcp:3000` → open `http://localhost:3000` directly on Android Chrome (`localhost` allows camera + PWA!).
- **Quick HTTPS tunnel:** Run `npx ngrok http 3000` (or Cloudflare Quick Tunnel) and open the `https://...` URL on Android Chrome.

## 4. Verification Commands
```bash
npm test          # Run Vitest unit suites
npm run lint      # ESLint check
npm run build     # Production build check
```
