# ViperSo

Our day-to-day in one app: **money balance, calendar, groceries, tasks and shared events**.

Add as many people as you live with in **Settings → People at home**.

It's a Progressive Web App (PWA): one website that installs on iPhone, Android and computer, with no app store and no developer account. It works offline.

## Run it locally

```bash
python3 -m http.server 8642
```

Then open http://localhost:8642.

## Put it online (free, with GitHub Pages)

1. Push this folder to a GitHub repository.
2. In the repo, go to **Settings → Pages**, choose **Deploy from a branch**, then `main` / `root`.
3. Open the `https://<user>.github.io/<repo>/` link on each phone.

## Install on a phone

- **iPhone (Safari):** Share → *Add to Home Screen*
- **Android (Chrome):** ⋮ menu → *Install app*

## Sharing between phones

ViperSo syncs a **home** (money, calendar, groceries, tasks, events) between the people who live together, and each **event** with the friends invited to it, through a free Supabase database. Joining is by invite link: no account, no password. Friends invited to an event see only that event.

One-time setup: see **[SETUP.md](SETUP.md)**. Without it, ViperSo works on a single device.

## Data

Every phone keeps a full copy (`localStorage`), so ViperSo works offline and syncs when back online. **Settings → Export / Import** makes backup files.

## Money recap

**Money → Recap** shows spending by category or by person for this month, 3 months, this year or all time. Tap a line to see its 12-month trend and every expense in it.

## Events

Trips, weekends, birthdays… Each event has its people (household and friends), shared expenses with who owes whom and the fewest payments to settle up, notes, and links. **Share summary** sends it to a group chat.

## Import calendars

ViperSo reads standard `.ics` calendar files, so it works with Google Calendar, Infomaniak, Apple and Outlook exports.
Go to **Calendar → Import calendar** (or Settings → Calendars) and pick one or more `.ics` files. Importing a calendar with the same name again replaces its events. Events from the last month up to one year ahead are imported, and repeating events are expanded.

## Files

| File | What it does |
| --- | --- |
| `index.html` | Page shell and tab bar |
| `styles.css` | Look and feel (light/dark, phone and desktop layouts) |
| `app.js` | All app logic: views, forms, storage |
| `events.js` | Events tab: shared expenses, balances, notes, links |
| `ics.js` | Reads `.ics` calendar files |
| `sync.js` | Sharing: invite links, sending and fetching changes, offline queue |
| `config.js` | Your Supabase address and public key |
| `supabase/schema.sql` | Database tables and access rules (run once in Supabase) |
| `tools/mock_supabase.py` | Local stand-in for Supabase, for testing |
| `sw.js` | Offline support |
| `manifest.webmanifest`, `icons/` | Makes it installable |
