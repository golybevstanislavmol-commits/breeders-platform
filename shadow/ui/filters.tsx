import {hydrateRoot} from 'react-dom/client'
import {Editor, type Row} from './FilterAdmin'

const root = document.querySelector<HTMLFieldSetElement>('#fa-form fieldset[data-initial]')
if (root) {
  const initial: Row[] = JSON.parse(root.dataset.initial!)
  hydrateRoot(root, <Editor initial={initial}/>)
}
