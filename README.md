# Trial Dossier

Trial Dossier is a personal agent that keeps a record of free trials and assembles a dated evidence dossier when a subscription charge arrives. It runs on a [Fly.io Sprite](https://fly.io/sprites/) and reads mail through a Sprites connector, so the mailbox credential stays in the connector gateway and never enters the machine.

The agent watches a mailbox for trial confirmations, ending notices, receipts and cancellation messages. It keeps a ledger of trials and their end dates, reminds the account holder before a trial converts into a paid subscription, and opens a case when a receipt arrives. For each case it walks the merchant's publicly reachable cancellation path in a fresh browser profile and writes a dossier that brings the messages, the screenshots, the page sources and a screen recording together, with a SHA-256 digest for every file.

A case can also be archived to Box, summarised and compared with earlier cases through Pinecone, supplemented with a transcribed voice note through Deepgram, and its actions unlocked by signing in with WorkOS AuthKit. Each of these is an optional connector; the agent works without any of them.

## The web interface

The application is live at [trial-dossier-cavx7.sprites.app](https://trial-dossier-cavx7.sprites.app). The interface is served by the same Express process that runs on the Sprite, with no front-end build step and no external requests: the fonts are self-hosted and the stylesheet, progressive-enhancement script and icons are served from the Sprite itself.

The overview opens with the product in one screen: the promise, the latest recorded case as a live record card, and figures taken from the database behind it. Below that sit the watchlist, the trial ledger, the case list, and sections that explain how the agent works, the principles it keeps and the optional connections a deployment can add.

![The Trial Dossier overview with the latest recorded case](docs/screenshots/overview.jpg)

A case page is the full dossier. A dark masthead carries the merchant, the charge and the seal. The summary sets what the sign-up message stated beside what the public walkthrough observed. The timeline lists the messages and agent records in order. The public cancellation path shows each recorded page in a browser frame, the published cancellation steps are reproduced with their source address, and the evidence manifest lists every file with its SHA-256 digest and the result of the integrity check performed when the page was opened.

![A case page with the walkthrough and the record card](docs/screenshots/walkthrough.jpg)

![The evidence manifest with verified SHA-256 digests](docs/screenshots/evidence.jpg)

The Method page describes the procedure in full, the System page shows how the deployment is wired, and the printable dossier at `/cases/<id>/dossier` uses the same stylesheet with print rules so that the generated PDF keeps its cover, sections and manifest tables. The interface follows the system colour scheme, works without JavaScript for reading, and keeps its controls reachable by keyboard.

![The Method page](docs/screenshots/method.jpg)

## What the agent does

1. **Reads the mailbox through a connector.** On a Sprite, requests to AgentMail pass through the connector gateway (`http://sprite.internal/v1/gateway/agentmail/<connection-id>/...`). The gateway adds the API key upstream; the Sprite sends no `Authorization` header.
2. **Reads each message.** Messages are classified as a trial sign-up, a trial ending notice, a receipt or charge, a cancellation confirmation, a cancellation request, or other correspondence. The analysis extracts the merchant, amounts, dates, the sentences that state the terms, and the links that may lead to subscription settings. Forwarded messages are read for the original sender, subject and date (Gmail, Apple Mail and Outlook formats).
3. **Keeps the ledger.** A sign-up message creates a trial with its end date, amount and plan. A later message that states a different end date updates the entry. When a trial is within two days of ending, a reminder is recorded once.
4. **Opens a case.** A receipt opens a case, links the relevant messages to it, and chooses a starting address for the walkthrough: a cancellation or account link in the receipt or the sign-up message when one is on the merchant's site, otherwise the merchant's website.
5. **Walks the public path.** The walkthrough opens the starting address in an empty browser profile and follows links on the merchant's own site that relate to cancelling, billing or account settings. It records every page it visits. It stops when it reaches a sign-in page, an automated-access check, a visible cancellation button, published cancellation instructions, or the step and time limits.
6. **Writes the dossier.** Each screenshot, page source and the screen recording is hashed with SHA-256 at the moment it is written. A manifest lists every file with its size, capture time and digest. The dossier is available as a web page and as a PDF, and the digests are checked again each time a case is opened.
7. **Uses the connected partner services.** When a partner connector is configured, the agent runs its step automatically after a walkthrough is recorded: the evidence set is archived to a Box folder, an embedded summary of the case is stored in the Pinecone index and compared with earlier records, and a voice note from the account holder can be transcribed with Deepgram and added to the record. WorkOS AuthKit signs the owner in to unlock the actions.

## What the agent never does

- It does not sign in to any account, store passwords, or reuse cookies from the account holder's browser.
- It does not submit forms, activate cancellation controls, make payments, or change anything on the merchant's website.
- It does not contact the merchant, a card issuer or any other party.
- It does not claim that a cancellation was attempted on an earlier date. The record shows only what the messages say and what the walkthrough observed on the day it ran.
- It does not give legal advice or promise that a charge can be reversed.

## The deployment on a Sprite

The service is designed around one Sprite named `trial-dossier` in the `cryptfrani` organisation:

| Piece | Setting |
| --- | --- |
| Sprite | `trial-dossier` (Sprites 2, Ubuntu 26.04, Node 26) |
| Public URL | `https://trial-dossier-cavx7.sprites.app` with `--url-auth public` |
| Mailbox | AgentMail connector (API key), connection id `zZIMIq8ffr4p2xdcSFTrMg` |
| Gateway URL | `http://sprite.internal/v1/gateway/agentmail/zZIMIq8ffr4p2xdcSFTrMg` |
| Connector policy | `name_prefix: "trial-dossier"`, allowed paths `/v0/inboxes*` and `/inboxes*`; everything else is denied |
| Inbox | `trial-dossier@agentmail.to` |
| Web service | `sprite-env services create trial-dossier ... --http-port 8080` |
| Schedule | Sprite automation `mailbox-check`, `*/15 * * * *` UTC, runs `node src/cli.js tick` |
| Data | `/home/sprite/trial-dossier/var` (SQLite database and recorded files) |
| Partner connectors (optional) | Box (OAuth), Pinecone (API key), Deepgram (API key), each reached through its gateway; WorkOS AuthKit for owner sign-in |

Each partner connector is optional and independent. A connector is added in the Fly.io dashboard (organization → Sprites → Connectors), where its access policy and credential are configured; the rollout then sets the matching gateway variable in the deployment environment:

| Partner | Gateway variable | What the agent does with it |
| --- | --- | --- |
| Box | `BOX_GATEWAY_URL` | Creates a `Trial Dossier` folder and a case subfolder, then uploads the dossier PDF, manifest, screenshots, page sources, recording and voice notes through `upload/files/content` (multipart with `attributes` before `file`). |
| Pinecone | `PINECONE_GATEWAY_URL` | Creates a serverless index on first use, embeds a case summary with `POST /embed` (`multilingual-e5-large`), upserts it with `POST /indexes/<name>/vectors/upsert`, and queries the closest earlier records with `POST /indexes/<name>/query`. |
| Deepgram | `DEEPGRAM_GATEWAY_URL` | Transcribes voice notes with `POST /v1/listen` (`nova-3`) and can synthesise a demonstration note with `POST /v1/speak` (`aura-asteria-en`). |
| WorkOS | `WORKOS_CLIENT_ID`, `WORKOS_REDIRECT_URI` (optional `WORKOS_GATEWAY_URL`) | Runs the AuthKit authorization-code flow with PKCE and issues an owner session cookie that unlocks the actions. |

### Steps used to deploy

```sh
# 1. Copy the application into the Sprite from a clean staging directory
#    (node_modules and var are not part of the copy).
rsync -a --exclude node_modules --exclude var --exclude .git ./ /tmp/trial-dossier-stage/
fly sprites file push -r -s trial-dossier /tmp/trial-dossier-stage/ /home/sprite/trial-dossier/

# 2. Install dependencies and the browser used for walkthroughs and PDFs.
fly sprites exec -s trial-dossier -- sh -lc 'cd /home/sprite/trial-dossier && npm ci --omit=dev'
fly sprites exec -s trial-dossier -- sh -lc 'cd /home/sprite/trial-dossier && npx playwright install --with-deps chromium'

# 3. Write the deployment environment file (see .env.example) and register the web service.
#    Node is installed under mise on this image; use its full path.
fly sprites exec -s trial-dossier -- sh -lc 'cd /home/sprite/trial-dossier && cat > .env <<EOF
PORT=8080
PUBLIC_URL=https://trial-dossier-cavx7.sprites.app
DATA_DIR=/home/sprite/trial-dossier/var
NODE_ENV=production
ACTION_KEY=<owner action key>
AGENTMAIL_GATEWAY_URL=http://sprite.internal/v1/gateway/agentmail/zZIMIq8ffr4p2xdcSFTrMg
AGENTMAIL_INBOX_ID=trial-dossier@agentmail.to
MAILBOX_ADDRESS=trial-dossier@agentmail.to
TICK_SCHEDULE=Every 15 minutes (UTC)
EOF'
fly sprites exec -s trial-dossier -- sprite-env services create trial-dossier \
  --http-port 8080 --dir /home/sprite/trial-dossier --restart always -- \
  /usr/local/share/mise/installs/node/26.10.0/bin/node --env-file=.env src/server.js

# 4. Make the URL public and schedule the mailbox check. The command must load
#    the environment file itself, because automation processes start without it.
fly sprites config update -s trial-dossier --url-auth public
fly sprites automations create -s trial-dossier mailbox-check --cron '*/15 * * * *' --timeout 5m --after sleep_if_woken --exec -- \
  sh -c 'cd /home/sprite/trial-dossier && exec /usr/local/share/mise/installs/node/26.10.0/bin/node --env-file=.env src/cli.js tick'
```

The connector is created with the Sprites API and a restricted policy:

```sh
curl -X POST https://api.sprites.dev/v1/oauth/connections/api_key \
  -H "Authorization: Bearer $FLY_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"provider":"agentmail","api_key":"<AgentMail API key>","access_policy":{"allow_all":false,"name_prefix":"trial-dossier","allowed_endpoints":["/v0/inboxes*","/inboxes*"]}}'
```

## How messages are read

The message analysis in `src/mail/` is deterministic and works without a language model:

- `text.js` converts HTML bodies to text, decodes entities and extracts links.
- `forward.js` recognizes forwarded blocks and reply quoting, and normalizes an AgentMail message into one shape.
- `classify.js` scores five categories, extracts amounts (symbol or code), trial lengths, trial end dates stated in sentences or calculated from the trial length, the merchant name and domain (including freemail senders and payment processors), the sentences that state terms, and a ranking of links that may lead to subscription settings.

Anything the analysis is unsure about falls back to `other`, and every value taken from a message is stored with the sentence it came from so that a reader can check the reading against the original message.

## What a case contains

```
var/
  dossier.sqlite
  cases/<case id>/
    capture-<UTC timestamp>/
      step-01.png        visible page at step 1
      step-01.html       page source at step 1
      step-02.png ...
      recording.webm     the whole walkthrough
      manifest.json      files, sizes, capture times, SHA-256 digests, method
    statements/
      statement-01.wav   a voice note and its transcript
    dossier/
      dossier-TD-0001.pdf
```

Every file is stored as an evidence row with its SHA-256 digest. Opening a case recalculates the digest of every file and reports anything that changed or went missing; `node src/cli.js verify` performs the same check for the whole deployment.

A case page also shows the Box archive (folder path, file count, time), the voice statements with their transcripts and audio files, and the related records returned by Pinecone, each with its similarity score and a link when the related case is held locally.

## The demonstration dataset

`fixtures/mail/` holds three messages from a fictional merchant, Paperkite: a welcome message for a 14-day trial, an ending notice, and a receipt. The application also serves a small demonstration website at `/demo/paperkite/` (home, pricing, help centre, a cancellation article and a sign-in page). Loading the dataset through the same pipeline that mailbox messages take creates a trial and a case whose walkthrough runs end to end against that website:

```sh
node src/cli.js load-demo        # messages and case
node src/cli.js capture TD-0001  # walkthrough and dossier PDF
```

Demonstration records are labelled as such in the interface, in the dossier and in the database (`origin = 'demo'`).

## Running locally

```sh
npm install
npx playwright install chromium
cp .env.example .env             # set ACTION_KEY (any private string)
npm run demo:load
npm start                        # http://localhost:8080
npm run tick                     # one scheduled check, runnable at any time
npm test                         # unit, ledger, capture, web and end-to-end tests
```

To open the action buttons in the browser, visit `http://localhost:8080/?key=<ACTION_KEY>` once; this sets an HttpOnly cookie. The same key can be sent as an `X-Action-Key` header for scripted use. Reading every page needs no key.

Operator commands:

```sh
node src/cli.js capture TD-0001            # run the walkthrough for a case
node src/cli.js dossier TD-0001            # build the PDF dossier
node src/cli.js archive TD-0001            # archive the evidence set to Box
node src/cli.js memory TD-0001             # add the case to Pinecone memory and list related records
node src/cli.js voice-note TD-0001 --say "I cancelled the plan on the 28th of December."
node src/cli.js voice-note TD-0001 --file ./note.webm
node src/cli.js partners                   # show which partner connectors are configured
```

### Configuration

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port of the web service (default `8080`). |
| `PUBLIC_URL` | Public base URL used in links and in the demonstration dataset. |
| `DATA_DIR` | Directory for the SQLite database and recorded files (default `./var`). |
| `ACTION_KEY` | Key required for actions: checking the mailbox, running a walkthrough, archiving, adding a voice note, rebuilding a dossier. |
| `SESSION_SECRET` | Secret used to sign WorkOS owner session cookies; falls back to the action key. |
| `AGENTMAIL_GATEWAY_URL` | Sprites connector gateway base URL for AgentMail. No API key is needed in the environment. |
| `AGENTMAIL_INBOX_ID` | Inbox to read; when empty, the first inbox of the account is used. |
| `MAILBOX_ADDRESS` | Address shown in the interface as the place to forward messages. |
| `AGENTMAIL_API_BASE`, `AGENTMAIL_API_KEY` | Direct AgentMail API access for local development. |
| `BOX_GATEWAY_URL`, `BOX_FOLDER_NAME`, `BOX_AUTO_ARCHIVE` | Box connector gateway; root folder name (default `Trial Dossier`); archive automatically after a capture (default `true`). |
| `PINECONE_GATEWAY_URL`, `PINECONE_INDEX_NAME`, `PINECONE_NAMESPACE`, `PINECONE_EMBED_MODEL`, `PINECONE_DIMENSION`, `PINECONE_CLOUD`, `PINECONE_REGION`, `PINECONE_AUTO_INDEX` | Pinecone connector gateway and index settings (defaults: `trial-dossier`, `cases`, `multilingual-e5-large`, `1024`, `aws`, `us-east-1`, automatic indexing on). |
| `DEEPGRAM_GATEWAY_URL`, `DEEPGRAM_LISTEN_MODEL`, `DEEPGRAM_SPEAK_MODEL` | Deepgram connector gateway; transcription model (default `nova-3`) and speech model (default `aura-asteria-en`). |
| `WORKOS_CLIENT_ID`, `WORKOS_REDIRECT_URI`, `WORKOS_API_BASE`, `WORKOS_GATEWAY_URL` | WorkOS AuthKit application settings. The gateway variable is optional and routes the code exchange through a Custom API connector for `api.workos.com`. |
| `CAPTURE_ENABLED`, `CAPTURE_MAX_STEPS`, `CAPTURE_BUDGET_MS`, `CAPTURE_CHROMIUM_PATH` | Walkthrough limits and browser path. |
| `AUTO_CAPTURE` | Run a walkthrough automatically when a case opens (default `true`). |
| `DEMO_SITE_ENABLED` | Serve the demonstration website at `/demo/paperkite/` (default `true`). |
| `IN_PROCESS_TICK_MS` | Run the scheduled check inside the web process on this interval; `0` disables it. |
| `TICK_SCHEDULE` | Text shown on the System page describing the Sprite automation schedule. |

## Tests

`npm test` runs the suite with Node's built-in test runner:

- `test/classify.test.js` — text, forward and attachment-free parsing; categories; amounts; dates; trial lengths; promises; link ranking; merchant recovery.
- `test/ledger.test.js` — trial lifecycle, duplicate delivery, reminders, cancellation confirmations, repeated receipts, target selection.
- `test/capture.test.js` — the walkthrough engine against a local fixture site: instructions, sign-in wall, visible cancellation button, automated-access check, missing page, the manifest and every digest.
- `test/web.test.js` — pages, references, action-key protection, cookie flow, the capture API, dossier HTML and PDF, and tamper detection.
- `test/e2e.test.js` — a stand-in AgentMail gateway that asserts no credentials leave the Sprite, mailbox sync, idempotent re-reads, the scheduled tick with capture and PDF, and a final integrity check.
- `test/partners-box.test.js` — a stand-in Box gateway: folder creation and reuse, multipart uploads with `attributes` first, credential-free requests, failure handling, the archive as shown on the case page and in the dossier.
- `test/partners-pinecone.test.js` — a stand-in Pinecone gateway: index creation, embedding, upsert, vector query, related records on the case page, dimension mismatch handling.
- `test/partners-deepgram.test.js` — a stand-in Deepgram gateway: speech synthesis, transcription, the stored audio file and transcript, the dossier and manifest entries.
- `test/partners-workos.test.js` — the AuthKit PKCE flow against a stand-in token endpoint: authorize URL, code exchange, owner session cookie, tamper and replay checks, sign-out.

The capture, web and partner tests start headless Chromium or local fixture servers, so allow about thirty seconds for the suite.

## Repository layout

```
src/
  config.js, db.js, util.js
  server.js              web service entry point
  cli.js                 tick, sync, capture, dossier, archive, memory, voice-note, load-demo, verify, key, status
  mail/                  text, forward and classification analysis
  domain/                ledger, reminders, mailbox sync, tick, demonstration loader
  capture/               page inspection rules, walkthrough engine, persistence
  dossier/               case model, dossier text, PDF generation
  partners/              Box archival, Pinecone memory, Deepgram voice, WorkOS sign-in, gateway HTTP client
  web/                   Express routes, authentication, data queries, views
public/                  stylesheet, fonts (self-hosted), progressive enhancement script, favicon
fixtures/mail/           demonstration messages
test/                    automated tests
```

## Limits

- A walkthrough without an account sees only public pages. A cancellation flow that lives entirely behind a sign-in is recorded up to the sign-in page and no further.
- Websites change; the record covers the pages as they appeared on the date stated in the dossier.
- Message analysis is heuristic. The quoted sentence is always kept beside every extracted amount, date and term.
- A voice note is the account holder's own statement, stored with its audio file and a hash. A transcript comes from the transcription service and is marked as such.
- The dossier is a factual record prepared from the account holder's messages and a public website. It is not legal advice.

---

The interface uses the self-hosted typefaces Newsreader, Instrument Sans and IBM Plex Mono (SIL Open Font License).
