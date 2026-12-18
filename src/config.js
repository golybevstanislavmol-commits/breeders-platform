// На рабочем сайте запуск с общедоступным ключом подписи недопустим.
function sessionSecret(env) {
  const local = 'dev-secret-change-me';
  const value = env.SESSION_SECRET;
  if ((env.NODE_ENV === 'production' || env.RAILWAY_ENVIRONMENT_ID) && (!value?.trim() || value.trim() === local)) {
    throw new Error('В production нужен собственный SESSION_SECRET');
  }
  return value || local;
}

// В Railway отсутствие выгрузки не должно перезаписывать настоящий каталог.
function useDemoCatalog(env, feed) {
  return !feed && env.NODE_ENV !== 'production' && !env.RAILWAY_ENVIRONMENT_ID;
}

module.exports = { sessionSecret, useDemoCatalog };
