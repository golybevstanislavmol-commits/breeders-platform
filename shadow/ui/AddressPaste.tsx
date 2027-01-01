import type { ComponentProps, Ref } from 'react';

type Props = {
  input?: Pick<ComponentProps<'input'>, 'ref' | 'onInput' | 'onKeyDownCapture'>;
  onParse?(): void;
  note?: Ref<HTMLElement>;
  message?: string;
  offline?: boolean;
};

// The same uncontrolled input is rendered on the server and hydrated in
// both checkout forms. Preserve typed text, selection and browser autofill.
export function AddressPaste({ input, onParse, note, message, offline }: Props) {
  return <>
    <div className="df-address-paste">
      <label>Адрес одной строкой<input id="df-full-address" maxLength={520} autoComplete="off"
        placeholder="Город, улица, дом" aria-describedby="df-address-result" {...input} /></label>
      <button className="df-secondary" type="button" id="df-parse-address" onClick={onParse}>Разобрать</button>
    </div>
    <small role="status" ref={note} id="df-address-result">{message}</small>
    {offline && <small className="ll-enter" role="status">
      Яндекс временно недоступен. Можно выбрать адрес клиента или ввести его вручную.
    </small>}
  </>;
}
