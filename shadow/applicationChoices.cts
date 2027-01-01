'use strict';
import type { Profiles } from './serverTypes.cts';
const review: typeof import('./breedReview.mts')=require('./breedReview.mts');

function asset(entry='application',pets=review.published()){
  const cities=require('./applicationCities.cts');
  const credits='// Города России, HFLabs / DaData, https://github.com/hflabs/city (11.10.2021).\n'+
    '// Названия актуализированы, добавлены города и регионы. CC BY-SA 4.0 https://creativecommons.org/licenses/by-sa/4.0/\n';
  // Keep the reference data and its attribution in the same cache entry
  // as the picker. No application answers are included in this asset.
  const entries=JSON.stringify({cities:entry==='application'?cities:undefined,pets});
  return Buffer.from(credits+'(() => { const applicationDirectory = '+entries+';\n'+
    require('./uiAssets.mts').read(entry)+'\n})();');
}
function assets(profiles?: Profiles){
  const pets=review.published(profiles);
  return new Map([
    ['/applicationChoices.js',{type:'text/javascript',body:asset('application',pets)}],
    ['/invitationClient.js',{type:'text/javascript',body:asset('sharing',pets)}]
  ]);
}
module.exports={...require('./applicationRules.mts'),asset,assets};
