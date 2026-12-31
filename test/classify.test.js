import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../src/config.js';
import { htmlToText, decodeEntities, extractLinksFromHtml, extractTextUrls } from '../src/mail/text.js';
import {
  normalizeAgentMailMessage, parseAddress, cleanSubject, parseForwardedBlock, parseDateValue,
} from '../src/mail/forward.js';
import {
  analyzeMessage, findDates, findAmounts, extractTrialDays, rankLinks, sentencesWithPositions, extractMerchant,
} from '../src/mail/classify.js';

const PUBLIC_URL = 'https://dossier.test';

function fixtureRaw(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', 'mail', name), 'utf8').replaceAll('{{PUBLIC_URL}}', PUBLIC_URL));
}

function analyzeFixture(name) {
  return analyzeMessage(normalizeAgentMailMessage(fixtureRaw(name)));
}

test('htmlToText turns markup into readable sentences and decodes entities', () => {
  const text = htmlToText('<style>.x{color:red}</style><p>Hello &amp; welcome.</p><ul><li>First</li><li>Second</li></ul><script>alert(1)</script>');
  assert.match(text, /Hello & welcome\./);
  assert.match(text, /• First/);
  assert.match(text, /• Second/);
  assert.doesNotMatch(text, /alert|color:red/);
  assert.equal(decodeEntities('5 &lt; 6 &amp; &#8364;5'), '5 < 6 & €5');
});

test('link extraction reads anchors and plain-text URLs', () => {
  const links = extractLinksFromHtml('<a href="https://a.test/cancel">Cancel plan</a> <a href="mailto:x@y.test">Mail</a> <a href="/relative">Rel</a>', 'https://a.test/');
  assert.equal(links.length, 2);
  assert.deepEqual(links.map((link) => link.url), ['https://a.test/cancel', 'https://a.test/relative']);
  assert.equal(links[0].text, 'Cancel plan');
  const textUrls = extractTextUrls('Open https://b.test/help/cancel, then continue.');
  assert.equal(textUrls[0].url, 'https://b.test/help/cancel');
});

test('addresses, subjects and dates are parsed', () => {
  assert.deepEqual(parseAddress('Paperkite <hello@paperkite.example>'), { name: 'Paperkite', address: 'hello@paperkite.example' });
  assert.deepEqual(parseAddress('billing@paperkite.example'), { name: '', address: 'billing@paperkite.example' });
  assert.equal(cleanSubject('Fwd: Re: Your Paperkite receipt'), 'Your Paperkite receipt');
  const dates = findDates('Your trial runs until 31 December 2026 and renews on 2027-01-31.');
  assert.deepEqual(dates.map((item) => item.iso), ['2026-12-31T00:00:00.000Z', '2027-01-31T00:00:00.000Z']);
  assert.equal(findDates('This 31 February 2026 date does not exist').length, 0);
  assert.equal(parseDateValue('Thu, 17 Dec 2026 10:24:00 +0000'), '2026-12-17T10:24:00.000Z');
  assert.equal(parseDateValue('17 December 2026, 10:24:00'), '2026-12-17T10:24:00.000Z');
});

