# Salon Sheet Relay (one deployment for all clients)

`relay/Code.gs` is a single Google Apps Script Web App that writes each
client's bookings and expenses into that client's **own** Google Sheet.

- Each client gets a separate Sheet and Drive folder, created automatically by
  `install.html` with one Google consent click.
- The Sheet is shared (writer) with the relay account.
- The app and the Supabase triggers post to the same relay URL with
  `?sheet=<sheet id>&key=<master key>`.
- No Apps Script is deployed per client.

## One-time deployment (seller only)

1. Open <https://script.google.com> → **New project**.
2. Delete the sample code and paste the full contents of `relay/Code.gs`.
3. Replace `REPLACE_WITH_A_LONG_RANDOM_KEY` with a long random value. For
   example, run this once and copy the output:

   ```powershell
   -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })
   ```

4. **Deploy → New deployment → Select type: Web app**:
   - Description: `Salon Sheet Relay`
   - Execute as: **Me**
   - Who has access: **Anyone**
5. Click **Deploy**, then **Authorize access** and press **Allow** once.
6. Copy the **Web app URL** (it ends with `/exec`).
7. In **n8n → the installer workflow → Config Variables**, set:
   - `google_relay_url` = the `/exec` URL
   - `google_relay_key` = the same random value from step 3

   These two values stay in n8n and are **never** committed. n8n builds
   `google_sheet_url` (`?sheet=<id>&key=<key>`) server-side and saves it into
   the new project's settings.
8. In `install.html`, set only the relay account address:

   ```js
   const GOOGLE_RELAY_EMAIL = "the Google account that deployed the relay";
   ```

   It is the address shown under the Apps Script account (the same one
   `whoami` returns). It lets `install.html` share the new Sheet immediately,
   without reading an Apps Script response from the browser (which some
   browsers block with CORS). The address is public metadata, not a secret.

9. Commit and publish `install.html`.

## Verify

Open this URL in a browser (replace both values):

```
https://script.google.com/macros/s/.../exec
```

It must return:

```json
{"ok":true,"service":"salon-sheet-relay"}
```

Then check the relay account address:

```powershell
$body = '{"action":"whoami"}'
Invoke-RestMethod -Method Post -ContentType 'text/plain' `
  -Body $body `
  -Uri 'https://script.google.com/macros/s/.../exec?key=THE_KEY'
```

It returns `{ "ok": true, "email": "..." }`. Use that address as
`GOOGLE_RELAY_EMAIL` in `install.html`; it is public account metadata, not a
password or a secret.

## Security notes

- `MASTER_KEY` is a write capability for a Sheet whose id the caller must
  already know. Sheet ids are unguessable and are never listed publicly.
- The key lives only in the deployed Apps Script and in n8n's Config Variables
  (encrypted at rest). It is not present in `install.html` or any public file.
- The relay can only write to Sheets that were explicitly shared with its
  Google account.
- Never commit a real key. The committed files contain
  `REPLACE_WITH_A_LONG_RANDOM_KEY`; the live value is entered in the deployed
  Apps Script and in `install.html` only.
- Re-deploying (`Deploy → Manage deployments → Edit → New version`) is needed
  after changing the script. The `/exec` URL stays the same.
