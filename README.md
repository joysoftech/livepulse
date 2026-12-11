# LivePulse — Mentimeter-Style Live Audience App

A static web application for live audience interaction (Polls, Word Clouds, One-Word, Short Answers, and Rating Scales) designed to be hosted on **GitHub Pages** and scale to **70–200+ concurrent participants** using **Supabase Realtime** (or 10–30 participants with zero-config PeerJS).

## Features
- **5 Question Formats**:
  - **Poll** (Single or Multi-select with live animated bar charts)
  - **Word Cloud** (Dynamic frequency-sized word cloud)
  - **One Word** (Enforces single-word input with live pill counts)
  - **Short Answer** (Live response card wall)
  - **Rating Scale** (1–5 or 1–10 distribution & live average)
- **Two Real-Time Modes**:
  - **Supabase Realtime (Recommended for 70+ participants)**: Uses Supabase Realtime Broadcast & Presence over WebSockets (supports up to **200 concurrent connections** on the free tier, works behind corporate/campus firewalls, and requires **zero database tables**).
  - **PeerJS WebRTC (Zero-config fallback)**: Works out-of-the-box with no keys for smaller sessions (10–30 participants).
- **Security & Joining**:
  - Auto-generated 6-character **Room Code**, 4-digit **Passcode**, Copyable Join Link, and scannable **QR Code**.
  - Live participant counter, Hide/Show results, Lock/Unlock submissions, Clear responses.
  - **Simulate 10** button to preview responses on any slide.
  - Export/Import Question Decks (`.json`) and Export Session Results (`.csv`).

---

## Setup for 70–200+ Participants (Supabase Realtime + GitHub Pages)

### Step 1: Create a Free Supabase Project
1. Go to [supabase.com](https://supabase.com/) and sign in (you can sign in with GitHub).
2. Click **New Project**, choose a name (e.g., `livepulse`), set a database password, and select a region close to your audience.
3. Wait ~1–2 minutes for the project to finish provisioning.
4. Go to **Project Settings → API** (or click **Connect** / **API Keys**):
   - Copy your **Project URL** (looks like `https://abcdefghijklm.supabase.co`).
   - Copy your **anon public** key (starts with `eyJ...`).
   *(No database tables or SQL setup are needed—LivePulse uses Supabase Realtime Broadcast & Presence channels.)*

### Step 2: Add Your Keys to `config.js`
Open `config.js` in this folder and paste your URL and anon key:
```js
window.LIVEPULSE_CONFIG = {
  supabaseUrl: 'https://YOUR-PROJECT-ID.supabase.co',
  supabaseAnonKey: 'YOUR-ANON-PUBLIC-KEY',
};
```
*(Note: The Supabase `anon` key is designed to be public in browser apps.)*

### Step 3: Push to GitHub & Enable GitHub Pages
1. Create a new public repository on GitHub (e.g., `livepulse`).
2. Push all files from this folder (`index.html`, `styles.css`, `config.js`, `transport.js`, `charts.js`, `app.js`, `README.md`) to the `main` branch:
   ```bash
   git init
   git add .
   git commit -m "Deploy LivePulse with Supabase Realtime"
   git branch -M main
   git remote add origin https://github.com/<YOUR_USERNAME>/livepulse.git
   git push -u origin main
   ```
3. On GitHub, go to **Settings → Pages**.
4. Under **Build and deployment**, set:
   - **Source**: `Deploy from a branch`
   - **Branch**: `main` / `/ (root)`
5. Click **Save**. Within ~1 minute, your app will be live at `https://<YOUR_USERNAME>.github.io/livepulse/`.
6. Open the page—you will see **`⚡ Supabase Realtime (70–200+ participants)`** in the top bar!
