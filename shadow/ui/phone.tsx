import { useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { digits, freeText, normalize, parse, type Phone } from '../phoneRules.mts';

type Reset = (value?: string) => void;
type Field = { input: HTMLInputElement; mode: string; hint: HTMLElement };
const bound = new WeakMap<HTMLInputElement, Reset>();
const rejected = 'Номер не вставлен. Проверьте код страны и количество цифр.';

// Keep the actual input in its server form for autofill, IME and the
// recipient / lookup handlers. Synchronise it before they see each edit.
function PhoneField({ input, mode, hint }: Field) {
  const [feedback, setFeedback] = useState('');
  useLayoutEffect(() => {
    hint.hidden = !feedback;
    if (feedback && !input.validity.valid) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }, [hint, input, feedback]);

  useLayoutEffect(() => {
    const listener = new AbortController();
    const { signal } = listener;
    const recipient = mode === 'recipient';
    if (recipient) {
      // Validate the complete paste. A native maxlength can silently cut off
      // the last digit and turn an invalid paste into another valid number.
      input.removeAttribute('maxlength');
      input.placeholder = '+7 (999) 000-00-00';
      input.autocomplete = 'section-recipient tel';
    }
    if (input.name === 'recipientPhone') {
      const choice = input.form?.elements.namedItem('recipient');
      if (choice) {
        const sync = () => {
          input.disabled = !(choice instanceof RadioNodeList || choice instanceof HTMLSelectElement ||
            choice instanceof HTMLInputElement) || choice.value !== 'other';
          input.required = !input.disabled;
        };
        input.form!.addEventListener('change', sync, { signal });
        sync();
      }
    }

    let previous = '', start = 0, end = 0;
    function showError() {
      setFeedback(input.validity.valueMissing ? 'Введите телефон.' : input.validationMessage);
    }
    function apply(result: Phone) {
      input.value = previous = result.display;
      const incomplete = recipient && !previous.startsWith('+7')
        ? 'Введите номер с кодом страны.' : 'Введите 10 цифр после +7.';
      input.setCustomValidity(mode === 'search' ? '' : result.error || (result.number || !previous ? '' : incomplete));
      setFeedback(result.error || '');
    }
    function acceptPlain(value: string) {
      previous = value;
      input.setCustomValidity('');
      setFeedback('');
    }
    function reset(value = '') {
      if (freeText(value, mode)) { input.value = value; acceptPlain(value); return; }
      const result = parse(value, recipient);
      if (result) apply(result);
      else {
        // Keep an unrecognised saved contact visible for manual correction.
        input.value = previous = value;
        input.setCustomValidity('Проверьте номер телефона.');
        showError();
      }
    }
    bound.set(input, reset);
    reset(input.value);
    input.addEventListener('invalid', showError, { signal });
    input.addEventListener('blur', () => { if (input.value) showError(); }, { signal });
    input.addEventListener('beforeinput', () => {
      start = input.selectionStart ?? 0;
      end = input.selectionEnd ?? start;
    }, { signal });
    input.addEventListener('input', event => {
      const edit = event instanceof InputEvent ? event : undefined;
      let value = input.value, caret = input.selectionStart ?? value.length;
      if (freeText(value, mode)) return acceptPlain(value);
      if (edit?.inputType === 'insertFromPaste' && (previous === '+' || previous === '+7') &&
          start === previous.length && value.startsWith(previous)) {
        const pasted = value.slice(previous.length);
        if (normalize(pasted, recipient)) value = pasted;
      }
      // Backspace or Delete beside a mask separator should erase a digit.
      if (start === end && edit && /^deleteContent(Backward|Forward)$/.test(edit.inputType) &&
          digits(value) === digits(previous) && value !== '') {
        const next = previous.slice(start).search(/\d/);
        const at = edit.inputType === 'deleteContentBackward'
          ? previous.slice(0, start).search(/\d\D*$/)
          : next < 0 ? -1 : start + next;
        if (at > 1 && at < previous.length) {
          value = previous.slice(0, at) + previous.slice(at + 1);
          caret = at;
        }
      }
      const result = parse(value, recipient);
      if (!result) {
        const single = edit?.inputType === 'insertText' && edit.data?.length === 1;
        if (!single && (start === 0 && end === previous.length || edit?.inputType === 'insertReplacementText')) {
          // Rejecting a full replacement must also invalidate duplicate lookup.
          reset();
          setFeedback(rejected);
          return;
        }
        input.value = previous;
        input.setSelectionRange(start, end);
        event.stopImmediatePropagation();
        if (!single) setFeedback(rejected);
        return;
      }
      // Preserve the distance to the last digit across mask reformatting.
      const right = digits(value.slice(caret)).length;
      apply(result);
      let pos = input.value.length;
      for (let n = right; n > 0 && pos;) if (/\d/.test(input.value.charAt(--pos))) n--;
      input.setSelectionRange(pos, pos);
    }, { signal });
    input.addEventListener('change', () => {
      if (input.value !== previous) input.dispatchEvent(new Event('input', { bubbles: true }));
    }, { signal });
    return () => { listener.abort(); bound.delete(input); };
  }, [input, mode]);
  return <>{feedback}</>;
}

function attach(input: HTMLInputElement, mode = 'number'): Reset {
  const reset = bound.get(input);
  if (reset) return reset;
  const hint = document.createElement('small');
  const id = 'df-' + (input.name || input.id) + '-hint';
  hint.id = id;
  for (let i = 1; document.getElementById(hint.id); i++) hint.id = id + '-' + i;
  hint.className = 'df-warning';
  hint.setAttribute('role', 'status');
  input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), hint.id].filter(Boolean).join(' '));
  const row = mode === 'search' && input.closest('.search, .df-row');
  (row || input).after(hint);
  flushSync(() => createRoot(hint).render(<PhoneField input={input} mode={mode} hint={hint} />));
  return bound.get(input)!;
}

function bind(root: ParentNode) {
  for (const input of root.querySelectorAll<HTMLInputElement>('input[data-phone],input[type="tel"]')) {
    if (input.readOnly) continue;
    const recipient = input.name === 'recipientPhone' || input.name === 'r_phone';
    attach(input, recipient ? 'recipient' : input.dataset.phone);
  }
}

function mount(form: HTMLFormElement) {
  const buyer = attach(form.querySelector<HTMLInputElement>('input[name=phone]')!, 'number');
  const other = attach(form.querySelector<HTMLInputElement>('input[name=r_phone]')!, 'recipient');
  const search = form.querySelector<HTMLInputElement>('#df-client');
  if (search) attach(search, 'search');
  return {
    reset() { buyer(); other(); },
    fromSearch(text: string) { buyer(normalize(text) || ''); }
  };
}

const service = { parse, normalize, mount, bind };
declare global {
  interface Window { deskPhone: typeof service }
}
window.deskPhone = service;
window.deskPhone.bind(document);
