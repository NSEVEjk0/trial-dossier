import { esc } from '../../util.js';
import { mailboxStatus } from '../../domain/sync.js';
import { compactDateTime } from './components.js';

const NAV_ITEMS = [
  { href: '/', key: 'overview', label: 'Overview' },
  { href: '/cases', key: 'cases', label: 'Cases' },
  { href: '/method', key: 'method', label: 'Method' },
  { href: '/system', key: 'system', label: 'System' },
];

export const BRAND_MARK = `<svg class="brand-mark" viewBox="0 0 40 40" aria-hidden="true">
  <path class="mark-ink" d="M8.2 5.4h15.2l8.4 8.4v20.8H8.2z" fill="none" stroke-width="1.7" stroke-linejoin="round"/>
  <path class="mark-ink" d="M23.4 5.4v8.4h8.4" fill="none" stroke-width="1.5" stroke-linejoin="round"/>
  <path class="mark-ink" d="M13.2 18.6h13.4M13.2 22.8h13.4M13.2 27h8.2" fill="none" stroke-width="1.35" stroke-linecap="round"/>
  <circle class="mark-seal" cx="29.4" cy="29.6" r="6.1"/>
  <circle cx="29.4" cy="29.6" r="3.3" fill="none" stroke="#fcfaf5" stroke-width="1.1" opacity="0.85"/>
</svg>`;

/**
 * Render a full page with the masthead, navigation and footer.
 * `body` must already be HTML (a string or SafeHtml).
 */
export function renderLayout({ ctx, title, description = '', active = '', body, dataAttrs = {}, user = null, bare = false }) {
  const mailbox = mailboxStatus(ctx.db, ctx.config);
  let mailDot = 'dot-ok';
  let mailTitle = mailbox.address || 'Connected';
  let mailMeta = mailbox.lastSyncAt ? `Checked ${compactDateTime(mailbox.lastSyncAt)}` : 'The first check has not run yet.';
  if (!mailbox.configured) {
    mailDot = 'dot-warn';
    mailTitle = 'Not connected';
    mailMeta = 'Review the connection on the System page.';
  } else if (mailbox.lastSyncError) {
    mailDot = 'dot-warn';
    mailMeta = 'The last check reported a problem.';
  }

  const nav = NAV_ITEMS.map((item) => {
    const current = item.key === active ? ' is-active' : '';
    const aria = item.key === active ? ' aria-current="page"' : '';
    return `<a class="nav-link${current}" href="${item.href}"${aria}>${item.label}</a>`;
  }).join('');

  const attrs = Object.entries(dataAttrs)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}="${esc(value)}"`)
    .join(' ');

  const userLink = user
    ? `<span class="topbar-user"><span class="dot dot-ok"></span><span class="topbar-user-name">${esc(user.name || user.email || 'Signed in')}</span><form class="logout-form" method="post" action="/auth/logout"><button class="link-button" type="submit">Sign out</button></form></span>`
    : '';

  const header = bare ? '' : `
  <header class="topbar">
    <div class="topbar-inner">
      <a class="brand" href="/" aria-label="Trial Dossier — overview">
        ${BRAND_MARK}
        <span class="brand-text">
          <span class="brand-name">Trial Dossier</span>
          <span class="brand-sub">Personal trial ledger</span>
        </span>
      </a>
      <nav class="nav" aria-label="Primary">${nav}</nav>
      <div class="topbar-meta">
        <a class="mailbox-pill" href="/system" title="${esc(mailMeta)}">
          <span class="dot ${mailDot}"></span>
          <span class="mailbox-pill-label">Mailbox</span>
          <span class="mailbox-pill-address">${esc(mailTitle)}</span>
        </a>
        ${userLink}
      </div>
    </div>
  </header>`;

  const footer = bare ? '' : `
  <footer class="site-foot">
    <div class="foot-inner">
      <div class="foot-lead">
        <a class="foot-brand" href="/">
          ${BRAND_MARK}
          <span class="foot-brand-name">Trial Dossier</span>
        </a>
        <p class="foot-text">A personal ledger of free trials and a dated, hash-sealed record of the public cancellation path behind every charge.</p>
      </div>
      <div class="foot-side">
        <p class="foot-text">Runs on a Fly.io Sprite. Records stay on this Sprite.</p>
        <nav class="foot-nav" aria-label="Footer">
          <a href="/">Overview</a>
          <a href="/cases">Cases</a>
          <a href="/method">Method</a>
          <a href="/system">System</a>
        </nav>
      </div>
    </div>
  </footer>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#f6f2e9">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:type" content="website">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/fonts/fonts.css">
  <link rel="stylesheet" href="/styles.css">
  <script src="/app.js" defer></script>
</head>
<body data-page-kind="${esc(active || 'page')}"${attrs ? ` ${attrs}` : ''}>
  <a class="skip-link" href="#main">Skip to content</a>
  ${header}
  <main id="main" class="main">${body}</main>
  ${footer}
</body>
</html>`;
}
