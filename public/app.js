/* Progressive enhancements for the Trial Dossier interface.
 * The site works without JavaScript; this file adds copy buttons, the
 * mailbox check button, starting a walkthrough and polling its progress. */
(() => {
  'use strict';

  document.addEventListener('click', (event) => {
    const copyButton = event.target.closest('[data-copy]');
    if (copyButton) {
      copyValue(copyButton);
      return;
    }
    const printButton = event.target.closest('[data-print]');
    if (printButton) {
      window.print();
      return;
    }
    const captureButton = event.target.closest('[data-run-capture]');
    if (captureButton) {
      startCapture(captureButton);
      return;
    }
    const syncButton = event.target.closest('[data-run-sync]');
    if (syncButton) {
      syncMailbox(syncButton);
      return;
    }
    const archiveButton = event.target.closest('[data-run-archive]');
    if (archiveButton) {
      runPartnerAction(archiveButton, 'archive', 'Archiving to Box…');
      return;
    }
    const memoryButton = event.target.closest('[data-run-memory]');
    if (memoryButton) {
      runPartnerAction(memoryButton, 'memory', 'Adding to the memory…');
    }
  });

  document.addEventListener('submit', (event) => {
    const form = event.target.closest('[data-statement-form]');
    if (form) {
      event.preventDefault();
      submitStatement(form);
    }
  });

  async function copyValue(button) {
    const value = button.getAttribute('data-copy') || '';
    try {
      await navigator.clipboard.writeText(value);
      button.classList.add('is-done');
      window.setTimeout(() => button.classList.remove('is-done'), 1600);
    } catch {
      /* Clipboard access is unavailable; the digest is still shown in the title attribute. */
    }
  }

  async function postJson(url) {
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: '{}',
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      throw new Error((data && (data.message || data.error)) || `The request failed with HTTP ${response.status}.`);
    }
    return data;
  }

  function showInlineMessage(message) {
    let host = document.querySelector('[data-inline-message]');
    if (!host) {
      host = document.createElement('div');
      host.setAttribute('data-inline-message', '');
      host.setAttribute('role', 'status');
      host.className = 'notice notice-warn';
      host.style.marginTop = '14px';
      const parent = document.querySelector('.page-head') || document.querySelector('.main');
      if (parent) parent.appendChild(host);
    }
    host.textContent = message;
  }

  function showLiveBanner(statusUrl) {
    let banner = document.querySelector('[data-capture-live]');
    if (!banner) {
      banner = document.createElement('div');
      banner.setAttribute('data-capture-live', '');
      banner.setAttribute('role', 'status');
      banner.className = 'capture-live';
      const pulse = document.createElement('span');
      pulse.className = 'pulse';
      pulse.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span');
      text.textContent = 'Recording the public cancellation path in a fresh browser profile. This page updates when the walkthrough finishes.';
      banner.append(pulse, text);
      const host = document.querySelector('.case-main') || document.querySelector('.main');
      if (host) host.prepend(banner);
    }
    pollUntilFinished(statusUrl);
  }

  function pollUntilFinished(statusUrl) {
    let attempts = 0;
    const timer = window.setInterval(async () => {
      attempts += 1;
      try {
        const response = await fetch(statusUrl, { credentials: 'same-origin', headers: { accept: 'application/json' } });
        if (response.ok) {
          const data = await response.json();
          if (data.status && data.status !== 'capturing') {
            window.clearInterval(timer);
            window.location.reload();
            return;
          }
        }
      } catch {
        /* keep waiting */
      }
      if (attempts > 120) window.clearInterval(timer);
    }, 1500);
  }

  async function startCapture(button) {
    const caseId = button.getAttribute('data-run-capture');
    if (!caseId) return;
    const original = button.textContent;
    button.classList.add('is-busy');
    button.setAttribute('disabled', '');
    button.textContent = 'Starting the walkthrough…';
    try {
      await postJson(`/api/cases/${encodeURIComponent(caseId)}/capture`);
      showLiveBanner(`/api/cases/${encodeURIComponent(caseId)}`);
      button.textContent = 'Walkthrough in progress…';
    } catch (error) {
      button.classList.remove('is-busy');
      button.removeAttribute('disabled');
      button.textContent = original;
      showInlineMessage(error.message || 'The walkthrough could not be started.');
    }
  }

  async function syncMailbox(button) {
    const original = button.textContent;
    button.classList.add('is-busy');
    button.setAttribute('disabled', '');
    button.textContent = 'Checking the mailbox…';
    try {
      const result = await postJson('/api/sync');
      if (!result.ok) {
        button.classList.remove('is-busy');
        button.removeAttribute('disabled');
        button.textContent = original;
        showInlineMessage(result.message || 'The mailbox check did not complete.');
        return;
      }
      window.location.reload();
    } catch (error) {
      button.classList.remove('is-busy');
      button.removeAttribute('disabled');
      button.textContent = original;
      showInlineMessage(error.message || 'The mailbox check could not be started.');
    }
  }

  async function runPartnerAction(button, action, busyLabel) {
    const caseId = button.getAttribute(`data-run-${action}`);
    if (!caseId) return;
    const original = button.textContent;
    button.classList.add('is-busy');
    button.setAttribute('disabled', '');
    button.textContent = busyLabel;
    try {
      const result = await postJson(`/api/cases/${encodeURIComponent(caseId)}/${action}`);
      if (result && result.ok === false) throw new Error(result.message || 'The action did not complete.');
      window.location.reload();
    } catch (error) {
      button.classList.remove('is-busy');
      button.removeAttribute('disabled');
      button.textContent = original;
      showInlineMessage(error.message || 'The action could not be completed.');
    }
  }

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(new Error('The file could not be read.'));
      reader.readAsDataURL(file);
    });
  }

  async function submitStatement(form) {
    const caseId = form.getAttribute('data-case-id');
    const input = form.querySelector('input[type="file"]');
    const status = form.querySelector('[data-statement-status]');
    const button = form.querySelector('button[type="submit"]');
    const file = input && input.files && input.files[0];
    if (!file) {
      if (status) status.textContent = 'Choose an audio file first.';
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      if (status) status.textContent = 'The file is larger than 20 MB.';
      return;
    }
    if (status) status.textContent = 'Uploading and transcribing with Deepgram…';
    if (button) button.setAttribute('disabled', '');
    try {
      const audioBase64 = await readFileAsBase64(file);
      const response = await fetch(`/api/cases/${encodeURIComponent(caseId)}/statements`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ audioBase64, mime: file.type || 'audio/webm' }),
      });
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (!response.ok || !data || data.ok === false) {
        throw new Error((data && data.message) || `The transcription request failed with HTTP ${response.status}.`);
      }
      window.location.reload();
    } catch (error) {
      if (status) status.textContent = error.message || 'The voice note could not be added.';
      if (button) button.removeAttribute('disabled');
    }
  }

  const liveBanner = document.querySelector('[data-capture-live][data-status-url]');
  if (liveBanner) pollUntilFinished(liveBanner.getAttribute('data-status-url'));
})();
