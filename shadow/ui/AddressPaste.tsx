import type { ComponentProps, Ref } from 'react';

type Props = {
  input?: Pick<ComponentProps<'input'>, 'ref' | 'onInput' | 'onKeyDownCapture'>;
  note?: Ref<HTMLElement>;
  message?: string;
  offline?: boolean;
};

// The same uncontrolled input is rendered on the server and hydrated in
// both checkout forms. Preserve typed text, selection and browser autofill.
export function AddressPaste({ input, note, message, offline }: Props) {
  return <>
    <label>Адрес одной строкой<input id="df-full-address" maxLength={520} autoComplete="off"
      placeholder="Город, улица, дом" aria-describedby="df-address-result" {...input} /></label>
    <small role="status" ref={note} id="df-address-result">{message}</small>
    {offline && <small className="ll-enter" role="status">
      Яндекс временно недоступен. Заполните поля адреса вручную.
    </small>}
  </>;
}
