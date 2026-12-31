import { html, render } from '../../util.js';

const KITE = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l7 8-7 12-7-12z"/><path d="M5 10h14M12 2v20"/></svg>`;

const STUBS = {
  billing: {
    title: 'Billing and receipts',
    updated: '12 October 2026',
    body: [['h2', 'Receipts'], ['p', 'A receipt is emailed to the address on your account on the first day of each billing period. You can also download past receipts from Settings, under Billing.'], ['h2', 'Updating your payment method'], ['p', 'Open Settings, select Billing, and choose Update payment method. Changes take effect on the next billing date.']],
  },
  'change-plan': {
    title: 'Changing your plan',
    updated: '8 September 2026',
    body: [['h2', 'Upgrading'], ['p', 'An upgrade takes effect immediately. The difference for the current billing period is charged on the day you upgrade.'], ['h2', 'Downgrading'], ['p', 'A downgrade takes effect at the start of the next billing period. You keep the features of your current plan until then.']],
  },
  'getting-started': {
    title: 'Getting started with Paperkite',
    updated: '1 August 2026',
    body: [['h2', 'Your first page'], ['p', 'When you open Paperkite for the first time, you will see today’s page. Type in the space provided; your words are saved as you write.'], ['h2', 'Finding older pages'], ['p', 'Open the calendar from the top-left corner to move to any day. Pages are kept for as long as your account is open.']],
  },
};

function shell({ title, body }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} — Paperkite</title>
  <meta name="robots" content="noindex">
  <link rel="stylesheet" href="/fonts/fonts.css">
  <link rel="stylesheet" href="/demo-site.css">
</head>
<body class="pk">
  <header class="pk-nav">
    <a class="pk-brand" href="/demo/paperkite/">${render(KITE)} Paperkite</a>
    <nav class="pk-links" aria-label="Main">
      <a href="/demo/paperkite/pricing">Pricing</a>
      <a href="/demo/paperkite/help">Help</a>
      <a class="pk-signin" href="/demo/paperkite/signin">Sign in</a>
    </nav>
  </header>
  <main class="pk-main">
    ${body}
  </main>
  <footer class="pk-foot">
    <div><a href="/demo/paperkite/">Paperkite</a> · <a href="/demo/paperkite/help">Help Centre</a> · <a href="/demo/paperkite/pricing">Pricing</a></div>
    <p class="pk-demo-note">Demonstration website. Paperkite is a fictional product included with Trial Dossier so that the public walkthrough can be shown from beginning to end.</p>
  </footer>
