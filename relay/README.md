# Salon Sheet Relay (one deployment for all clients)

`relay/Code.gs` is a single Google Apps Script Web App that writes each
client's bookings and expenses into that client's **own** Google Sheet.

- Each client gets a separate Sheet and Drive folder, created automatically by
`install.html` with one Google consent click.
- The Sheet is shared (writer) with the relay account.
- n8n builds a **per-Sheet signed URL**:
  `?sheet=<sheet id>&sig=<HMAC-SHA256(sheet id, master key)>`.
- The signature only works for that one Sheet, so a client cannot write to
  another client's Sheet even if they copy their own URL.
- The master key is stored in the Apps Script **Script properties** and in
  n8n Config Variables. It is never committed to the repository and never sent
  to the browser.

## One-time deployment (seller only)

1. Open <https://script.google.com> → **New project**.
2. Delete the sample code and paste the full contents of `relay/Code.gs`.
3. Generate a long random key once, for example:

   ```powershell
   -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })
   ```

4. In the Apps Script editor open **Project Settings → Script properties** and
   add:

   | Property | Value |
   | --- | --- |
   | `RELAY_MASTER_KEY` | the random key from step 3 |

5. **Deploy → New deployment → Select type: Web app**:
   - Description: `Salon Sheet Relay`
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Click **Deploy**, then **Authorize access** and press **Allow** once.
7. Copy the **Web app URL** (it ends with `/exec`).
8. In **n8n → the installer workflow → Config Variables**, set:
   - `google_relay_url` = the `/exec` URL
   - `google_relay_key` = the same key from step 3

   These two values stay in n8n and are **never** committed. n8n computes the
   per-Sheet signature server-side and saves the signed URL into the new
   project's `settings`.
9. In `install.html`, set only the relay account address:

   ```js
   const GOOGLE_RELAY_EMAIL = "the Google account that deployed the relay";
   ```

   It is the address shown under the Apps Script account (the same one
   `whoami` returns). It lets `install.html` share the new Sheet immediately,
   without reading an Apps Script response from the browser (which some
   browsers block with CORS). The address is public metadata, not a secret.

10. Commit and publish `install.html`.

> **Updating an existing deployment:** paste the new `Code.gs`, keep the same
> `RELAY_MASTER_KEY` script property, then **Deploy → Manage deployments →
> Edit → New version → Deploy**. The `/exec` URL stays the same.

## Verify

Open this URL in a browser:

```
https://script.google.com/macros/s/.../exec
```

It must return:

```json
{"ok":true,"service":"salon-sheet-relay"}
```

Then check the relay account address (admin action, master key required):

```powershell
$body = '{"action":"whoami"}'
Invoke-RestMethod -Method Post -ContentType 'text/plain' `
  -Body $body `
  -Uri 'https://script.google.com/macros/s/.../exec?key=THE_MASTER_KEY'
```

It returns `{ "ok": true, "email": "..." }`. Use that address as
`GOOGLE_RELAY_EMAIL` in `install.html`; it is public account metadata, not a
password or a secret.

To test a signed write, use the signature that n8n computed for a Sheet:

```
POST .../exec?sheet=<sheet id>&sig=<signature>
{"kind":"test","ok":true,"message":"signed write"}
```

## Security notes

- The master key is **not** in `relay/Code.gs`; it lives in Script properties
  and n8n Config Variables. The repository contains only documentation.
- A signed URL is scoped to one Sheet. Changing `sheet=` invalidates the
  signature, so clients cannot reach each other's Sheets.
- The relay can only write to Sheets that were explicitly shared with its
  Google account.
- The relay account is still an editor on every client Sheet. That is the
  price of one shared deployment. For complete separation, deploy a separate
  relay under each client's own Google account (or remove the relay account
  from the Sheet and accept that automatic Sheet backups stop).
- Re-deploying (`Deploy → Manage deployments → Edit → New version`) is needed
  after changing the script. The `/exec` URL stays the same.
