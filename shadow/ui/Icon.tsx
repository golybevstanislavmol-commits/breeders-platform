export type Icons = Record<string, string>;
export function Icon({ paths, name, size }: { paths: Icons; name: string; size: number }) {
  if (!Object.hasOwn(paths, name)) throw Error('UNKNOWN_ICON');
  return <svg width={size} height={size} viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.85"
    strokeLinecap="round" strokeLinejoin="round" fill="none" aria-hidden="true"
    dangerouslySetInnerHTML={{ __html: paths[name]! }} />;
}
