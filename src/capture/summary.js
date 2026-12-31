import { hostOf, pluralize } from '../util.js';

export const OUTCOME_LABELS = {
  login_required: 'Sign-in required',
  cancel_control_visible: 'Cancellation control visible without an account',
  cancellation_instructions_found: 'Public cancellation instructions found',
  no_public_cancellation_path: 'No public cancellation path found',
  blocked_by_bot_check: 'Automated-access check',
  not_found: 'Page not found',
  page_unreachable: 'Page unreachable',
  capture_failed: 'Walkthrough did not complete',
};

function firstStepQuote(steps) {
  if (!steps || !steps.length) return '';
  const first = String(steps[0]).replace(/[.]+$/, '').slice(0, 170);
  return `“${first}”`;
}

/** Turn the facts of a capture run into short, factual sentences. */
export function summarizeCapture(run) {
  const lines = [];
  const steps = run.steps || [];
  const count = steps.length;
  const instructions = run.instructions || [];
  const host = hostOf(run.startUrl) || 'the starting address';

  switch (run.outcome) {
    case 'login_required': {
      const k = run.loginStepNo || count;
      lines.push(`The walkthrough opened ${host} and recorded ${pluralize(count, 'page')} before reaching a sign-in page at step ${k}. It stopped there because continuing would require an account.`);
      break;
    }
    case 'cancel_control_visible': {
      const k = run.controlStepNo || count;
      const label = run.controlText ? `“${run.controlText}”` : 'a cancellation control';
      lines.push(`At step ${k}, the public page showed a control labelled ${label} without requiring a sign-in. The walkthrough recorded the page and did not activate the control.`);
      break;
    }
    case 'cancellation_instructions_found': {
      const k = run.instructionsStepNo || count;
      const list = instructions[0];
      lines.push(`No cancellation control was reachable without an account. A public help page at step ${k} sets out ${pluralize(list?.steps?.length || 0, 'step')} for cancelling, beginning with ${firstStepQuote(list?.steps)}.`);
      break;
    }
    case 'blocked_by_bot_check': {
      lines.push(`At step ${run.botStepNo || count}, the site presented an automated-access check. The walkthrough stopped and recorded the page as it appeared.`);
      break;
    }
    case 'not_found': {
      lines.push(`Step ${run.notFoundStepNo || count} returned a page-not-found response.`);
      break;
    }
    case 'page_unreachable': {
      lines.push(`The walkthrough could not load ${host}${run.error ? ` (${run.error})` : ''}.`);
      break;
    }
    default: {
      lines.push(`The walkthrough did not complete${run.error ? ` (${run.error})` : ''}.`);
    }
  }

  if (run.outcome === 'login_required' && instructions.length) {
    const list = instructions[0];
    lines.push(`A public help page reached during the same walkthrough lists ${pluralize(list.steps.length, 'step')} for cancelling, beginning with ${firstStepQuote(list.steps)}.`);
  }
  if (run.outcome === 'cancel_control_visible' && instructions.length) {
    const list = instructions[0];
    lines.push(`The same walkthrough also recorded a public list of ${pluralize(list.steps.length, 'step')} for cancelling.`);
  }

  lines.push('The walkthrough used no account, submitted no forms, and activated no cancellation controls.');
  return lines;
}

/** Compact one-line description used in lists and cards. */
export function shortOutcomeLabel(outcome) {
  return OUTCOME_LABELS[outcome] || 'Walkthrough recorded';
}
