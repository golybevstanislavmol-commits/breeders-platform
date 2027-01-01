'use strict';

// Reuse the same two pure functions without sending the legacy controller.
const {planRows,lotQty}=require('../public/deskLots');
const browser='const lotQty = '+lotQty.toString()+';\n'+planRows.toString();
module.exports={planRows,browser};
