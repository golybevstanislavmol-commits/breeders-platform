'use strict';

// Shared by the Shadow form, duplicate lookup and order submission. Only a
// complete number has a canonical value. Never infer it by clipping a paste.
const deskPhone = (() => {
  const digits = s => s.replace(/\D/g, '');
  function parse(value, recipient = false) {
    if (typeof value !== 'string' || value.length > 80) return null;
    const raw = value.replace(/[\s().\p{Pd}\u2212\u00ad\u200b-\u200f\u2060]/gu, '');
    if (!raw || raw === '+') return {display:raw, number:null};
    if (!/^\+?\d+$/.test(raw)) return null;
    // The delivery form also supports international recipients. They must
    // use an explicit country code so an extra digit cannot change countries.
    if (raw.startsWith('+') && !raw.startsWith('+7')) {
      // Keep an unsupported prefix visible while typing. Dropping the 3
      // from +375… would turn the remaining keystrokes into a different +7.
      if (!recipient || raw.startsWith('+0')) {
        if (raw.length !== 2) return null;
        return {display:raw, number:null, error:recipient ? 'Проверьте код страны.' : 'Для покупателя укажите номер с кодом +7.'};
      }
      if (raw.length > 16) return null;
      return {display:raw, number:raw.length >= 12 ? raw : null};
    }
    // In a pasted (812) … the eight belongs to the area code. A bare
    // initial 8, on the other hand, is the domestic dialling prefix.
    const local = /^\s*\(\d{3,5}\)/.test(value) ? raw : raw.replace(/^(?:\+7|[78])/, '');
    if (local.length > 10) return null;
    let display = '+7';
    if (local) display += ' (' + local.slice(0,3);
    if (local.length > 3) display += ') ' + local.slice(3,6);
    if (local.length > 6) display += '-' + local.slice(6,8);
    if (local.length > 8) display += '-' + local.slice(8);
    return {display, number:local.length === 10 ? '+7'+local : null};
  }
  const normalize = (value, recipient) => parse(value, recipient)?.number || null;

  function attach(input, recipient) {
    const hint = document.createElement('small');
    hint.id = 'df-' + input.name + '-hint';
    hint.className = 'df-warning';
    hint.setAttribute('role','status');
    input.setAttribute('aria-describedby',hint.id);
    input.after(hint);
    let previous = '', start = 0, end = 0;
    const message = 'Введите 10 цифр после +7.';
    function feedback(text) {
      hint.hidden = !text;
      hint.textContent = text;
      if (text && !input.validity.valid) input.setAttribute('aria-invalid','true');
      else input.removeAttribute('aria-invalid');
    }
    function showError() {
      feedback(input.validity.valueMissing ? 'Введите телефон.' : input.validationMessage);
    }
    function set(result) {
      input.value = previous = result.display;
      const incomplete = recipient && !previous.startsWith('+7') ? 'Введите номер с кодом страны.' : message;
      input.setCustomValidity(result.error || (result.number || !previous ? '' : incomplete));
      feedback(result.error || '');
    }
    function reset(value = '') {
      const result = parse(value, recipient);
      if (result) set(result);
      else {
        // Keep an unrecognised saved contact visible for manual correction.
        input.value = previous = value;
        input.setCustomValidity('Проверьте номер телефона.');
        showError();
      }
    }
    reset(input.value);
    input.addEventListener('invalid', showError);
    input.addEventListener('blur', () => { if (input.value) showError(); });
    input.addEventListener('beforeinput', () => {
      start = input.selectionStart;
      end = input.selectionEnd;
    });
    input.addEventListener('input', event => {
      let value = input.value, caret = input.selectionStart;
      if (event.inputType === 'insertFromPaste' && (previous === '+' || previous === '+7')
          && start === previous.length && value.startsWith(previous)) {
        const pasted = value.slice(previous.length);
        if (normalize(pasted,recipient)) value = pasted;
      }
      // Backspace/Delete next to a separator should remove a digit, rather
      // than repeatedly deleting a space that the formatter puts back.
      if (start === end && /^deleteContent(Backward|Forward)$/.test(event.inputType)
          && digits(value) === digits(previous) && value !== '') {
        const at = event.inputType === 'deleteContentBackward'
          ? previous.slice(0,start).search(/\d\D*$/)
          : previous.slice(start).search(/\d/) + start;
        if (at > 1) {
          value = previous.slice(0,at) + previous.slice(at+1);
          caret = at;
        }
      }
      const result = parse(value,recipient);
      if (!result) {
        // A rejected replacement must not leave the old number ready to
        // submit. Let the lookup listener clear any pending duplicate.
        const single = event.inputType === 'insertText' && event.data?.length === 1;
        const warning = 'Номер не вставлен. Проверьте код страны и количество цифр.';
        if (!single && (start === 0 && end === previous.length || event.inputType === 'insertReplacementText')) {
          set(parse(''));
          feedback(warning);
          return;
        }
        input.value = previous;
        input.setSelectionRange(start,end);
        event.stopImmediatePropagation();
        if (!single) feedback(warning);
        return;
      }
      // Anchor the caret to its digit, including an automatically added 7.
      const right = digits(value.slice(caret)).length;
      set(result);
      let pos = input.value.length;
      for (let n = right; n > 0 && pos; ) if (/\d/.test(input.value[--pos])) n--;
      input.setSelectionRange(pos,pos);
    });
    input.addEventListener('change', () => {
      if (input.value !== previous) input.dispatchEvent(new Event('input',{bubbles:true}));
    });
    return reset;
  }

  function mount(form) {
    const buyer = attach(form.elements.phone, false);
    const other = attach(form.elements.r_phone, true);
    return {
      reset() { buyer(); other(); },
      fromSearch(query) { buyer(normalize(query) || ''); }
    };
  }
  return {parse, normalize, mount};
})();
if (typeof module !== 'undefined') module.exports = deskPhone;
else window.deskPhone = deskPhone;
