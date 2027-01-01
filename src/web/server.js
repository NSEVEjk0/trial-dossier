import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.js';
import { nowIso, safeSegment } from '../util.js';
import { overviewData, casesData, systemData } from './data.js';
import { renderLayout, BRAND_MARK } from './views/layout.js';
import { renderOverview } from './views/overview.js';
import { renderCasesPage } from './views/cases.js';
import { renderCasePage } from './views/case.js';
import { renderMethodPage } from './views/method.js';
import { renderSystemPage } from './views/system.js';
import { renderDossierDocument } from './views/dossier.js';
import { renderDemoPage } from './views/demo.js';
import { hasActionKey, resolveActionKey, safeEqual, actionCookieName, currentUser, createUserSession, userCookieName } from './auth.js';
import { buildCaseModel } from '../dossier/model.js';
import { generateDossierPdf } from '../dossier/pdf.js';
import { syncMailbox } from '../domain/sync.js';
import { enqueueCapture } from '../capture/service.js';
import { resolveCase } from '../domain/ledger.js';
import { archiveCaseToBox } from '../partners/box.js';
import { indexCaseInMemory, findRelatedInMemory } from '../partners/pinecone.js';
import { addVoiceStatement } from '../partners/deepgram.js';
import { startWorkosAuthorization, completeWorkosAuthorization, workosConfigured } from '../partners/workos.js';
import { runAfterCapturePartners } from '../partners/hooks.js';

const CSP = [
  "default-src 'self'",
  "img-src 'self' data:",
  "media-src 'self'",
  "style-src 'self'",
  "script-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const ERROR_COPY = {
  404: { title: 'That page is not on record.', body: 'The address does not match a page in this ledger. Use the navigation to return to the overview.' },
  500: { title: 'Something went wrong.', body: 'The request could not be completed. Try again, and check the System page if the problem continues.' },
};

