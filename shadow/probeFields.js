'use strict';

// Only for the one-time credential page returned by a local test fixture.
// Attribute order and capitalization differ between HTML renderers.
function issuedPassword(page){
  return page.match(/<label>Пароль<input\b(?=[^>]*\breadonly\b)(?=[^>]*\bautocomplete="off")(?=[^>]*\bspellcheck="false")[^>]*\bvalue="([\w-]{43})"/i)?.[1];
}
module.exports={issuedPassword};
