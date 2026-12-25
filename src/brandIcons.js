const { html } = require('./html');

const iconUrl = path => path + '?v=2';
const brandIcons = html`<link rel="icon" type="image/png" sizes="32x32" href="${iconUrl('/icons/favicon-32.png')}">
<link rel="icon" type="image/svg+xml" sizes="any" href="${iconUrl('/brand/cat.svg')}">
<link rel="apple-touch-icon" sizes="180x180" href="${iconUrl('/icons/apple-touch-icon.png')}">`;

module.exports = { brandIcons, iconUrl };
