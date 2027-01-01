import { domainToASCII } from 'node:url';
import { createRequire } from 'node:module';
import { EMAIL_RE } from '../src/input.js';

const require = createRequire(import.meta.url);
type FieldRenderer = (name: 'notificationField', props: ReturnType<typeof fieldProps>) => { content: string };

const limit = 200;
export const error = 'Проверьте email для уведомлений. Укажите один адрес, например name@example.ru.';
const control = /[\p{Cc}\p{Cf}]/u;

export function parse(value?: unknown): string | null {
  if (value === undefined) return '';
  if (typeof value !== 'string' || control.test(value)) return null;
  const raw = value.trim().toLowerCase();
  if (!raw) return '';
  if (raw.length > limit || !EMAIL_RE.test(raw)) return null;
  const [local, host] = raw.split('@');
  if (!local || !host || local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..') ||
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return null;
  // Validate the host before IDN conversion so URL syntax cannot be stripped
  // from an invalid address and accidentally select a different recipient.
  if (!/^[\p{L}\p{N}.-]+$/u.test(host) || /\.\d+$/.test(host)) return null;
  const domain = domainToASCII(host);
  if (!domain || domain.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  const email = local + '@' + domain;
  return email.length <= limit ? email : null;
}

export function fieldProps(value?: unknown) {
  const text = typeof value === 'string' && value.length <= limit && !control.test(value) ? value : '';
  return { text, limit };
}

export function field(value?: unknown) {
  const reactScreen: FieldRenderer = require('./view.cts').helpers.reactScreen;
  return reactScreen('notificationField', fieldProps(value));
}
