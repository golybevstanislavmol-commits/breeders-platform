import { calendarViews } from './KennelCalendar';
import { inquiryViews } from './KennelInquiries';
import { animalViews } from './KennelAnimals';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { breedingViews } from './KennelBreeding';
import { editorViews } from './KennelEditor';
import { publicViews } from './KennelPublic';
import { EditorAccess, Policy, type Access, type Notice, type Resources } from './KennelShared';

// The shared routes still own queries, input validation, photo visibility and writes.
// Private views compose React nodes until the request-scoped form context is known.
export function kennelViews(resources: Resources, origin: string, nonce: () => string) {
  return {
    siteViews: { helpers: resources.helpers, ...editorViews(resources), ...animalViews(resources), ...publicViews(resources, origin, nonce) },
    breedingViews: { ...breedingViews(resources), ...inquiryViews(resources), ...calendarViews(resources) }
  };
}

export function kennelStyles() {
  return renderToStaticMarkup(<>
    <link rel="stylesheet" href="/v2Base.css" />
    <link rel="stylesheet" href="/style.css" />
    <link rel="stylesheet" href="/kennel-cabinet.css" />
  </>);
}

type EditorPage = { access: Access; origin: string; message?: Notice; prefilled: boolean; body: ReactNode };
export function kennelContent({ access, origin, message, prefilled, body }: EditorPage) {
  return renderToStaticMarkup(<EditorAccess value={access}>
    {message && <p className="kennel-note" role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</p>}
    {prefilled && <p className="kennel-note">Название подставлено из профиля. Его можно изменить для сайта.</p>}
    {body}
    <Policy origin={origin} />
  </EditorAccess>);
}
