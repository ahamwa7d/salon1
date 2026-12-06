# Salon Sheet Relay

The product uses **one shared Apps Script Web App** (`relay/Code.gs`) deployed
once in the seller's Google account. `install.html` creates the client's Sheet
inside the client's own Google account, shares that one Sheet with the relay
account, and writes a test row through the relay before marking Google ready.

| File | Used by | Google access |
| --- | --- | --- |
| `relay/Code.gs` | **Default:** the shared Web App for every install | The relay account is an editor on each client's backup Sheet only. |
| `relay/ClientRelay.gs` | Legacy/manual per-client relay (not used by `install.html` anymore) | None. Kept for old installs. |

## What `install.html` does

With the client's short-lived Google token it:

1. Creates the salon's Google Sheet with three tabs: `Bookings`, `Expenses`
   and `Connection test`.
2. Creates a Drive folder for branding and writes the tab headers.
3. Shares **only that Sheet** with `GOOGLE_RELAY_EMAIL` using
   `permissions.create` (`role: writer`). The relay account gets no access to
   any other file.
4. Sends `POST /exec?sheet=<SHEET_ID>&key=<RELAY_MASTER_KEY>` with
   `{"kind":"test", ...}`. The relay appends a row to `Connection test`.
5. Marks Google as **تم الربط ✓** only after the row is written.

The browser does **not** call `script.googleapis.com`, does not create an Apps
Script project, and does not need the Apps Script API. The only Google Cloud
APIs required are **Google Sheets API** and **Google Drive API**.

## One-time relay deployment (seller)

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

## Fill the installer

At the top of `install.html`:

```js
const GOOGLE_RELAY_URL = "https://script.google.com/macros/s/.../exec";
const GOOGLE_RELAY_KEY = "the RELAY_MASTER_KEY value";
const GOOGLE_RELAY_EMAIL = "the Google address that owns the relay";
```

`GOOGLE_RELAY_EMAIL` is the account shown when you open the script project. It
must be able to receive the Sheet share. Use the exact same key as
`RELAY_MASTER_KEY`; a mismatch is reported as `unauthorized`.

> `install.html` is a public page. If the repository is public, do not commit a
> real master key. Deploy the page privately, or use a separate install page
> whose key you rotate after onboarding.

## n8n

In **n8n → the installer workflow → Config Variables**, set:

- `google_relay_url` = the same `/exec` URL
- `google_relay_key` = the same `RELAY_MASTER_KEY`

n8n receives the browser's relay URL/key, but it does **not** store the master
key in the client's database. It computes a per-Sheet signature:

```
?sheet=<sheet id>&sig=<HMAC-SHA256(sheet id, master key)>
```

and saves that URL as `google_sheet_url` in the client's Supabase settings. A
signature only works for that one Sheet, so one client cannot write to another
client's Sheet.

## Verify the relay

Open the `/exec` URL in a browser. It must return:

```json
{"ok":true,"service":"salon-sheet-relay"}
```

Check the relay account address (master key required):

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

To test the installer path (master key, no signature):

```
POST .../exec?sheet=<sheet id>&key=<RELAY_MASTER_KEY>
{"kind":"test","ok":true,"message":"installer test"}
```

## Security notes

- The master key stays in Apps Script Script Properties, n8n Config Variables
  and the private installer page. It is never written into the client's site.
- The relay account is an **editor on the backup Sheet only**. The privacy and
  terms pages disclose this and explain how to remove the share at any time.
- The deployed `google_sheet_url` uses a per-Sheet HMAC signature, not the
  master key.
- Updating the relay (`Deploy → Manage deployments → Edit → New version`) keeps
  the same `/exec` URL. After changing `Code.gs`, redeploy and re-run one test.