function renderErrorDocument(code) {
  const copy = ERROR_COPY[code] || ERROR_COPY[500];
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${copy.title} · Trial Dossier</title>
  <meta name="color-scheme" content="light dark">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/fonts/fonts.css">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <a class="brand" href="/" aria-label="Trial Dossier — overview">
        ${BRAND_MARK}
        <span class="brand-text">
          <span class="brand-name">Trial Dossier</span>
          <span class="brand-sub">Personal trial ledger</span>
        </span>
      </a>
      <nav class="nav" aria-label="Primary">
        <a class="nav-link" href="/">Overview</a>
        <a class="nav-link" href="/cases">Cases</a>
        <a class="nav-link" href="/method">Method</a>
        <a class="nav-link" href="/system">System</a>
      </nav>
    </div>
  </header>
  <main class="main">
    <div class="error-page">
      <div class="error-code">Error ${code}</div>
      <h1 class="error-title">${copy.title}</h1>
      <p class="error-body">${copy.body}</p>
      <a class="btn btn-primary" href="/">Return to the overview</a>
    </div>
  </main>
</body>
</html>`;
}

export function createApp(ctx) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Content-Security-Policy', CSP);
    next();
  });

  app.use(express.static(path.join(ROOT, 'public'), {
    index: false,
    maxAge: ctx.config.nodeEnv === 'production' ? '1h' : 0,
  }));

  /* Voice notes can be several megabytes, so this route carries its own
     body parser and sits before the small JSON parser used everywhere else. */
  app.post(
    '/api/cases/:id/statements',
    express.json({ limit: '24mb' }),
    (req, res, next) => requireAction(req, res, next),
    (req, res, next) => rateLimit(req, res, next),
    async (req, res) => {
      const caseRow = resolveCase(ctx.db, req.params.id);
      if (!caseRow) return notFound(req, res, true);
      const body = req.body || {};
      if (typeof body.audioBase64 !== 'string' || !body.audioBase64) {
        return res.status(400).json({ ok: false, error: 'no_audio', message: 'Attach a voice recording as audioBase64.' });
      }
      let audio = null;
      try {
        audio = Buffer.from(body.audioBase64, 'base64');
      } catch {
        audio = null;
      }
      if (!audio || audio.length === 0) {
        return res.status(400).json({ ok: false, error: 'no_audio', message: 'The audio could not be read.' });
      }
      if (audio.length > 20 * 1024 * 1024) {
        return res.status(413).json({ ok: false, error: 'too_large', message: 'Voice notes are limited to 20 MB.' });
      }
      const mime = typeof body.mime === 'string' && body.mime ? body.mime : 'audio/webm';
      const result = await addVoiceStatement(ctx, caseRow.id, { audio, mime, source: 'upload' });
      if (!result.ok) return res.status(result.error === 'not_configured' ? 409 : 502).json(result);
      res.json(result);
    },
  );

  app.use(express.json({ limit: '128kb' }));

  const localBase = () => app.locals.localBaseUrl || `http://127.0.0.1:${ctx.config.port}`;

  /* ---------------------------------------------------------------- */
  /* Ownership cookie                                                  */
  /* ---------------------------------------------------------------- */

  app.get('/', (req, res, next) => {
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    if (!key) return next();
    const expected = resolveActionKey(ctx);
    if (safeEqual(key, expected)) {
      const secure = req.secure ? '; Secure' : '';
      res.setHeader('Set-Cookie', `${actionCookieName()}=${encodeURIComponent(key)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 30}${secure}`);
    }
    res.redirect(302, '/');
  });

  /* ---------------------------------------------------------------- */
  /* Owner sign-in with WorkOS AuthKit (authorization code + PKCE)     */
  /* ---------------------------------------------------------------- */

  app.get('/auth/workos', (req, res) => {
    if (!workosConfigured(ctx.config)) return notFound(req, res);
    try {
      const target = startWorkosAuthorization(ctx, { next: typeof req.query.next === 'string' ? req.query.next : '/' });
      res.redirect(302, target);
    } catch (error) {
      res.status(500).type('text/plain').send(`WorkOS sign-in could not start: ${error.message}`);
    }
  });

  app.get('/auth/workos/callback', async (req, res) => {
    if (!workosConfigured(ctx.config)) return notFound(req, res);
    try {
      const { user, next } = await completeWorkosAuthorization(ctx, {
        code: typeof req.query.code === 'string' ? req.query.code : '',
        state: typeof req.query.state === 'string' ? req.query.state : '',
      });
      const token = createUserSession(ctx, user);
      const secure = req.secure ? '; Secure' : '';
      res.setHeader('Set-Cookie', `${userCookieName()}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 14}${secure}`);
      res.redirect(302, next || '/');
    } catch (error) {
      const message = String(error?.message || error).replace(/[<>&]/g, '');
      res.status(400).type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign-in could not be completed · Trial Dossier</title><link rel="stylesheet" href="/fonts/fonts.css"><link rel="stylesheet" href="/styles.css"></head><body><main class="main"><div class="error-page"><div class="error-code">Sign-in</div><h1 class="error-title">The sign-in could not be completed.</h1><p class="error-body">${message}</p><a class="btn btn-primary" href="/system">Return to the System page</a></div></main></body></html>`);
    }
  });

  app.post('/auth/logout', (req, res) => {
    res.setHeader('Set-Cookie', `${userCookieName()}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    res.redirect(303, '/');
  });

  /* ---------------------------------------------------------------- */
  /* Pages                                                             */
  /* ---------------------------------------------------------------- */

  app.get('/', (req, res) => {
    const canAct = hasActionKey(req, ctx);
    const data = overviewData(ctx, new Date());
    const { body } = renderOverview(ctx, data, { canAct });
    res.type('html').send(renderLayout({
      ctx,
      title: 'Overview · Trial Dossier',
      description: 'A personal ledger of free trials, with a dated record of the public cancellation path for each charge.',
      active: 'overview',
      body,
      user: currentUser(req, ctx),
      dataAttrs: { 'data-can-act': canAct ? 'true' : 'false' },
    }));
  });

  app.get('/cases', (req, res) => {
    const data = casesData(ctx);
    const body = renderCasesPage(ctx, data);
    res.type('html').send(renderLayout({
      ctx,
      title: 'Cases · Trial Dossier',
      description: 'Every charge on record, with the messages and the public walkthrough linked to it.',
      active: 'cases',
      body,
      user: currentUser(req, ctx),
    }));
  });

  app.get('/cases/:id', (req, res) => {
    const caseRow = resolveCase(ctx.db, req.params.id);
    if (!caseRow) return notFound(req, res);
    const model = buildCaseModel(ctx, caseRow.id);
    if (!model) return notFound(req, res);
    const canAct = hasActionKey(req, ctx);
    const { body } = renderCasePage(ctx, model, { canAct });
    const c = model.case;
    res.type('html').send(renderLayout({
      ctx,
      title: `${c.merchant} — Case ${c.ref} · Trial Dossier`,
      description: `Case ${c.ref}: the linked messages and a public walkthrough of the cancellation path for ${c.merchant}.`,
      active: 'cases',
      body,
      user: currentUser(req, ctx),
      dataAttrs: { 'data-page': 'case', 'data-case-id': c.id, 'data-case-status': c.status },
    }));
  });

  app.get('/cases/:id/dossier', (req, res) => {
    const caseRow = resolveCase(ctx.db, req.params.id);
    if (!caseRow) return notFound(req, res);
    const model = buildCaseModel(ctx, caseRow.id);
    if (!model) return notFound(req, res);
    const document = renderDossierDocument(ctx, model, { generatedAt: nowIso() });
    res.type('html').send(document);
  });

  app.get('/cases/:id/dossier.pdf', async (req, res) => {
    const caseRow = resolveCase(ctx.db, req.params.id);
    if (!caseRow) return notFound(req, res);
    try {
      const pdf = await generateDossierPdf(ctx, caseRow.id, { baseUrl: localBase() });
      res.set('Content-Type', 'application/pdf');
      res.set('Content-Disposition', `inline; filename="${safeSegment(caseRow.ref)}-dossier.pdf"`);
      res.sendFile(pdf.filePath);
    } catch (error) {
      res.status(500).type('text/plain').send(`The dossier could not be generated: ${error.message}`);
    }
  });

  app.get('/evidence/:id', (req, res) => {
    const id = Number(req.params.id);
    const row = Number.isFinite(id) ? ctx.db.prepare('SELECT * FROM evidence WHERE id = ?').get(id) : null;
    if (!row) return notFound(req, res);
    const full = path.join(ctx.config.dataDir, row.rel_path);
    if (!fs.existsSync(full)) return res.status(404).type('text/plain').send('This file is missing from the record.');
    res.set('Content-Type', row.mime || 'application/octet-stream');
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    res.set('Content-Disposition', `${disposition}; filename="${safeSegment(row.filename)}"`);
    res.sendFile(full);
  });

  app.get('/method', (req, res) => {
    const body = renderMethodPage();
    res.type('html').send(renderLayout({
      ctx,
      title: 'Method · Trial Dossier',
      description: 'How Trial Dossier reads messages, walks a public cancellation path and hashes the resulting record.',
      active: 'method',
      body,
      user: currentUser(req, ctx),
    }));
  });

  app.get('/system', (req, res) => {
    const data = systemData(ctx);
    const canAct = hasActionKey(req, ctx);
    const user = currentUser(req, ctx);
    const body = renderSystemPage(ctx, data, { canAct, user });
    res.type('html').send(renderLayout({
      ctx,
      title: 'System · Trial Dossier',
      description: 'Mailbox connection, scheduled check, storage, partner connectors and evidence integrity for this deployment.',
      active: 'system',
      body,
      user,
    }));
  });

  /* ---------------------------------------------------------------- */
  /* Demonstration website                                             */
  /* ---------------------------------------------------------------- */

  if (ctx.config.demo) {
    // Express matches both /demo/paperkite and /demo/paperkite/ for this route.
    app.get('/demo/paperkite', (req, res) => sendDemo(res, 'home'));
    app.get('/demo/paperkite/pricing', (req, res) => sendDemo(res, 'pricing'));
    app.get('/demo/paperkite/help', (req, res) => sendDemo(res, 'help'));
    app.get('/demo/paperkite/help/cancel-subscription', (req, res) => sendDemo(res, 'cancel'));
    app.get('/demo/paperkite/help/:slug', (req, res) => {
      const document = renderDemoPage('article', req.params.slug);
      if (!document) return notFound(req, res);
      res.type('html').send(document);
    });
    app.get('/demo/paperkite/signin', (req, res) => sendDemo(res, 'signin'));
  }

  /* ---------------------------------------------------------------- */
  /* JSON API                                                          */
  /* ---------------------------------------------------------------- */

  const buckets = new Map();
  function rateLimit(req, res, next) {
    const key = req.ip || 'local';
    const now = Date.now();
    const bucket = buckets.get(key) || { count: 0, resetAt: now + 60_000 };
    if (now > bucket.resetAt) {
      bucket.count = 0;
      bucket.resetAt = now + 60_000;
    }
    bucket.count += 1;
    buckets.set(key, bucket);
    if (bucket.count > 30) {
      return res.status(429).json({ ok: false, error: 'rate_limited', message: 'Too many actions in a short time. Try again in a minute.' });
    }
    next();
  }

  function requireAction(req, res, next) {
    if (!hasActionKey(req, ctx)) {
      return res.status(401).json({
        ok: false,
        error: 'action_required',
        message: 'This action needs the owner’s action key, sent as an X-Action-Key header or held in the site cookie.',
      });
    }
    next();
  }

  function scheduleCapture(caseId) {
    enqueueCapture(ctx, caseId).then(async (result) => {
      if (!result || !result.ok) return;
      try {
        await generateDossierPdf(ctx, caseId, { baseUrl: localBase() });
      } catch {
        /* A PDF can always be generated on demand from the case page. */
      }
      try {
        await runAfterCapturePartners(ctx, caseId, { baseUrl: localBase() });
      } catch {
        /* Partner steps record their own failures on the case. */
      }
    });
  }

  app.get('/api/status', (req, res) => {
    const counts = {
      trials: ctx.db.prepare('SELECT COUNT(*) AS c FROM trials').get().c,
      cases: ctx.db.prepare('SELECT COUNT(*) AS c FROM cases').get().c,
      messages: ctx.db.prepare('SELECT COUNT(*) AS c FROM mail_messages').get().c,
      evidence: ctx.db.prepare('SELECT COUNT(*) AS c FROM evidence').get().c,
    };
    res.json({ ok: true, service: 'trial-dossier', counts, time: nowIso() });
  });

  app.post('/api/sync', requireAction, rateLimit, async (req, res) => {
    const result = await syncMailbox(ctx, { now: new Date() });
    if (result.ok && Array.isArray(result.caseIds)) {
      for (const caseId of result.caseIds) scheduleCapture(caseId);
    }
    res.json(result);
  });

  app.post('/api/cases/:id/capture', requireAction, rateLimit, (req, res) => {
    const caseRow = resolveCase(ctx.db, req.params.id);
    if (!caseRow) return notFound(req, res, true);
    if (!caseRow.target_url) {
      return res.status(409).json({ ok: false, error: 'no_target', message: 'No starting address is recorded for this case.' });
    }
    scheduleCapture(caseRow.id);
    res.status(202).json({ ok: true, caseId: caseRow.id, ref: caseRow.ref, status: 'capturing' });
  });

  app.post('/api/cases/:id/dossier', requireAction, rateLimit, async (req, res) => {
    const caseRow = resolveCase(ctx.db, req.params.id);
    if (!caseRow) return notFound(req, res, true);
    try {
      const pdf = await generateDossierPdf(ctx, caseRow.id, { baseUrl: localBase() });
      res.json({ ok: true, caseId: caseRow.id, evidenceId: pdf.evidenceId, sha256: pdf.sha256, bytes: pdf.bytes });
    } catch (error) {
      res.status(500).json({ ok: false, error: 'pdf_failed', message: String(error?.message || error) });
    }
  });

  app.post('/api/cases/:id/archive', requireAction, rateLimit, async (req, res) => {
    const caseRow = resolveCase(ctx.db, req.params.id);
    if (!caseRow) return notFound(req, res, true);
    const result = await archiveCaseToBox(ctx, caseRow.id, { baseUrl: localBase() });
    if (!result.ok && result.error === 'not_configured') return res.status(409).json(result);
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.post('/api/cases/:id/memory', requireAction, rateLimit, async (req, res) => {
    const caseRow = resolveCase(ctx.db, req.params.id);
    if (!caseRow) return notFound(req, res, true);
    const indexed = await indexCaseInMemory(ctx, caseRow.id);
    if (!indexed.ok) return res.status(indexed.error === 'not_configured' ? 409 : 502).json(indexed);
    const related = await findRelatedInMemory(ctx, caseRow.id);
    res.json({ ok: true, indexed, related });
  });

  app.get('/api/cases/:id', (req, res) => {
    const caseRow = resolveCase(ctx.db, req.params.id);
    if (!caseRow) return notFound(req, res, true);
    res.json({
      ok: true,
      id: caseRow.id,
      ref: caseRow.ref,
      status: caseRow.status,
      captureOutcome: caseRow.capture_outcome,
      captureStartedAt: caseRow.capture_started_at,
      captureFinishedAt: caseRow.capture_finished_at,
      updatedAt: caseRow.updated_at,
    });
  });

  /* ---------------------------------------------------------------- */
  /* Fallbacks                                                         */
  /* ---------------------------------------------------------------- */

  app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'No API route matches this address.' });
    }
    notFound(req, res);
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (req.path.startsWith('/api/')) {
      return res.status(500).json({ ok: false, error: 'server_error', message: 'The request could not be completed.' });
    }
    res.status(500).type('html').send(renderErrorDocument(500));
  });

  return app;
}

function sendDemo(res, page) {
  const document = renderDemoPage(page);
  if (!document) return res.status(404).type('text/plain').send('Not found');
  res.type('html').send(document);
}

function notFound(req, res, json = false) {
  if (json || req.path.startsWith('/api/') || req.accepts(['html', 'json']) === 'json') {
    return res.status(404).json({ ok: false, error: 'not_found', message: 'The requested resource was not found.' });
  }
  res.status(404).type('html').send(renderErrorDocument(404));
}
