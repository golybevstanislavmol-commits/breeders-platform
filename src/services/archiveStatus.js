const { fold } = require('./clientLabels');

// В локали C оператор !~* не приводит регистр кириллицы.
const cancelled = /отмен|отказ|аннулир/u;
function isCancelledStatus(status) {
  return cancelled.test(status.toLowerCase().replaceAll('ё','е'));
}

// Only SQL aliases supplied by the repository, never request parameters.
const activeStatusSql = field => `${fold(field)} !~ '${cancelled.source}'`;
module.exports = { activeStatusSql, isCancelledStatus };
