#!/usr/bin/env node
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { resolveActionKey } from './web/auth.js';
import { mailboxStatus, syncMailbox } from './domain/sync.js';
import { runTick } from './domain/tick.js';
import { performCapture, runPendingCaptures } from './capture/service.js';
import { generateDossierPdf } from './dossier/pdf.js';
import { verifyAllEvidence } from './dossier/model.js';
import { loadDemo } from './domain/demo.js';

const USAGE = `Trial Dossier command line

  node src/cli.js tick             Read new mail, update the ledger, run pending walkthroughs
  node src/cli.js sync             Read new mail and update the ledger only
  node src/cli.js capture <case>   Run a walkthrough for a case (id or reference like TD-0001)
  node src/cli.js dossier <case>   Build the PDF dossier for a case
  node src/cli.js load-demo        Load the demonstration messages and create the demonstration case
  node src/cli.js verify           Check every recorded file against its SHA-256 digest
  node src/cli.js key              Print the action key for this deployment
  node src/cli.js status           Print counts and mailbox connection state

Options:
  --public-url <url>               Base URL used by load-demo (defaults to PUBLIC_URL)
`;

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
      }
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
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
