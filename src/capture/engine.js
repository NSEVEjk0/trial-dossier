import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { inspectPage } from './signals.js';
import {
  isBotCheck, isLoginWall, isNotFound, detectCancelControls, extractInstructionLists, rankNextLinks,
} from './heuristics.js';
import { summarizeCapture } from './summary.js';
import { sha256File, nowIso, truncate } from '../util.js';

const MIME = {
  '.png': 'image/png',
  '.html': 'text/html; charset=utf-8',
  '.webm': 'video/webm',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
};

function stripHash(value) {
  try {
    const url = new URL(value);
    url.hash = '';
    return url.toString();
  } catch {
    return String(value || '');
  }
}

function fileKind(filename) {
  if (filename.endsWith('.png')) return 'screenshot';
  if (filename.endsWith('.html')) return 'dom';
  if (filename.endsWith('.webm')) return 'recording';
  if (filename.endsWith('.json')) return 'manifest';
  return 'other';
}

/**
 * Walk the publicly reachable cancellation path for a case, in a fresh
 * browser profile with no cookies or credentials, and write a set of
 * artifacts plus a hash manifest into `outputDir`.
 *
 * The walkthrough only navigates links. It never fills forms, never signs in,
 * never submits anything and never activates a cancellation control.
 */
export async function runCapture({ startUrl, outputDir, caseInfo = {}, config = null, log = () => {} }) {
  fs.mkdirSync(outputDir, { recursive: true });
  const videoDir = path.join(outputDir, '.video');
  fs.mkdirSync(videoDir, { recursive: true });

  const startedAt = new Date();
  const startedMs = startedAt.getTime();
  const maxSteps = Math.max(1, config?.capture?.maxSteps ?? 6);
  const budgetMs = Math.max(10_000, config?.capture?.budgetMs ?? 75_000);
  const deadline = startedMs + budgetMs;

  const steps = [];
  const instructions = [];
  const visited = new Set();
  let outcome = null;
  let finalUrl = startUrl;
  let errorMessage = null;
  let loginStepNo = null;
  let controlStepNo = null;
  let controlText = null;
  let botStepNo = null;
  let notFoundStepNo = null;
  let instructionsStepNo = null;
  let browserVersion = '';
  let browser = null;
  let context = null;
  let page = null;
  let video = null;

  const timing = (label) => log(`[capture] ${label} (${Date.now() - startedMs} ms)`);

  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: config?.capture?.chromiumPath || undefined,
      // A Sprite is itself an isolated computer. Chromium's nested sandbox is
      // disabled so the browser starts reliably under every kernel policy.
      chromiumSandbox: false,
      args: ['--disable-dev-shm-usage'],
    });
    browserVersion = browser.version();
    timing('browser launched');

    context = await browser.newContext({
      viewport: { width: 1360, height: 900 },
      screen: { width: 1360, height: 900 },
      recordVideo: { dir: videoDir, size: { width: 1280, height: 720 } },
      locale: 'en-US',
      timezoneId: 'UTC',
      colorScheme: 'light',
      acceptDownloads: false,
    });
    context.setDefaultTimeout(25_000);
    page = await context.newPage();
    video = page.video();
    page.on('dialog', (dialog) => {
      dialog.dismiss().catch(() => {});
    });

    let targetUrl = startUrl;
    let actionText = 'Opened the link from the messages';
    let pendingNote = null;
    let detourAfterLogin = false;

    while (steps.length < maxSteps && Date.now() < deadline) {
      const stepNo = steps.length + 1;
      const observedAt = nowIso();
      let response = null;
      let navError = null;
      try {
        response = await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
        await page.waitForLoadState('networkidle', { timeout: 3500 }).catch(() => {});
        await page.waitForTimeout(450);
      } catch (error) {
        navError = String(error?.message || error).split('\n')[0];
      }
      visited.add(stripHash(targetUrl));
      const currentUrl = page.url() || targetUrl;
      finalUrl = currentUrl;
      const status = response ? response.status() : null;

      if (navError) {
        steps.push({
          step_no: stepNo, url: currentUrl, title: '', action: actionText, status: null,
          note: `The page could not be loaded: ${truncate(navError, 160)}.`, observedAt, signalsKind: 'unreachable',
        });
        errorMessage = truncate(navError, 200);
        outcome = 'page_unreachable';
        break;
      }

      const pageData = await inspectPage(page);
      pageData.url = currentUrl;

      const shotName = `step-${String(stepNo).padStart(2, '0')}.png`;
      const domName = `step-${String(stepNo).padStart(2, '0')}.html`;
      await page.screenshot({ path: path.join(outputDir, shotName), fullPage: false }).catch(() => {});
      const htmlContent = await page.content().catch(() => '');
      fs.writeFileSync(path.join(outputDir, domName), String(htmlContent).slice(0, 400_000), 'utf8');

      const loginWall = isLoginWall(pageData);
      const botCheck = isBotCheck(pageData);
      const notFound = isNotFound(pageData, status);
      const controls = detectCancelControls(pageData, currentUrl);

      const stepRecord = {
        step_no: stepNo,
        url: currentUrl,
        title: truncate(pageData.title || '', 160),
        action: actionText,
        status,
        note: pendingNote,
        observedAt,
        signalsKind: botCheck ? 'bot_check' : loginWall.hit ? 'sign_in' : controls.length ? 'cancel_control' : 'page',
        screenshotFile: shotName,
        domFile: domName,
      };
      steps.push(stepRecord);
      pendingNote = null;
      timing(`step ${stepNo} recorded: ${currentUrl}`);

      if (botCheck) {
        stepRecord.note = 'An automated-access check was shown; the walkthrough stopped here.';
        botStepNo = stepNo;
        outcome = 'blocked_by_bot_check';
        break;
      }

      if (status && status >= 400 && (status === 404 || status === 410 || notFound)) {
        stepRecord.note = `The server answered HTTP ${status}.`;
        notFoundStepNo = stepNo;
        outcome = 'not_found';
        break;
      }

      if (controls.length) {
        const control = controls[0];
        stepRecord.note = `Cancellation control visible: “${control.text}”. The walkthrough recorded it and did not activate it.`;
        controlStepNo = stepNo;
        controlText = control.text;
        outcome = 'cancel_control_visible';
        break;
      }

      const foundLists = extractInstructionLists(pageData).filter(
        (list) => !instructions.some((existing) => existing.sourceUrl === currentUrl && existing.steps.join(' ') === list.items.join(' ')),
      );
      for (const list of foundLists) {
        instructions.push({ title: list.title, steps: list.items, sourceUrl: currentUrl });
      }
      if (foundLists.length) {
        instructionsStepNo = instructionsStepNo || stepNo;
        const note = `A public list of ${foundLists[0].items.length} cancellation steps was recorded on this page.`;
        stepRecord.note = stepRecord.note ? `${stepRecord.note} ${note}` : note;
      }

      const ranked = rankNextLinks(pageData, currentUrl, { visited, merchantDomain: caseInfo.merchantDomain || '' });
      const best = ranked.find((candidate) => candidate.score >= 3) || null;
      const cancelSpecific = Boolean(best && best.score >= 5 && best.isCancel);

      if (loginWall.hit) {
        loginStepNo = loginStepNo || stepNo;
        stepRecord.note = `Sign-in page: ${loginWall.reason} The walkthrough stopped here.`;
        const helpLink = ranked.find((candidate) => candidate.score >= 3 && candidate.isHelp && !candidate.isCancel);
        if (helpLink && !detourAfterLogin && steps.length < maxSteps && Date.now() < deadline) {
          detourAfterLogin = true;
          visited.add(stripHash(helpLink.href));
          targetUrl = helpLink.href;
          actionText = `Followed the help link “${helpLink.text || helpLink.href}” shown on the sign-in page`;
          pendingNote = 'This help page was reached from the sign-in page.';
          continue;
        }
        outcome = 'login_required';
        break;
      }

      if (instructions.length && !cancelSpecific) {
        outcome = 'cancellation_instructions_found';
        break;
      }

      if (best && best.score >= 3) {
        targetUrl = best.href;
        actionText = `Followed the link “${best.text || best.href}”`;
        continue;
      }

      if (instructions.length) {
        outcome = 'cancellation_instructions_found';
      } else {
        outcome = 'no_public_cancellation_path';
        const note = 'No further cancellation-related links were found on this page.';
        stepRecord.note = stepRecord.note ? `${stepRecord.note} ${note}` : note;
      }
      break;
    }

    if (!outcome) {
      outcome = instructions.length ? 'cancellation_instructions_found' : 'no_public_cancellation_path';
    }
  } catch (error) {
    errorMessage = truncate(String(error?.message || error).split('\n')[0], 240);
    outcome = outcome || 'capture_failed';
  } finally {
    let videoFile = null;
    if (context) await context.close().catch(() => {});
    if (video) {
      videoFile = await video.path().catch(() => null);
    }
    if (browser) await browser.close().catch(() => {});
    if (videoFile && fs.existsSync(videoFile)) {
      const destination = path.join(outputDir, 'recording.webm');
      try {
        fs.copyFileSync(videoFile, destination);
      } catch {
        /* keep the original if the copy fails */
      }
    }
    try {
      fs.rmSync(videoDir, { recursive: true, force: true });
    } catch {
      /* nothing to clean */
    }
  }

  const finishedAt = new Date();
  const recordingPath = path.join(outputDir, 'recording.webm');
  const artifacts = [];
  for (const step of steps) {
    for (const file of [step.screenshotFile, step.domFile]) {
      if (!file) continue;
      const full = path.join(outputDir, file);
      if (!fs.existsSync(full)) continue;
      artifacts.push({
        file, kind: fileKind(file), step_no: step.step_no, mime: MIME[path.extname(file)] || 'application/octet-stream',
        bytes: fs.statSync(full).size, sha256: sha256File(full),
      });
    }
  }
  if (fs.existsSync(recordingPath)) {
    artifacts.push({
      file: 'recording.webm', kind: 'recording', step_no: null, mime: MIME['.webm'],
      bytes: fs.statSync(recordingPath).size, sha256: sha256File(recordingPath),
    });
  }

  const run = {
    schema: 'trial-dossier/capture@1',
    case: { id: caseInfo.id || '', ref: caseInfo.ref || '', merchant: caseInfo.merchant || '', domain: caseInfo.merchantDomain || '' },
    startUrl,
    finalUrl,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedMs,
    outcome,
    error: errorMessage,
    loginStepNo,
    controlStepNo,
    controlText,
    botStepNo,
    notFoundStepNo,
    instructionsStepNo,
    steps,
    instructions,
    environment: {
      browser: browserVersion ? `Chromium ${browserVersion}` : 'Chromium',
      engine: 'Playwright',
      viewport: { width: 1360, height: 900 },
      video: { width: 1280, height: 720 },
      locale: 'en-US',
      timezone: 'UTC',
      profile: 'Fresh browser profile with no cookies, saved passwords or signed-in sessions.',
      account_used: false,
      actions_taken: 'Read-only navigation. No forms were submitted and no cancellation controls were activated.',
    },
    artifacts,
  };
  run.summaryLines = summarizeCapture(run);
  run.summary = run.summaryLines.join(' ');

  const manifest = {
    schema: 'trial-dossier/manifest@1',
    reference: run.case.ref,
    case: run.case,
    recorded: {
      start_url: run.startUrl,
      final_url: run.finalUrl,
      started_at: run.startedAt,
      finished_at: run.finishedAt,
      outcome: run.outcome,
      outcome_summary: run.summary,
      pages_recorded: run.steps.length,
    },
    method: {
      profile: run.environment.profile,
      account_used: false,
      actions_taken: run.environment.actions_taken,
      browser: run.environment.browser,
      viewport: run.environment.viewport,
      timezone: 'UTC',
    },
    steps: run.steps.map((step) => ({
      step_no: step.step_no, url: step.url, title: step.title, action: step.action,
      observed_at: step.observedAt, signals: step.signalsKind, note: step.note || null,
      screenshot: step.screenshotFile, dom: step.domFile,
    })),
    instructions: run.instructions,
    artifacts,
  };
  const manifestPath = path.join(outputDir, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const manifestSha = sha256File(manifestPath);
  artifacts.push({
    file: 'manifest.json', kind: 'manifest', step_no: null, mime: MIME['.json'],
    bytes: fs.statSync(manifestPath).size, sha256: manifestSha,
  });
  run.manifest = manifest;
  run.manifestSha256 = manifestSha;
  run.outputDir = outputDir;
  timing(`finished: ${outcome}`);
  return run;
}
