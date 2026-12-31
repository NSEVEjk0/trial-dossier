/* In-page inspection. Everything here runs inside the browser and returns
 * plain data: visible text, links, buttons, headings and list structures. */
export async function inspectPage(page) {
  return page.evaluate(() => {
    const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const bodyText = clean(document.body ? document.body.innerText : '').slice(0, 14000);

    const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
      .slice(0, 30)
      .map((el) => clean(el.innerText || el.textContent))
      .filter(Boolean)
      .map((t) => t.slice(0, 160));

    const links = [];
    for (const anchor of Array.from(document.querySelectorAll('a[href]'))) {
      const href = anchor.href;
      if (!/^https?:/i.test(href)) continue;
      const label = clean(anchor.innerText || anchor.getAttribute('aria-label') || anchor.getAttribute('title') || '').slice(0, 140);
      links.push({ text: label, href });
      if (links.length >= 250) break;
    }

    const buttons = [];
    const buttonEls = document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]');
    for (const el of Array.from(buttonEls)) {
      const label = clean(el.innerText || el.value || el.getAttribute('aria-label') || '').slice(0, 120);
      if (label) buttons.push({ text: label });
      if (buttons.length >= 80) break;
    }

    const lists = [];
    for (const list of Array.from(document.querySelectorAll('ol, ul'))) {
      if (list.closest('nav, header, footer, [role="navigation"], [role="menu"]')) continue;
      const items = Array.from(list.querySelectorAll(':scope > li'))
        .map((li) => clean(li.innerText || li.textContent))
        .filter(Boolean)
        .map((t) => t.slice(0, 260))
        .slice(0, 16);
      if (items.length === 0 || items.length > 16) continue;
      let heading = '';
      const container = list.closest('section, article, main, div');
      if (container) {
        const headingEl = container.querySelector('h1, h2, h3, h4');
        if (headingEl) heading = clean(headingEl.innerText || headingEl.textContent).slice(0, 180);
      }
      if (!heading) {
        const allHeadings = Array.from(document.querySelectorAll('h1, h2, h3, h4'));
        for (const candidate of allHeadings) {
          if (candidate.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING) {
            heading = clean(candidate.innerText || candidate.textContent).slice(0, 180);
          }
        }
      }
      lists.push({ heading, items });
      if (lists.length >= 20) break;
    }

    return {
      url: location.href,
      title: document.title || '',
      text: bodyText,
      headings,
      links,
      buttons,
      lists,
      passwordFields: document.querySelectorAll('input[type="password"]').length,
      textFields: document.querySelectorAll('input[type="email"], input[type="text"], input[type="tel"]').length,
      forms: document.querySelectorAll('form').length,
      metaDescription: (document.querySelector('meta[name="description"]')?.content || '').slice(0, 300),
    };
  });
}
