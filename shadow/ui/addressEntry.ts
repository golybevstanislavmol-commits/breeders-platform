import { enter } from './motion';

// Keep the native controls in the checkout form for validation, pricing and drafts.
export function addressEntry(form: HTMLFormElement) {
  const add = form.querySelector<HTMLElement>('#df-add-address');
  const editor = form.querySelector<HTMLDetailsElement>('#df-address-editor');
  if (!add || !editor) return;
  const show = (mode: 'add' | 'editor' | 'saved') => {
    add.hidden = mode !== 'add';
    editor.hidden = mode === 'saved';
    editor.open = mode === 'editor';
  };
  if (editor.open) add.hidden = true;
  add.addEventListener('click', event => {
    event.preventDefault();
    show('editor');
    enter(editor);
    const first = form.querySelector('#df-address-list') ? '#df-full-address' : 'input:not([type=hidden])';
    editor.querySelector<HTMLInputElement>(first)?.focus();
  });
  editor.addEventListener('invalid', () => show('editor'), true);
  return show;
}
