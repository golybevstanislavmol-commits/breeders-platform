import { createBuyers, deskBuyerLookup } from './Buyers';
import { renderLines } from './OrderLines';
import { createPicker } from './Picker';

Object.assign(window, { deskBuyerLookup, LigaDesk: { createBuyers, renderLines, createPicker } });
