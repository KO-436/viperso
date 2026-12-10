# Set up sharing between phones (one time, free)

ViperSo uses **Supabase** (free plan) as a small online database. It takes about 10 minutes.

## 1. Create the Supabase project

1. Go to https://supabase.com and sign up (free).
2. Supabase first asks you to create an **organization**: it's just a folder for your projects. Give it any name (e.g. your name or `ViperSo`), choose the type **Personal** and the plan **Free ($0/month)**, then create it.
3. You then land on **Create a new project** (or click **New project**). Pick any name (e.g. `viperso`) and a database password (save it somewhere; ViperSo doesn't need it). For the region, pick one close to you, e.g. *Central EU (Frankfurt)* or *West EU (Paris)*.
4. Under **Data access** (or *Security* options), leave all three on:
   - **Enable Data API**: required, it's how the app talks to the database.
   - **Grant API access to new tables automatically**: on is fine (the script sets the permissions anyway).
   - **Enable RLS on new tables automatically**: on. These are the rules that keep each home and event private.
5. Wait a minute or two for it to start.

## 2. Create the tables

1. In the project, open **SQL Editor** → **New query**.
2. Paste the whole content of [`supabase/schema.sql`](supabase/schema.sql) and click **Run**. It should say *Success*.

## 3. Allow invite-link sign-in

ViperSo gives each phone a silent account, so nobody types an email or a password.

- Go to **Authentication** → **Sign In / Providers** (the name may differ slightly) and turn on **Allow anonymous sign-ins**. Save.

## 4. Connect the app

1. Go to **Project Settings** → **API** (or **Data API** / **API Keys**).
2. Copy the **Project URL** and the public key (called **anon public** or **publishable**). Don't use the *service_role* or *secret* key.
3. Paste them into [`config.js`](config.js):

```js
window.VIPERSO_CONFIG = {
  supabaseUrl: 'https://xxxxxxxx.supabase.co',
  supabaseAnonKey: 'eyJ…  or  sb_publishable_…',
};
```

This key is meant to be public: the rules in `schema.sql` make sure people only see the homes and events they joined.

## 5. Put the app online

Publish the folder with GitHub Pages (see the README). Invite links point to wherever the app is hosted, so everyone needs to use that same address.

## 6. Start sharing

- **Home:** on your phone, open **Settings → Sharing → Share this home**, enter your name, then send the invite link to the people you live with. They open it, type their name, and you're synced.
- **Event with friends:** open the event → **Share** (or **Invite**). Friends who open the link see only that event, not your home, and can add expenses from their own phone.

## 7. Rings (the "Ring the others" button)

Rings go through a small Supabase function that sends the notifications. One time:

1. **SQL Editor → New query**: paste the whole `supabase/schema.sql` again and **Run**. It's safe to run twice; it adds the ring tables.
2. **Edge Functions → Secrets**: add two secrets:
   - `VAPID_PUBLIC_KEY`: the `vapidPublicKey` value in `config.js`
   - `VAPID_PRIVATE_KEY`: the content of `supabase/vapid-private-key.txt`. This file stays on your computer: it is never uploaded to GitHub. Never share it. If it leaks, ask for new keys.
3. **Edge Functions → Deploy a new function → Via Editor**: name it exactly `ring`, replace the sample code with the whole content of `supabase/functions/ring/index.ts`, and **Deploy**.
4. On each phone: **Settings → Sharing → Receive rings on this phone** (switch on), then allow notifications.
   - Android: works in Chrome once ViperSo is installed.
   - iPhone: only from the home-screen app (iOS 16.4 or later), not from Safari's tab.

## Good to know

- **Offline:** everything still works offline; changes sync when the phone is back online. Phones check for changes when ViperSo is opened, then every 30 seconds while it stays open.
- **Same item edited at the same time:** the last save wins for that item (e.g. one expense). Different items never conflict.
- **New phone or cleared browser data:** the silent account lives on the phone. If it's lost, just open the invite link again (Settings → Sharing → Invite someone, from another member's phone).
- **Free plan:** Supabase pauses free projects after about a week with no activity at all. Daily use keeps it awake; if it ever pauses, click *Restore* in the Supabase dashboard. Nothing is lost.
- **Testing without Supabase:** `tools/mock_supabase.py` is a small local stand-in for development (`python3 tools/mock_supabase.py 8643`, then point `config.js` at `http://127.0.0.1:8643` with any key).