test('a Gmail-style forward is read for its original sender, subject and date', () => {
  const forward = parseForwardedBlock([
    'Forwarding this for the record.',
    '',
    '---------- Forwarded message ---------',
    'From: Northlight Billing <billing@northlight.example>',
    'Date: Tue, 5 May 2026 09:30:00 +0000',
    'Subject: Fwd: Your Northlight receipt',
    'To: me@example.com',
    '',
    'You have been charged $12.50 for Northlight Pro.',
  ].join('\n'));
  assert.ok(forward);
  assert.equal(forward.parsedFrom.address, 'billing@northlight.example');
  assert.equal(forward.parsedFrom.name, 'Northlight Billing');
  assert.equal(forward.subject, 'Your Northlight receipt');
  assert.equal(forward.date, '2026-05-05T09:30:00.000Z');
  assert.match(forward.content, /charged \$12\.50/);

  const message = normalizeAgentMailMessage({
    message_id: 'fwd-1',
    inbox_id: 'agent@agentmail.test',
    thread_id: 't-1',
    timestamp: '2026-05-06T08:00:00.000Z',
    from: 'Owner <owner@gmail.com>',
    to: ['agent@agentmail.test'],
    subject: 'Fwd: Your Northlight receipt',
    text: [
      'Forwarding this for the record.',
      '',
      '---------- Forwarded message ---------',
      'From: Northlight Billing <billing@northlight.example>',
      'Date: Tue, 5 May 2026 09:30:00 +0000',
      'Subject: Your Northlight receipt',
      'To: me@example.com',
      '',
      'You have been charged $12.50 for Northlight Pro.',
    ].join('\n'),
  });
  assert.equal(message.forwarded, true);
  assert.equal(message.fromAddr, 'billing@northlight.example');
  assert.equal(message.sentAt, '2026-05-05T09:30:00.000Z');
  const analysis = analyzeMessage(message);
  assert.equal(analysis.category, 'charge_receipt');
  assert.equal(analysis.merchant.name, 'Northlight');
  assert.equal(analysis.merchant.domain, 'northlight.example');
  assert.equal(analysis.amount.cents, 1250);
  assert.equal(analysis.amount.currency, 'USD');
});

test('the welcome message is read as a trial with its terms and end date', () => {
  const analysis = analyzeFixture('01-paperkite-welcome.json');
  assert.equal(analysis.category, 'trial_started');
  assert.equal(analysis.merchant.name, 'Paperkite');
  assert.equal(analysis.merchant.domain, 'paperkite.example');
  assert.equal(analysis.trialDays, 14);
  assert.equal(analysis.trialEndAt, '2026-12-31T00:00:00.000Z');
  assert.equal(analysis.trialEndSource, 'stated in the message');
  assert.equal(analysis.amount.cents, 1800);
  assert.equal(analysis.amount.currency, 'USD');
  assert.match(analysis.product, /Paperkite Monthly/);
  assert.ok(analysis.promises.some((item) => /Cancelling before the trial ends/.test(item.text)));
  assert.ok(analysis.promises.some((item) => /You can cancel at any time/.test(item.text)));
  assert.equal(analysis.cancelLinks[0].url, `${PUBLIC_URL}/demo/paperkite/`);
  // A link that leaves the merchant's domain is recorded but ranks below the
  // threshold used to choose a walkthrough start (the demonstration loader
  // supplies the starting address for the built-in demonstration website).
  assert.ok(analysis.cancelLinks[0].score < 3);
});

test('the ending notice is read as a trial ending with the stated date', () => {
  const analysis = analyzeFixture('02-paperkite-ending-notice.json');
  assert.equal(analysis.category, 'trial_ending');
  assert.equal(analysis.trialEndAt, '2026-12-31T00:00:00.000Z');
  assert.equal(analysis.trialEndSource, 'stated in the message');
  assert.match(analysis.trialEndSentence, /31 December 2026/);
});

test('the receipt is read as a charge with the amount and merchant', () => {
  const analysis = analyzeFixture('03-paperkite-receipt.json');
  assert.equal(analysis.category, 'charge_receipt');
  assert.equal(analysis.amount.cents, 1800);
  assert.equal(analysis.amount.currency, 'USD');
  assert.match(analysis.amount.sentence, /charged \$18\.00/);
  assert.equal(analysis.merchant.name, 'Paperkite');
  assert.ok(analysis.confidence >= 0.8);
});

