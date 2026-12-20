// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const sources = [join(__dirname, '..'), join(__dirname, '..', 'local'), join(__dirname, '..', 'styles')]
  .flatMap((dir) => readdirSync(dir).filter((name) => name.endsWith('.css')).map((name) => join(dir, name)));

/** Rules (selector and body) from a stylesheet, ignoring comments. */
function rules(css: string): Array<{ selector: string; body: string }> {
  const found: Array<{ selector: string; body: string }> = [];
  for (const match of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    found.push({ selector: match[1].trim(), body: match[2] });
  }
  return found;
}

describe('focus is not hidden by sticky or fixed bars', () => {
  // No header, demo bar, update notice or toast is sticky or fixed, so a focused control cannot
  // sit behind one and no scroll-padding is needed. Adding one means adding scroll-padding-top
  // (or bottom) equal to its height, and updating this list.
  it('uses fixed positioning only for the dialog backdrops and sticky nowhere', () => {
    const offenders: string[] = [];
    for (const file of sources) {
      for (const { selector, body } of rules(readFileSync(file, 'utf8'))) {
        if (/position:\s*sticky/.test(body)) offenders.push(`${selector} (sticky)`);
        if (/position:\s*fixed/.test(body) && !/^\.modal-backdrop$/.test(selector)) offenders.push(`${selector} (fixed)`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('keeps the update notice in the page flow, above the header', () => {
    const notice = sources.flatMap((file) => rules(readFileSync(file, 'utf8'))).filter((rule) => rule.selector.startsWith('.update-notice'));
    expect(notice.length).toBeGreaterThan(0);
    for (const { body } of notice) expect(body).not.toMatch(/position:\s*(fixed|sticky|absolute)/);
  });
});
