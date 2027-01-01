'use strict';

function asset(entry='application'){
  const cities=require('./applicationCities'),breeds=require('./applicationBreeds');
  const credits='// Города России, HFLabs / DaData, https://github.com/hflabs/city (11.10.2021).\n'+
    '// Названия актуализированы, добавлены города и регионы. CC BY-SA 4.0 https://creativecommons.org/licenses/by-sa/4.0/\n';
  // Keep the reference data and its attribution in the same cache entry
  // as the picker. No application answers are included in this asset.
  const entries=JSON.stringify({cities:entry==='application'?cities:undefined,pets:breeds});
  return Buffer.from(credits+'(() => { const applicationDirectory = '+entries+';\n'+
    require('./uiAssets.mts').read(entry)+'\n})();');
}
module.exports={...require('./applicationRules.mts'),asset};