</body>
</html>`;
}

function homePage() {
  const body = render(html`
    <section class="pk-hero">
      <p class="pk-kicker">Notes, without the noise</p>
      <h1>A quiet place for your notes.</h1>
      <p class="pk-lede">Paperkite is a small journal for the things you want to remember. One page a day, no feeds, no notifications, and a full export whenever you like.</p>
      <div class="pk-actions">
        <a class="pk-btn pk-btn-primary" href="/demo/paperkite/pricing">Start a 14-day free trial</a>
        <a class="pk-btn" href="/demo/paperkite/help">Visit the Help Centre</a>
      </div>
      <p class="pk-small">14 days free, then $18 per month. You can cancel at any time from your account settings.</p>
    </section>
    <section class="pk-features">
      <div><h2>One page a day</h2><p>Each day gives you a single blank page. There is no feed to scroll and nothing to catch up on.</p></div>
      <div><h2>Yours to keep</h2><p>Export every entry as Markdown whenever you like. Your notes are never locked inside the product.</p></div>
      <div><h2>No streaks</h2><p>Paperkite does not count your days or send reminders to write. The habit is yours to keep.</p></div>
    </section>
  `);
  return shell({ title: 'A quiet place for your notes', body });
}

function pricingPage() {
  const body = render(html`
    <section class="pk-hero">
      <p class="pk-kicker">Plans</p>
      <h1>Simple plans.</h1>
      <p class="pk-lede">Every plan begins with a 14-day free trial. You can cancel at any time from your account settings before the trial ends, and you will not be charged.</p>
    </section>
    <div class="pk-plans">
      <article class="pk-plan">
        <h2>Monthly</h2>
        <div class="pk-price">$18<span>/ month</span></div>
        <p>Billed monthly after your free trial ends.</p>
        <a class="pk-btn pk-btn-primary" href="/demo/paperkite/signin">Start your free trial</a>
      </article>
      <article class="pk-plan">
        <h2>Yearly</h2>
        <div class="pk-price">$168<span>/ year</span></div>
        <p>Two months free compared with monthly billing.</p>
        <a class="pk-btn" href="/demo/paperkite/signin">Start your free trial</a>
      </article>
    </div>
    <p class="pk-small">Prices in US dollars. The trial runs for 14 days from sign-up. After that the plan renews each month or year until it is cancelled.</p>
  `);
  return shell({ title: 'Pricing', body });
}

function helpPage() {
  const body = render(html`
    <nav class="pk-crumb" aria-label="Breadcrumb"><a href="/demo/paperkite/">Paperkite</a> / Help Centre</nav>
    <h1>Help Centre</h1>
    <div class="pk-search">
      <input type="search" placeholder="Search articles" aria-label="Search articles">
    </div>
    <ul class="pk-articles">
      <li><a href="/demo/paperkite/help/cancel-subscription"><strong>How do I cancel my subscription?</strong><span>Billing · Updated 3 November 2026</span></a></li>
      <li><a href="/demo/paperkite/help/billing"><strong>Billing and receipts</strong><span>Billing · Updated 12 October 2026</span></a></li>
      <li><a href="/demo/paperkite/help/change-plan"><strong>Changing your plan</strong><span>Account · Updated 8 September 2026</span></a></li>
      <li><a href="/demo/paperkite/help/getting-started"><strong>Getting started with Paperkite</strong><span>Basics · Updated 1 August 2026</span></a></li>
    </ul>
  `);
  return shell({ title: 'Help Centre', body });
}

function cancelArticlePage() {
  const body = render(html`
    <nav class="pk-crumb" aria-label="Breadcrumb"><a href="/demo/paperkite/">Paperkite</a> / <a href="/demo/paperkite/help">Help Centre</a> / Billing</nav>
    <article class="pk-article">
      <h1>How to cancel your Paperkite subscription</h1>
      <p class="pk-meta">Updated 3 November 2026 · 2 min read</p>
      <p>You can cancel your Paperkite subscription at any time from your account settings. Cancelling stops future renewals. Charges that have already been made are not refunded unless required by law.</p>
      <h2>Steps</h2>
      <ol>
        <li>Sign in to your Paperkite account.</li>
        <li>Open Settings from the left-hand menu.</li>
        <li>Select Billing.</li>
        <li>Choose Change plan.</li>
        <li>Select Cancel subscription and press Continue.</li>
        <li>Tell us why you are leaving (required).</li>
        <li>Press Confirm cancellation.</li>
      </ol>
      <p>You will receive a confirmation email within a few minutes. If it does not arrive, check your spam folder before contacting support.</p>
      <h2>If you cannot sign in</h2>
      <p>Contact our support team by chat, Monday to Friday, 9:00–17:00, or email <span class="pk-mono">support@paperkite.example</span>. Replies usually arrive within one business day.</p>
    </article>
  `);
  return shell({ title: 'How to cancel your Paperkite subscription', body });
}

function stubArticlePage(slug) {
  const stub = STUBS[slug];
  if (!stub) return null;
  const content = stub.body.map(([tag, text]) => (tag === 'h2' ? html`<h2>${text}</h2>` : html`<p>${text}</p>`));
  const body = render(html`
    <nav class="pk-crumb" aria-label="Breadcrumb"><a href="/demo/paperkite/">Paperkite</a> / <a href="/demo/paperkite/help">Help Centre</a> / ${stub.title}</nav>
    <article class="pk-article">
      <h1>${stub.title}</h1>
      <p class="pk-meta">Updated ${stub.updated} · 2 min read</p>
      ${content}
    </article>
  `);
  return shell({ title: stub.title, body });
}

function signinPage() {
  const body = render(html`
    <div class="pk-signin-wrap">
      <h1>Sign in to Paperkite</h1>
      <p class="pk-lede">Welcome back. Enter your email address and password to continue.</p>
      <form class="pk-form" action="/demo/paperkite/signin" method="get">
        <label>Email address <input type="email" name="email" autocomplete="off"></label>
        <label>Password <input type="password" name="password" autocomplete="off"></label>
        <button class="pk-btn pk-btn-primary" type="submit">Sign in</button>
      </form>
      <p class="pk-small">This is a demonstration page. No account is created and no sign-in is processed here.</p>
    </div>
  `);
  return shell({ title: 'Sign in', body });
}

export function renderDemoPage(page, slug = '') {
  switch (page) {
    case 'home': return homePage();
    case 'pricing': return pricingPage();
    case 'help': return helpPage();
    case 'cancel': return cancelArticlePage();
    case 'article': return stubArticlePage(slug);
    case 'signin': return signinPage();
    default: return null;
  }
}
