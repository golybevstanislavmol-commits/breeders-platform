// bcrypt учитывает только первые 72 байта. Существующие пароли проверяются как прежде.
function passwordError(value) {
  if (typeof value !== 'string' || !value.trim() || Array.from(value).length < 8) {
    return 'Пароль должен содержать не менее 8 символов';
  }
  if (Buffer.byteLength(value, 'utf8') > 72) return 'Слишком длинный пароль. Используйте до 72 байт UTF-8.';
  return null;
}

module.exports = { passwordError };
