// Фото для сайтов питомников: принимаем загрузку, ужимаем и храним в Postgres
// (на Railway диск контейнера временный, поэтому файлы держим в базе).
const crypto = require('crypto');
const multer = require('multer');
const sharp = require('sharp');

const MAX_FILES = 20;
const MAX_PER_USER = 400;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: MAX_FILES },
  fileFilter: (req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

async function savePhotos(userId, files, { album = null, animalId = null, litterId = null, offspringId = null, kennelId = null } = {}, pool = require('./db').pool) {
  const used = (await pool.query('SELECT count(*)::int n FROM photos WHERE user_id=$1', [userId])).rows[0].n;
  const room = Math.max(0, MAX_PER_USER - used);
  const keys = [];
  let sort = (await pool.query(
    'SELECT COALESCE(max(sort),0)::int s FROM photos WHERE user_id=$1 AND kennel_id IS NOT DISTINCT FROM $6 AND album IS NOT DISTINCT FROM $2 AND animal_id IS NOT DISTINCT FROM $3 AND litter_id IS NOT DISTINCT FROM $4 AND offspring_id IS NOT DISTINCT FROM $5',
    [userId, album, animalId, litterId, offspringId, kennelId])).rows[0].s;
  for (const f of (files || []).slice(0, room)) {
    try {
      const img = sharp(f.buffer, { failOn: 'none' }).rotate();
      const big = await img.clone().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer({ resolveWithObject: true });
      const thumb = await img.clone().resize({ width: 640, height: 640, fit: 'cover', position: 'attention' }).webp({ quality: 76 }).toBuffer();
      const key = crypto.randomBytes(9).toString('base64url');
      await pool.query(
        `INSERT INTO photos (key, user_id, album, animal_id, litter_id, offspring_id, sort, width, height, data, thumb, kennel_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [key, userId, album, animalId, litterId, offspringId, ++sort, big.info.width, big.info.height, big.data, thumb, kennelId]);
      keys.push(key);
    } catch (e) { console.error('photo skipped:', e.message); }
  }
  return { keys, skipped: (files || []).length - keys.length };
}

function photoRoutes(app, pool = require('./db').pool) {
  app.get('/p/:key', async (req, res, next) => {
    // /p/101 — оплата заказа. Фотографии всегда имеют расширение .webp.
    if (/^\d+$/.test(req.params.key)) return next();
    try {
      res.set('Cache-Control', 'private, no-store');
      // 9 случайных байт дают ключ из 12 знаков, в том числе с окончанием «-t».
      const m = /^([\w-]{12}|[\w-]+?)(-t)?\.webp$/.exec(req.params.key);
      if (!m) return res.sendStatus(404);
      const col = m[2] ? 'thumb' : 'data';
      // Один запрос проверяет видимость до чтения изображения. Публикации
      // питомника недостаточно, если скрыта карточка животного, помёта или малыша.
      const { rows } = await pool.query(`
        SELECT p.${col} AS b, s.user_id=$2 AS owner
          FROM photos p JOIN kennel_sites s ON s.id=p.kennel_id AND s.user_id=p.user_id
         WHERE p.key=$1 AND ($3::text IS NULL OR s.slug=$3) AND
          (s.user_id=$2 OR (s.published AND num_nonnulls(p.album,p.animal_id,p.litter_id,p.offspring_id)=1 AND
            CASE
              WHEN p.album IS NOT NULL THEN p.album <> '_cover' OR s.cover_key=p.key
              WHEN p.animal_id IS NOT NULL THEN EXISTS (
                SELECT FROM animals WHERE id=p.animal_id AND kennel_id=s.id AND is_public)
              WHEN p.litter_id IS NOT NULL THEN EXISTS (
                SELECT FROM site_litters WHERE id=p.litter_id AND kennel_id=s.id AND is_public)
              WHEN p.offspring_id IS NOT NULL THEN EXISTS (
                SELECT FROM offspring o JOIN site_litters l ON l.id=o.litter_id
                 WHERE o.id=p.offspring_id AND o.kennel_id=s.id AND l.kennel_id=s.id AND o.is_public AND l.is_public)
              ELSE false
            END))`, [m[1], req.club ? req.kennelOwnerId : req.user?.id, req.kennelSub]);
      if (!rows[0]) return res.sendStatus(404);
      // Браузер может использовать ETag только после новой проверки видимости.
      if (!rows[0].owner) res.set('Cache-Control', 'private, no-cache, must-revalidate');
      res.type('image/webp').send(rows[0].b);
    } catch (e) { next(e); }
  });
}

const photoUrl = (key, thumb = false) => key ? `/p/${key}${thumb ? '-t' : ''}.webp?v=2` : null;

module.exports = { upload, savePhotos, photoRoutes, photoUrl, MAX_FILES, MAX_PER_USER };
