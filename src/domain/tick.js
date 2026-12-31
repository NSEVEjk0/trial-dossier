import { kvSet } from '../db.js';
import { nowIso } from '../util.js';
import { syncMailbox } from './sync.js';
import { runPendingCaptures } from '../capture/service.js';
import { generateDossierPdf } from '../dossier/pdf.js';
import { runAfterCapturePartners } from '../partners/hooks.js';

/**
 * One scheduled run of the agent: read new mail, update the ledger and
 * reminders, run walkthroughs for newly opened cases, and pre-build each
 * dossier PDF. Safe to run repeatedly; every step is idempotent.
 */
export async function runTick(ctx, { now = new Date(), baseUrl = null, log = () => {} } = {}) {
  const at = nowIso(now);
  kvSet(ctx.db, 'system:last_tick_at', at);

  const sync = await syncMailbox(ctx, { now, log });
  const result = { at, sync, captures: [], pdfs: [] };

  if (sync.ok !== false) {
    const captures = await runPendingCaptures(ctx, { now, log });
    result.captures = captures.map((item) => ({ caseId: item.caseId, ok: item.ok, outcome: item.outcome || null }));
    result.partners = {};
    for (const capture of captures) {
      if (!capture.ok || !capture.caseId) continue;
      if (baseUrl) {
        try {
          await generateDossierPdf(ctx, capture.caseId, { baseUrl });
          result.pdfs.push(capture.caseId);
        } catch (error) {
          log(`[tick] dossier PDF not built for ${capture.caseId}: ${error.message}`);
        }
      }
      try {
        result.partners[capture.caseId] = await runAfterCapturePartners(ctx, capture.caseId, { now, baseUrl, log });
      } catch (error) {
        log(`[tick] partner steps failed for ${capture.caseId}: ${error.message}`);
      }
    }
  }

  let summary;
  if (sync.ok) {
    summary = `Checked ${sync.checked} messages; added ${sync.ingested}; opened ${sync.caseIds.length} ${sync.caseIds.length === 1 ? 'case' : 'cases'}; recorded ${result.captures.length} ${result.captures.length === 1 ? 'walkthrough' : 'walkthroughs'}; reminders ${sync.reminders}.`;
  } else {
    summary = `Mailbox check did not complete: ${sync.message || sync.reason}.`;
  }
  kvSet(ctx.db, 'system:last_tick_result', summary);
  return result;
}
