import { hostPathKey, type EntityRef, type Finding } from '../candidate.js';
import type { ExactReader } from './index.js';
import { companyRef } from './parse.js';

const FORM = /<form\b[\s\S]*?<\/form>/gi;
const FIELD = /<(input|select|textarea)\b([^>]*)>/gi;
const SKIPPED_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image']);
const CAPTCHA =
  /google\.com\/recaptcha|recaptcha\/api\.js|hcaptcha\.com|challenges\.cloudflare\.com\/turnstile/i;

/**
 * A sign-up page's form. Read from the page's HTML; a page with no
 * form states no fields.
 */
export const signUpFormReader: ExactReader = {
  name: 'sign-up-form',
  origin: 'page',
  accepts(document) {
    return document.kind === 'sign_up' && /<form\b/i.test(document.text);
  },
  read(document, context) {
    const key = hostPathKey(document.finalUrl);
    if (key === null) return { findings: [], urls: [], packages: [] };
    const entity: EntityRef = { kind: 'sign_up', key };
    const findings: Finding[] = [
      { entity, attribute: 'belongs_to', value: {}, link: companyRef(context) },
      {
        entity,
        attribute: 'sign_up_url',
        value: { url: document.finalUrl },
        link: null,
      },
    ];
    for (const form of document.text.matchAll(FORM)) {
      for (const field of form[0].matchAll(FIELD)) {
        const [, tag, attributes = ''] = field;
        const name = attribute(attributes, 'name');
        if (name === null) continue;
        const type =
          tag?.toLowerCase() === 'input'
            ? (attribute(attributes, 'type') ?? 'text').toLowerCase()
            : (tag ?? '').toLowerCase();
        if (SKIPPED_TYPES.has(type)) continue;
        findings.push({
          entity,
          attribute: 'form_field',
          value: { name, type, required: /\brequired\b/i.test(attributes) },
          link: null,
        });
      }
    }
    if (CAPTCHA.test(document.text))
      findings.push({
        entity,
        attribute: 'blocker',
        value: { kind: 'captcha' },
        link: null,
      });
    return { findings, urls: [], packages: [] };
  },
};

function attribute(attributes: string, name: string): string | null {
  const match = new RegExp(
    `\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    'i',
  ).exec(attributes);
  if (match === null) return null;
  const value = (match[1] ?? match[2] ?? match[3] ?? '').trim();
  return value === '' ? null : value;
}
