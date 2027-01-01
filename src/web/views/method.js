import { html } from '../../util.js';
import { icon } from './components.js';

const TOC = [
  ['#what', 'What Trial Dossier is'],
  ['#how', 'What the agent does'],
  ['#never', 'What the agent never does'],
  ['#record', 'How a walkthrough is recorded'],
  ['#integrity', 'What the hashes mean'],
  ['#data', 'Where the record lives'],
  ['#limits', 'Limits'],
];

export function renderMethodPage() {
  const body = html`
    <header class="page-head">
      <div class="container">
        <div class="eyebrow">Method</div>
        <h1 class="page-title">How a record is made.</h1>
        <p class="lede">Trial Dossier produces a dated, hash-sealed account of a subscription charge and the public cancellation path that stands beside it. This page describes the procedure in full, including what it deliberately does not do.</p>
      </div>
    </header>

    <div class="container page-body method-grid">
      <nav class="method-toc" aria-label="On this page">
        <span class="eyebrow">On this page</span>
        ${TOC.map(([href, label]) => html`<a href="${href}">${label}</a>`)}
      </nav>

      <div class="prose">
        <section class="prose-section" id="what">
          <div class="prose-num">01</div>
          <h2>What Trial Dossier is</h2>
          <p class="prose-lead">Trial Dossier is a personal agent that runs on a Fly.io Sprite. It reads the messages you forward to its mailbox, keeps a ledger of free trials and their end dates, and opens a case when a subscription charge arrives. For each case it records the merchant’s publicly reachable cancellation path in a fresh browser profile and writes a dossier that brings the messages and the recording together.</p>
          <p>The purpose is narrow. When a charge is unexpected, the account holder usually has three things: messages from the merchant, an idea of what cancelling is supposed to involve, and no clear record of what the website actually asks of a customer today. The dossier puts those three things in one dated document.</p>
        </section>

        <section class="prose-section" id="how">
          <div class="prose-num">02</div>
          <h2>What the agent does</h2>
          <ol class="steps-ol prose-steps">
            <li><strong>Reads the mailbox through a connector.</strong> On a Sprite, the mailbox API key is held by the connector gateway and attached to requests after they leave the Sprite. The key itself never enters the machine, the database or this application’s logs.</li>
            <li><strong>Reads each message.</strong> A new message is classified as a sign-up confirmation, an ending notice, a receipt, a cancellation message, or other correspondence. The agent extracts the merchant, amounts, dates, the sentences that state the terms, and the links that may lead to subscription settings. Forwarded messages are read for the original sender, subject and date.</li>
            <li><strong>Keeps the ledger.</strong> A sign-up message creates an entry with the trial’s end date. An ending notice can correct that date. When a trial is within two days of ending, a reminder is recorded against it.</li>
            <li><strong>Opens a case.</strong> A receipt opens a case, links the relevant messages to it, and chooses a starting address for the walkthrough: a cancellation or account link in the receipt or the sign-up message, or the merchant’s website.</li>
            <li><strong>Walks the public path.</strong> The walkthrough opens the starting address in a fresh browser profile and follows links on the merchant’s own site that relate to cancelling, billing or account settings. It records every page it visits and stops when it meets a sign-in page, an automated-access check or a visible cancellation control.</li>
            <li><strong>Writes the dossier.</strong> Every file is hashed when it is recorded. The dossier can be read in the browser and downloaded as a PDF, and the digests are checked again each time the case is opened.</li>
          </ol>
        </section>

        <section class="prose-section" id="never">
          <div class="prose-num">03</div>
          <h2>What the agent never does</h2>
          <div class="prose-never">
            <ul>
              <li>It does not sign in to any account, store passwords, or reuse cookies from the account holder’s browser.</li>
              <li>It does not submit forms, activate cancellation controls, make payments, or change anything on the merchant’s website.</li>
              <li>It does not contact the merchant, a bank, a card issuer, or any other party on the account holder’s behalf.</li>
              <li>It does not claim that a cancellation was attempted on an earlier date. The record shows only what the messages say and what the walkthrough observed on the day it ran.</li>
              <li>It does not give legal advice or promise that a charge can be reversed.</li>
            </ul>
          </div>
        </section>

        <section class="prose-section" id="record">
          <div class="prose-num">04</div>
          <h2>How a walkthrough is recorded</h2>
          <p>For each page visited, the record holds the address, the page title, the link that was followed to reach it, a screenshot of the visible page, the page source, and the time in UTC. A screen video of the whole walkthrough is recorded alongside them. When a page publishes an ordered list of cancellation steps, the list is copied into the record together with its source address.</p>
          <p>The browser starts with an empty profile: no cookies, no saved passwords, no signed-in sessions. Only links are followed. Nothing is typed, nothing is submitted, and the control that would cancel a subscription is never pressed, even when it is visible on a public page. The walkthrough has a small step limit and a time limit so that it cannot wander across a website.</p>
        </section>

        <section class="prose-section" id="integrity">
          <div class="prose-num">05</div>
          <h2>What the hashes mean</h2>
          <p>Every recorded file is hashed with SHA-256 at the moment it is written: each screenshot, each page source, the screen recording and a manifest that lists them all. The manifest records each file’s name, size, capture time and digest. Each case page recalculates the digests from the files on disk and reports whether they still match.</p>
          <p>A matching digest means the file on disk is byte for byte the file that was recorded. If a file is altered or removed, the case shows the change. A digest does not prove what a website showed on an earlier date; it only shows that the recorded file has not changed since the capture.</p>
        </section>

        <section class="prose-section" id="data">
          <div class="prose-num">06</div>
          <h2>Where the record lives</h2>
          <p>The SQLite database and every recorded file live on the Sprite’s own disk, in the data directory. Outbound network requests go to the mailbox service through the connector gateway and to the merchant’s public website during a walkthrough. Nothing in the record is sent anywhere else.</p>
        </section>

        <section class="prose-section" id="limits">
          <div class="prose-num">07</div>
          <h2>Limits</h2>
          <ul>
            <li>A walkthrough without an account sees only public pages. A cancellation flow that lives entirely behind a sign-in is recorded up to the sign-in page and no further.</li>
            <li>Websites change. The record covers the pages as they appeared on the date stated in the dossier.</li>
            <li>The agent reads messages heuristically. Amounts, dates and terms are taken from the sentences that state them, and the quoted sentence is always included so that the reader can check the reading against the message.</li>
          </ul>
        </section>
      </div>
    </div>

    <section class="band band-ink" aria-labelledby="method-cta-title">
      <div class="container cta-row">
        <div>
          <div class="eyebrow eyebrow-on-dark">See the method in a record</div>
          <h2 class="band-title" id="method-cta-title">Every claim in a dossier leads back to a file or a sentence.</h2>
        </div>
        <div class="cta-actions">
          <a class="btn btn-brass" href="/cases">Read the cases ${icon('arrowRight')}</a>
          <a class="btn btn-ghost-light" href="/">Return to the overview</a>
        </div>
      </div>
    </section>
  `;
  return body;
}
