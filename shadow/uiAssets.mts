import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createRequire} from 'node:module';

// Only server-rendered markup may pass through a slot unescaped.
export class Markup {
  readonly content: string;
  constructor(content: string) { this.content = content; }
}
const escapes: Record<string, string> = {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'};
function render(value: unknown): string {
  if (value == null || value === false) return '';
  if (value instanceof Markup) return value.content;
  if (Array.isArray(value)) return value.map(render).join('');
  return String(value).replace(/[&<>"']/g, c => escapes[c]!);
}
export function html(parts: TemplateStringsArray, ...values: unknown[]) {
  return new Markup(parts.reduce((s, text, i) => s + render(values[i - 1]) + text, ''));
}

export function read(name: string) {
  return readFileSync(join(import.meta.dirname, 'dist', name + '.js'), 'utf8');
}

const {clientScripts}: {clientScripts(sources: string[], nonce?: string | null): string} =
  createRequire(import.meta.url)('./dist/server.cjs');
function clients(sources: string[], nonce?: string | null) {
  return new Markup(clientScripts(sources, nonce));
}
export function entry(src: string, nonce?: string) {
  return clients([src], nonce);
}
export function addressScripts(nonce: string) {
  return clients(['/deskAddress.js?v=2', '/deliveryCheckout.js?v=3', '/shopCheckout.js'], nonce);
}
export function scripts(src: string, nonce: string) {
  return clients(['/uiRuntime.js', src], nonce);
}

// A standalone screen may supply its runtime. Full pages always load one
// copy before the first deferred screen script under the response nonce.
export function workspace(body: string, nonce?: string | null) {
  const head = clients(['/uiRuntime.js', '/workspace.js'], nonce);
  return body.replace(/<script src="\/uiRuntime\.js"(?: nonce="[\w-]+")? defer(?:="")?><\/script>/g, '')
    .replace('<head>', () => '<head>' + head.content);
}
