import type { ChangeEventHandler, KeyboardEventHandler } from 'react';

type SearchProps = {
  q: string;
  prompt: string;
  shortPrompt?: string;
  onChange?: ChangeEventHandler<HTMLInputElement>;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  onClear?: () => void;
};

// The server and the hydrated search field must agree even on a narrow screen.
// The shorter placeholder is installed only after hydration.
export function StaffSearch({ q, prompt, shortPrompt, onChange, onKeyDown, onClear }: SearchProps) {
  return <>
    <input type="search" name="q" maxLength={120} placeholder={shortPrompt || prompt} aria-label={prompt}
      {...(onChange ? { value: q, onChange } : { defaultValue: q })} onKeyDown={onKeyDown} />
    <button type="button" aria-label="Очистить поиск" data-empty="" hidden={!q} onClick={onClear}>×</button>
  </>;
}
