#!/usr/bin/env node
import fs from 'node:fs';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { resolveActionKey } from './web/auth.js';
import { mailboxStatus, syncMailbox } from './domain/sync.js';
import { runTick } from './domain/tick.js';
import { performCapture, runPendingCaptures } from './capture/service.js';
import { generateDossierPdf } from './dossier/pdf.js';
import { verifyAllEvidence } from './dossier/model.js';
import { loadDemo } from './domain/demo.js';
import { archiveCaseToBox } from './partners/box.js';
import { indexCaseInMemory, findRelatedInMemory } from './partners/pinecone.js';
import { addVoiceStatement, createDemoVoiceStatement } from './partners/deepgram.js';
import { runAfterCapturePartners, partnerStatus } from './partners/hooks.js';

const USAGE = `Trial Dossier command line

  node src/cli.js tick             Read new mail, update the ledger, run pending walkthroughs
  node src/cli.js sync             Read new mail and update the ledger only
  node src/cli.js capture <case>   Run a walkthrough for a case (id or reference like TD-0001)
  node src/cli.js dossier <case>   Build the PDF dossier for a case
  node src/cli.js archive <case>   Archive the evidence set of a case to Box
  node src/cli.js memory <case>    Add a case to Pinecone memory and list related records
  node src/cli.js voice-note <case> --say "text" | --file <path> [--mime <type>] [--transcript "text"]
  node src/cli.js partners         Show which partner connectors are configured
  node src/cli.js load-demo        Load the demonstration messages and create the demonstration case
  node src/cli.js verify           Check every recorded file against its SHA-256 digest
  node src/cli.js key              Print the action key for this deployment
  node src/cli.js status           Print counts and mailbox connection state

Options:
  --public-url <url>               Base URL used by load-demo (defaults to PUBLIC_URL)
`;

function guessAudioMime(file) {
  const extension = String(file).toLowerCase().split('.').pop();
  return ({
    wav: 'audio/wav', webm: 'audio/webm', mp3: 'audio/mpeg', ogg: 'audio/ogg',
    m4a: 'audio/mp4', mp4: 'audio/mp4', flac: 'audio/flac', aac: 'audio/aac',
  })[extension] || 'application/octet-stream';
}

const config = loadConfig();
const db = openDb(config.dataDir);
const ctx = { db, config };
const baseUrl = `http://127.0.0.1:${config.port}`;

function findCase(idOrRef) {
  if (!idOrRef) return null;
  return db.prepare('SELECT * FROM cases WHERE id = ? OR upper(ref) = upper(?)').get(idOrRef, idOrRef) || null;
}

function optionValue(args, name) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : null;
}

const [command = 'help', ...args] = process.argv.slice(2);
const log = (line) => console.error(line);