test('cancellation confirmations and requests are recognised', () => {
  const confirmed = analyzeMessage(normalizeAgentMailMessage({
    message_id: 'c-1', inbox_id: 'a', from: 'Paperkite <billing@paperkite.example>', to: ['a'],
    timestamp: '2027-01-02T10:00:00.000Z', subject: 'Your subscription has been cancelled',
    text: 'Your subscription has been cancelled. You will not be charged again.',
  }));
  assert.equal(confirmed.category, 'cancellation_confirmed');

  const requested = analyzeMessage(normalizeAgentMailMessage({
    message_id: 'c-2', inbox_id: 'a', from: 'Paperkite <support@paperkite.example>', to: ['a'],
    timestamp: '2027-01-02T10:00:00.000Z', subject: 'Re: Cancellation request',
    text: 'We have received your cancellation request. Our team will process it within two business days.',
  }));
  assert.equal(requested.category, 'cancellation_requested');
});

test('unrelated mail is left as other', () => {
  const analysis = analyzeMessage(normalizeAgentMailMessage({
    message_id: 'o-1', inbox_id: 'a', from: 'A Friend <friend@example.test>', to: ['a'],
    timestamp: '2026-12-20T12:00:00.000Z', subject: 'Dinner on Saturday?',
    text: 'Are you free for dinner on Saturday? Let me know before Friday.',
  }));
  assert.equal(analysis.category, 'other');
});

test('amounts prefer the sentence that describes a charge', () => {
  const amounts = findAmounts('Save $20 today. Your plan renews at $9.99 per month. Amount charged: $19.98.');
  assert.equal(amounts[0].cents, 1998);
  assert.equal(amounts[0].currency, 'USD');
  const euro = findAmounts('Total due: 7.50 EUR');
  assert.equal(euro[0].currency, 'EUR');
  assert.equal(euro[0].cents, 750);
});

test('trial length and sentence splitting handle common forms', () => {
  assert.equal(extractTrialDays('Start a 7-day free trial today'), 7);
  assert.equal(extractTrialDays('Your free trial is for 30 days.'), 30);
  assert.equal(extractTrialDays('Welcome to a fourteen-day free trial'), 14);
  assert.equal(extractTrialDays('No trial mentioned here'), null);
  const sentences = sentencesWithPositions('The price is $18.00 per month. Cancel before 31 December 2026! Thanks.');
  assert.equal(sentences.length, 3);
  assert.equal(sentences[0].text, 'The price is $18.00 per month.');
});

test('link ranking prefers account and cancel links over mailing-list and external links', () => {
  const ranked = rankLinks([
    { url: 'https://mail.example.test/unsubscribe?list=news', text: 'Unsubscribe from our newsletter' },
    { url: 'https://other.test/cancel', text: 'Cancel subscription' },
    { url: 'https://paperkite.example/help/cancel', text: 'How do I cancel my subscription?' },
    { url: 'https://paperkite.example/account/billing', text: 'Manage your subscription' },
    { url: 'https://paperkite.example/privacy', text: 'Privacy' },
  ], { merchantDomain: 'paperkite.example', senderDomain: 'paperkite.example' });
  assert.equal(ranked[0].url, 'https://paperkite.example/help/cancel');
  const external = ranked.find((item) => item.url === 'https://other.test/cancel');
  assert.ok(external.score < ranked[1].score);
  const newsletter = ranked.find((item) => item.url.includes('unsubscribe?list'));
  assert.ok(newsletter.score < 0);
});

test('merchant names are recovered when mail is sent from a freemail address or a payment processor', () => {
  const freemail = extractMerchant({
    fromName: 'Billing', fromAddr: 'billing@gmail.com',
    subject: 'Your receipt from Acme Cloud', content: 'You have been charged $25.00 for Acme Cloud Pro.',
  });
  assert.equal(freemail.name, 'Acme Cloud');
  assert.equal(freemail.domain, null);

  const processor = extractMerchant({
    fromName: 'Stripe', fromAddr: 'receipts@stripe.com',
    subject: 'Your receipt from Northwind', content: 'Your receipt from Northwind for $9.00.',
  });
  assert.equal(processor.name, 'Northwind');
  assert.equal(processor.source, 'processor');
  assert.equal(processor.domain, null);
});
