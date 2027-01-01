import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import type { Owner, ownerAccess } from './access.mts';
import * as roles from './roles.mts';
import type { Identity, Session } from './sessions.mts';

type LocalRole = Exclude<roles.Role, 'admin'>;
type Application = Record<string, unknown> | null;
type Inbox = { application?: Application };
type Profile = Inbox & { owner: Owner; version: string; hash: string | null };
type Options = {
  access: Pick<ReturnType<typeof ownerAccess>, 'login' | 'current'>;
  profiles?: {
    get(role: LocalRole): Profile | null | undefined;
    set(role: LocalRole, value: Profile): void;
  } | null;
  expire(role: LocalRole): void;
};
type ManageRequest<Response> = {
  session: Pick<Session, 'role' | 'identity' | 'token'>;
  post: boolean;
  b: Record<string, string>;
  send(status: number, body?: string, type?: string): Response;
  redirect(to: string): Response;
};
type Markup = { content: string };
type Renderer = {
  frame(title: string, body: Markup, token: string, canCreate: boolean, role: 'admin'): string;
  reactScreen(name: 'issuedAccess' | 'accountAccess', props: Record<string, unknown>): Markup;
};
const require = createRequire(import.meta.url);

// The production identity is checked by access.mts and can only ever be admin.
// Local review identities have fixed logins. Only a fresh owner-issued secret
// grants access, and each request also checks the owner's current access epoch.
const local = roles.names.filter((role): role is LocalRole => !!roles.loginName(role));
const localRole = (value: unknown): value is LocalRole => local.some(role => role === value);
const sameOwner = (a?: Owner, b?: Owner) => !!a && !!b && a.id === b.id && a.epoch === b.epoch;
function principal(user: Identity): Owner | undefined {
  if (user.role !== 'admin') return user.owner;
  return user.epoch == null ? undefined : { id: user.id, epoch: user.epoch };
}
// These are 256-bit random machine credentials, never human-chosen passwords.
const hash = (secret: string) => createHash('sha256').update(secret).digest();
const allowedFields = new Set(['role', 'token', 'action', 'version']);

export function create({ access, profiles, expire }: Options) {
  const read = (role: LocalRole, owner: Owner | undefined) => {
    const row = profiles?.get(role);
    return sameOwner(row?.owner, owner) ? row : null;
  };
  async function current(identity: Identity) {
    if (identity.role === 'admin') return access.current({ id: identity.id, epoch: identity.epoch });
    const owner = principal(identity);
    if (!owner || !localRole(identity.role) || !await access.current(owner)) return false;
    const row = read(identity.role, owner);
    return !!row?.hash && row.version === identity.version;
  }
  async function login(phone: string, password: string): Promise<Identity | null> {
    const role = local.find(name => roles.loginName(name) === phone?.trim());
    if (!role) {
      const owner = await access.login(phone, password);
      return owner && { id: owner.id, epoch: owner.epoch, role: 'admin' };
    }
    const row = profiles?.get(role);
    const expected = row?.hash ? Buffer.from(row.hash, 'hex') : Buffer.alloc(32);
    if (!timingSafeEqual(hash(password || ''), expected) || !row?.hash) return null;
    const user = { id: roles.loginName(role), role, version: row.version, owner: row.owner };
    return await current(user) ? user : null;
  }
  // One applicant principal, one isolated application. Reload on every access
  // so separate sessions see changes immediately and stale form IDs are checked.
  function applicationBox(identity: Identity, localBox?: Inbox) {
    if (identity.role !== 'applicant' && !roles.staff(identity.role)) return;
    const record = () => read('applicant', principal(identity));
    return {
      // Admin role switches share their own inbox. A live applicant has
      // no staff reader for a form stored only in their personal session.
      get sessionOnly() { return !!identity.live && !!localBox && !record()?.hash; },
      get() {
        const row = record();
        return row?.hash ? row.application : localBox?.application || null;
      },
      set(data: Application) {
        const row = record();
        if (!row?.hash && localBox) {
          localBox.application = data || null;
          return;
        }
        if (!row?.hash || !profiles) throw Error('APPLICANT_UNAVAILABLE');
        profiles.set('applicant', { ...row, application: data || null });
      }
    };
  }
  function manage<Response>({ session, post, b, send, redirect }: ManageRequest<Response>) {
    if (session.role !== 'admin' || session.identity.role !== 'admin') return send(403);
    const owner = principal(session.identity);
    if (!profiles || !owner?.id) return send(503);
    const { frame, reactScreen }: Renderer = require('./view.cts').helpers;
    if (post) {
      if (!localRole(b.role) || (b.action !== 'issue' && b.action !== 'revoke') ||
        Object.keys(b).some(k => !allowedFields.has(k))) return send(400);
      const prior = read(b.role, owner);
      if (b.version !== (prior?.version || 'none') || b.action === 'revoke' && !prior?.hash)
        return send(409, 'Доступ уже изменился. Обновите страницу.', 'text/plain');
      const password = b.action === 'issue' ? randomBytes(32).toString('base64url') : null;
      profiles.set(b.role, {
        owner, version: randomUUID(), hash: password ? hash(password).toString('hex') : null,
        application: prior?.application || null
      });
      expire(b.role);
      if (!password) return redirect('/roles');
      return send(200, frame('Пароль выдан', reactScreen('issuedAccess', {
        title: roles.title(b.role), login: roles.loginName(b.role), password, account: { role: b.role }
      }), session.token, true, 'admin'));
    }
    const accounts = local.map(role => {
      const row = read(role, owner);
      return { role, title: roles.title(role), login: roles.loginName(role), open: !!row?.hash, version: row?.version || 'none' };
    });
    return send(200, frame('Управление доступом', reactScreen('accountAccess', {
      token: session.token, accounts
    }), session.token, true, 'admin'));
  }
  return { login, current, applicationBox, manage };
}