try {
  switch (command) {
    case 'tick': {
      const result = await runTick(ctx, { baseUrl, log });
      console.log(JSON.stringify({
        at: result.at,
        sync: {
          ok: result.sync.ok,
          checked: result.sync.checked ?? 0,
          ingested: result.sync.ingested ?? 0,
          cases: result.sync.caseIds ? result.sync.caseIds.length : 0,
          reminders: result.sync.reminders ?? 0,
          message: result.sync.ok ? undefined : (result.sync.message || result.sync.reason),
        },
        captures: result.captures,
        pdfs: result.pdfs,
      }, null, 2));
      break;
    }

    case 'sync': {
      const result = await syncMailbox(ctx, { now: new Date(), log });
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
      break;
    }

    case 'capture': {
      const caseRow = findCase(args[0]);
      if (!caseRow) {
        console.error('Usage: node src/cli.js capture <case id or reference>');
        process.exitCode = 1;
        break;
      }
      const result = await performCapture(ctx, caseRow.id, { log });
      if (result.ok) {
        try {
          const pdf = await generateDossierPdf(ctx, caseRow.id, { baseUrl });
          result.dossier = { filename: pdf.filename, sha256: pdf.sha256, bytes: pdf.bytes };
        } catch (error) {
          result.dossier = { error: `The dossier PDF was not built: ${error.message}` };
        }
        try {
          result.partners = await runAfterCapturePartners(ctx, caseRow.id, { baseUrl, log });
        } catch (error) {
          result.partners = { error: String(error?.message || error) };
        }
      }
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
      break;
    }

    case 'archive': {
      const caseRow = findCase(args[0]);
      if (!caseRow) {
        console.error('Usage: node src/cli.js archive <case id or reference>');
        process.exitCode = 1;
        break;
      }
      const result = await archiveCaseToBox(ctx, caseRow.id, { baseUrl, log });
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
      break;
    }

    case 'memory': {
      const caseRow = findCase(args[0]);
      if (!caseRow) {
        console.error('Usage: node src/cli.js memory <case id or reference>');
        process.exitCode = 1;
        break;
      }
      const indexed = await indexCaseInMemory(ctx, caseRow.id, { log });
      const related = indexed.ok ? await findRelatedInMemory(ctx, caseRow.id, { log }) : null;
      console.log(JSON.stringify({ indexed, related }, null, 2));
      if (!indexed.ok) process.exitCode = 1;
      break;
    }

    case 'voice-note': {
      const caseRow = findCase(args[0]);
      if (!caseRow) {
        console.error('Usage: node src/cli.js voice-note <case> --say "text" | --file <path> [--mime <type>] [--transcript "text"]');
        process.exitCode = 1;
        break;
      }
      const say = optionValue(args, '--say');
      const file = optionValue(args, '--file');
      const mime = optionValue(args, '--mime');
      const transcript = optionValue(args, '--transcript');
      let result;
      if (say) {
        result = await createDemoVoiceStatement(ctx, caseRow.id, { text: say });
      } else if (file) {
        try {
          const audio = fs.readFileSync(file);
          result = await addVoiceStatement(ctx, caseRow.id, {
            audio, mime: mime || guessAudioMime(file), transcript: transcript || null, source: 'upload',
          });
        } catch (error) {
          result = { ok: false, error: 'file_error', message: String(error?.message || error) };
        }
      } else {
        console.error('Provide --say "text" for a synthesised demonstration note, or --file <path> for a recording.');
        process.exitCode = 1;
        break;
      }
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
      break;
    }

    case 'partners': {
      console.log(JSON.stringify(partnerStatus(config).map((partner) => ({
        key: partner.key, name: partner.name, configured: partner.configured, env: partner.env,
      })), null, 2));
      break;
    }

    case 'capture-pending': {
      const results = await runPendingCaptures(ctx, { log });
      console.log(JSON.stringify(results, null, 2));
      break;
    }

    case 'dossier': {
      const caseRow = findCase(args[0]);
      if (!caseRow) {
        console.error('Usage: node src/cli.js dossier <case id or reference>');
        process.exitCode = 1;
        break;
      }
      const pdf = await generateDossierPdf(ctx, caseRow.id, { baseUrl });
      console.log(JSON.stringify({ caseId: caseRow.id, ref: caseRow.ref, ...pdf }, null, 2));
      break;
    }

    case 'load-demo': {
      const result = loadDemo(ctx, { publicUrl: optionValue(args, '--public-url') });
      console.log(JSON.stringify(result, null, 2));
      break;
    }

    case 'verify': {
      const summary = verifyAllEvidence(ctx);
      console.log(JSON.stringify(summary, null, 2));
      if (summary.problems.length) process.exitCode = 1;
      break;
    }

    case 'key': {
      console.log(resolveActionKey(ctx));
      break;
    }

    case 'status': {
      const counts = {
        trials: db.prepare('SELECT COUNT(*) AS c FROM trials').get().c,
        cases: db.prepare('SELECT COUNT(*) AS c FROM cases').get().c,
        messages: db.prepare('SELECT COUNT(*) AS c FROM mail_messages').get().c,
        evidence: db.prepare('SELECT COUNT(*) AS c FROM evidence').get().c,
      };
      console.log(JSON.stringify({
        counts,
        mailbox: mailboxStatus(db, config),
        actionKeySource: config.actionKey ? 'ACTION_KEY environment variable' : 'generated key in the database',
        dataDir: config.dataDir,
      }, null, 2));
      break;
    }

    case 'help':
    case '--help':
    case '-h': {
      console.log(USAGE);
      break;
    }

    default: {
      console.error(`Unknown command: ${command}\n`);
      console.error(USAGE);
      process.exitCode = 1;
    }
  }
} finally {
  try {
    db.close();
  } catch {
    /* already closed */
  }
}
