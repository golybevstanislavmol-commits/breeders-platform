import type { Ref } from 'react';

const labels = {
  onec_comment: 'Комментарий к заказу в 1С',
  onec_delivery: 'Дополнительная информация по доставке'
};
export type NoteName = keyof typeof labels;
type Props = {
  name: NoteName; value: string;
  area?: Ref<HTMLTextAreaElement>; action?: Ref<HTMLButtonElement>;
  changed?: boolean; onInput?: () => void; restore?: () => void;
};

// The browser uses the same field as SSR and binds template actions after load.
export function NoteField({ name, value, area, action, changed, onInput, restore }: Props) {
  const label = labels[name];
  return <>
    <label>{label}<textarea ref={area} name={name} rows={5} maxLength={2000}
      wrap="soft" defaultValue={value} onInput={onInput} /></label>
    <button ref={action} type="button" className="df-link" data-refresh-note={name}
      aria-label={'Восстановить шаблон поля «' + label + '»'} hidden={!changed} onClick={restore}>
      Восстановить шаблон
    </button>
  </>;
}
