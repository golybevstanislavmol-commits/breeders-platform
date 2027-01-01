import { createBuyers } from './Buyers';
import { renderLines } from './OrderLines';
import { createPicker } from './Picker';

Object.assign(window, { LigaDesk: { createBuyers, renderLines, createPicker } });
