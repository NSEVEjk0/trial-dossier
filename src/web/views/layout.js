import { esc } from '../../util.js';
import { mailboxStatus } from '../../domain/sync.js';
import { compactDateTime } from './components.js';

const NAV_ITEMS = [
  { href: '/', key: 'overview', n: '01', label: 'Overview' },
  { href: '/cases', key: 'cases', n: '02', label: 'Cases' },
  { href: '/method', key: 'method', n: '03', label: 'Method' },
  { href: '/system', key: 'system', n: '04', label: 'System' },
];

const BRAND_MARK = `<svg class="brand-mark" viewBox="0 0 40 40" aria-hidden="true">
  <circle class="mark-ink" cx="20" cy="20" r="17.5" stroke-width="1.5"/>
  <path class="mark-ink" d="M13.5 12.5h13v12h-13z" stroke-width="1.3"/>
  <path class="mark-ink" d="M16.2 16.2h7.6M16.2 19.1h7.6M16.2 22h4.4" stroke-width="1.1"/>
  <circle class="mark-seal" cx="27" cy="27.3" r="4.3"/>
</svg>`;

/**
 * Render a full page with the persistent sidebar, navigation and footer.
 * `body` must already be HTML (a string or SafeHtml).
 */
export function renderLayout({ ctx, title, description = '', active = '', body, dataAttrs = {}, user = null }) {
  const mailbox = mailboxStatus(ctx.db, ctx.config);
  let mailDot = 'dot-ok';
  let mailTitle = mailbox.address || 'Connected';
  let mailMeta = mailbox.lastSyncAt ? `Checked ${compactDateTime(mailbox.lastSyncAt)}` : 'The first check has not run yet.';
  if (!mailbox.configured) {
    mailDot = 'dot-warn';
    mailTitle = 'No mailbox connected';
    mailMeta = 'Open System to review the connection.';
  } else if (mailbox.lastSyncError) {
    mailDot = 'dot-warn';
    mailMeta = 'The last check reported a problem.';
  }

  const nav = NAV_ITEMS.map((item) => {
    const current = item.key === active ? ' is-active' : '';
    const aria = item.key === active ? ' aria-current="page"' : '';
    return `<a class="nav-link${current}" href="${item.href}"${aria}><span class="nav-ix">${item.n}</span>${item.label}</a>`;
  }).join('');

  const attrs = Object.entries(dataAttrs)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}="${esc(value)}"`)
    .join(' ');

  const userBlock = user
    ? `<div class="sidebar-user">
        <div class="status-line"><span class="dot dot-ok"></span><span class="eyebrow">Owner</span></div>
        <p class="sidebar-status-text">${esc(user.name || user.email || 'Signed in')}</p>
        <form class="logout-form" method="post" action="/auth/logout"><button class="link-button" type="submit">Sign out</button></form>
      </div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <meta name="color-scheme" content="light dark">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/fonts/fonts.css">
  <link rel="stylesheet" href="/styles.css">
  <script src="/app.js" defer></script>
</head>
<body data-page-kind="${esc(active || 'page')}"${attrs ? ` ${attrs}` : ''}>
  <a class="skip-link" href="#main">Skip to content</a>
  <div class="app">
    <aside class="sidebar">
      <a class="brand" href="/" aria-label="Trial Dossier — overview">
        ${BRAND_MARK}
        <span class="brand-text">
          <span class="brand-name">Trial Dossier</span>
          <span class="brand-sub">Personal trial ledger</span>
        </span>
      </a>
      <nav class="nav" aria-label="Primary">${nav}</nav>
      <div class="sidebar-spacer"></div>
      <div class="sidebar-status">
        <div class="status-line"><span class="dot ${mailDot}"></span><span class="eyebrow">Mailbox</span></div>
        <p class="sidebar-status-text">${esc(mailTitle)}</p>
        <p class="sidebar-status-meta">${esc(mailMeta)}</p>
      </div>
      ${userBlock}
    </aside>
    <div class="main-wrap">
      <main id="main" class="main">${body}</main>
      <footer class="site-foot">
        <span>Runs on a Fly.io Sprite. Records stay on this Sprite.</span>
        <span><a href="/method">Method</a> · <a href="/system">System</a></span>
      </footer>
    </div>
  </div>
</body>
</html>`;
}
