# Salon Sheet Relays

This repository carries two Apps Script relays:

| File | Used by | Seller access to the Sheet |
| --- | --- | --- |
| `relay/ClientRelay.gs` | **Default:** created automatically inside the customer's own Google account by `install.html` | **None.** The Sheet is never shared with the seller. |
| `relay/Code.gs` | Optional shared fallback for manual/legacy installs | The seller's relay account is an editor on each Sheet. |

The one-click product uses the per-client relay. The shared relay is no longer
required and is kept only for manual installs or recovery.

## Per-client relay (default, automatic)

`install.html` does all of this with the customer's short-lived Google token:

1. Creates the salon's Google Sheet and Drive folder.
2. Creates an Apps Script project **inside the customer's own Google account**,
   bound to that Sheet.
3. Uploads `relay/ClientRelay.gs` after replacing:
   - `__SHEET_ID__` — the new Sheet id;
   - `__CLIENT_KEY__` — a random 32-byte key generated in the browser;
   - `__INSTALLER_ORIGIN__` — the installer origin used for the success message.
4. Creates a version and deploys it as a web app:
   - Execute as: **User deploying the script** (`USER_DEPLOYING`);
   - Who has access: **Anyone, even anonymous** (`ANYONE_ANONYMOUS`).
5. Opens Google's one-time script authorisation page. The customer presses
   **Allow** once. The popup then reports success to `install.html`.
6. Sends the resulting `/exec` URL and key to n8n. n8n saves
   `google_sheet_url = https://script.google.com/macros/s/<deployment>/exec?key=<key>`
   in the customer's own Supabase project.

The customer does **not** open the Apps Script editor, copy code or deploy
anything. The only extra interaction is the second Google **Allow** prompt for
the script itself.

There is no seller relay account on the Sheet, so there is nothing for the
seller to revoke after activation. The seller never receives the Sheet id
alone, the per-client key, the Google access token, the client's Supabase
`service_role` key or the admin password.

### Required Google Cloud setup (seller, once)

The browser calls the Apps Script API directly, so the OAuth client must be
allowed to use it:

1. Enable **Google Drive API**, **Google Sheets API** and **Apps Script API** in
   the Google Cloud project that owns `GOOGLE_CLIENT_ID`.
2. Add the installer origin (for example `https://salon.awj-bh.com`) to
   **Authorised JavaScript origins**.
3. Add these scopes to the OAuth consent screen:
   - `https://www.googleapis.com/auth/drive.file`
   - `https://www.googleapis.com/auth/spreadsheets`
   - `https://www.googleapis.com/auth/script.projects`
   - `https://www.googleapis.com/auth/script.deployments`
4. Publish the consent screen to **Production**. Google may require
   verification for the Apps Script scopes. While the app is in **Testing**,
   only listed test users can install.

If the customer's Google Workspace blocks anonymous web apps or Apps Script,
the install stops with a clear error instead of silently falling back to the
shared relay.

## Optional shared relay (`Code.gs`)

Use this only for a manual install or a legacy client. It is a single Apps
Script Web App that writes each client's bookings and expenses into that
client's **own** Sheet, which must be shared with the relay account.

- n8n builds a **per-Sheet signed URL**:
  `?sheet=<sheet id>&sig=<HMAC-SHA256(sheet id, master key)>`.
- A signature only works for that one Sheet, so one client cannot write to
  another client's Sheet.
- The master key lives in Apps Script **Script properties** and in n8n Config
  Variables. It is never committed and never sent to the browser.

### One-time deployment

1. Open <https://script.google.com> → **New project**.
2. Delete the sample code and paste the full contents of `relay/Code.gs`.
3. Generate a long random key once, for example:

   ```powershell
   -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })
   ```

4. In **Project Settings → Script properties** add:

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

   These values stay in n8n and are never committed. n8n uses this relay only
   when the browser does not send a per-client relay URL.

9. For a manual install, share the client's Sheet with the relay account as
   **Editor**.

### Verify the shared relay

Open the `/exec` URL in a browser. It must return:

```json
{"ok":true,"service":"salon-sheet-relay"}
```

Then check the relay account address (master key required):

```powershell
$body = '{"action":"whoami"}'
Invoke-RestMethod -Method Post -ContentType 'text/plain' `
  -Body $body `
  -Uri 'https://script.google.com/macros/s/.../exec?key=THE_MASTER_KEY'
```

To test a signed write, use the signature that n8n computed for a Sheet:

```
POST .../exec?sheet=<sheet id>&sig=<signature>
{"kind":"test","ok":true,"message":"signed write"}
```

## Security notes

- The per-client key is a capability, not the seller's master key. It only
  opens the Sheet that is hard-coded in that client's own relay.
- The per-client Sheet is never shared with the seller's Google account.
- The shared fallback still makes the relay account an editor on every Sheet
  that uses it. That is why it is no longer the default.
- Updating a deployment (`Deploy → Manage deployments → Edit → New version`)
  keeps the same `/exec` URL. For per-client relays, the installer creates a
  new project instead; a failed partial install is deleted automatically.
