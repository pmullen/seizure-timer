# Seizure timer

A simple, hands-free web app for timing seizures and following a doctor's Seizure Management Plan.

**Live app:** https://seizure-timer.netlify.app/

Designed to be fast, calm, legible under stress, private, and completely offline-capable once loaded.

## Features

- **One-tap start & two-tap stop**: Start timing immediately; accidental taps won't stop an active timer.
- **Customisable plan**: Configure up to 2 rescue medication dose timings (with optional 15 s or 30 s prep warnings) and an optional emergency call reminder—or use it as a plain timer.
- **Voice & tone alerts**: Spoken cues and audio chimes let you keep your hands free and eyes on the person having a seizure. Includes a one-tap sound & voice test.
- **Keeps screen awake & logs GPS**: Uses the Screen Wake Lock API and captures your current GPS coordinates (with a Google Maps link in the log) so you can easily share where you are with paramedics.
- **Past events log**: Automatically saves seizure duration, start time, milestones, and location on your device, with one-tap copy for sharing with your doctor or neurologist.
- **Shareable plan links**: Share your exact timings with family, teachers, or carers via a link. Plan data is encoded in the URL hash—never uploaded to a server.
- **100% private & works offline**: No accounts, no tracking, no analytics, and no backend. Everything stays in your browser's local storage and works offline as an installed Progressive Web App (PWA).

## Installing on your phone

For fastest access in an emergency, add Seizure timer to your home screen:

- **iPhone / iPad (Safari)**: Open the site in Safari, tap the **Share** button, then choose **Add to Home Screen**.
- **Android (Chrome)**: Open the site in Chrome, tap the **menu (⋮)** button, then choose **Add to Home screen** or **Install app**.

After installing, open it once and tap the **Test sound & voice** icon to make sure your volume is up and silent mode is off.

## Medical disclaimer

**Seizure timer is not a medical device.** It is a general-purpose timer and reminder aid only.

- Always follow the Seizure Management Plan provided by a qualified doctor or neurologist.
- The emergency call alert is a reminder only—it does **not** automatically dial emergency services.
- Mobile browsers, silent mode, battery savers, and screen locks can interrupt audio or timers. Always test sound before relying on it, and never rely on a phone app alone in an emergency.

## Privacy

- All seizure logs, GPS coordinates, and plan settings are stored exclusively on your device (`localStorage`).
- No personal data is collected or transmitted to any server.
- When you use **Share plan link**, your plan name, medication name, and timings are encoded directly inside the link's `#plan=...` fragment. Only share that link with people you trust.

## Running locally

Seizure timer is plain HTML, CSS, and JavaScript with no build step. Serve the folder over any local HTTP server:

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000`. (Note: HTTPS or `localhost` is required for the Service Worker, Geolocation, and Wake Lock APIs.)

## Feedback & issues

Found a bug or device-specific audio quirk? Please open an issue on [GitHub Issues](https://github.com/pmullen/seizure-timer/issues).

## License

[MIT](LICENSE)
