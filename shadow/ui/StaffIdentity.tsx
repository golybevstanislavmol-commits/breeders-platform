export type IdentityProps = {
  name: string;
  main: boolean;
  href?: string;
  kennel?: string;
  note?: string;
};

export function Identity({ name, main, href, kennel, note }: IdentityProps) {
  return <div className="sl-name">
    {href ? <a className={main ? 'sl-target' : 'sl-person'} href={href}>{name}</a> : <b>{name}</b>}
    {kennel && <small className="sl-kennel">{kennel}</small>}
    {note && <small>{note}</small>}
  </div>;
}
