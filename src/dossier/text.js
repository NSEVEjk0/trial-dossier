import { formatDate, hostOf } from '../util.js';

/** Statements that bound what any record produced by Trial Dossier can show. */
export const LIMITS = [
  'The walkthrough used no account and entered no credentials. Pages behind a sign-in were recorded only as far as the sign-in page itself; the steps a signed-in customer would see are not part of this record.',
  'The pages shown here are the public pages as they appeared on the date stated. Websites change, and the record covers that date only.',
  'Each file’s SHA-256 digest shows whether the file has changed since it was recorded. A matching digest does not by itself establish what a website showed on an earlier date.',
  'A statement added by the account holder is that person’s own account. The audio is stored and hashed like any other file, and a transcript produced by the transcription service is marked as such; neither is independent evidence.',
  'This record was prepared from the account holder’s own messages and a public website. It is not legal advice, and it does not decide whether a charge can be reversed.',
];

const WALKTHROUGH_NOTE = 'The walkthrough used no account, submitted no forms, and activated no cancellation controls.';

export function purposeParagraphs(model) {
  const c = model.case;
  const when = c.capture_finished_at ? ` on ${formatDate(c.capture_finished_at)}` : '';
  const paragraphs = [
    `This dossier brings together what the account holder’s messages show about a charge from ${c.merchant}, and what the merchant’s publicly reachable cancellation path looked like${when} during a walkthrough performed without an account.`,
    `It was assembled automatically from the messages linked to case ${c.ref} and from that walkthrough. It describes what was observed. It does not decide whether a charge should be reversed, and it is not legal advice.`,
  ];
  if (model.origin === 'demo') {
    paragraphs.push('Demonstration record: the messages in this case come from the sample dataset that ships with the application, and the walkthrough was recorded against the built-in demonstration website. No real account or payment is represented.');
  }
  return paragraphs;
}

export function nextSteps(model) {
  const c = model.case;
  const steps = [];
  const host = hostOf(c.target_url) || c.merchant_domain || c.merchant;
  const instructions = model.instructions && model.instructions[0];
  const supportAddress = model.chargeDoc?.from_addr || model.signupDoc?.from_addr || null;

  if (instructions && instructions.steps && instructions.steps.length) {
    const first = String(instructions.steps[0]).replace(/[.]+$/, '');
    steps.push(`To cancel, sign in to ${c.merchant} yourself and follow the ${instructions.steps.length} steps the merchant publishes in its help article. The first step reads: “${first}.”`);
  } else if (c.capture_outcome === 'login_required') {
    steps.push(`To cancel, sign in to ${c.merchant} at ${host} and continue from the sign-in page recorded here.`);
  } else if (c.capture_outcome === 'cancel_control_visible') {
    steps.push(`A cancellation control was visible without signing in at ${host}. Use the merchant’s own page to continue; this record did not activate the control.`);
  } else if (c.target_url) {
    steps.push(`To cancel, open ${host} yourself and continue from the page recorded in this dossier.`);
  }

  const supportLine = supportAddress
    ? `If you are asking the merchant to refund the charge, send this dossier together with the original messages to ${c.merchant} at ${supportAddress}.`
    : `If you are asking the merchant to refund the charge, send this dossier together with the original messages to ${c.merchant}’s support team.`;
  steps.push(supportLine);

  if (model.cancellationDocs.length) {
    steps.push(`A cancellation message dated ${formatDate(model.cancellationDocs[0].sent_at)} is included in this record. Provide it with the dossier if the charge was made after cancellation was confirmed.`);
  } else {
    steps.push('If you cancelled before the charge and have a confirmation email, contact your card issuer and provide that confirmation together with this record.');
  }

  steps.push('Keep the original messages and this dossier. Any file whose SHA-256 digest matches the manifest has not changed since it was recorded.');
  return steps;
}

export { WALKTHROUGH_NOTE };
