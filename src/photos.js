// Фото для сайтов питомников: принимаем загрузку, ужимаем и храним в Postgres
// (на Railway диск контейнера временный, поэтому файлы держим в базе).
const crypto = require('crypto');
const multer = require('multer');
const sharp = require('sharp');
const { pool } = require('./db');

const MAX_FILES = 20;
const MAX_PER_USER = 400;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: MAX_FILES },
  fileFilter: (req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

async function savePhotos(userId, files, { album = null, animalId = null, litterId = null, offspringId = null, kennelId = null } = {}) {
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

function photoRoutes(app) {
  app.get('/p/:key', async (req, res, next) => {
    try {
      const m = /^([\w-]+?)(-t)?\.webp$/.exec(req.params.key);
      if (!m) return res.sendStatus(404);
      const col = m[2] ? 'thumb' : 'data';
      const { rows } = await pool.query(`SELECT ${col} AS b FROM photos WHERE key=$1`, [m[1]]);
      if (!rows[0]) return res.sendStatus(404);
      res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable' });
      res.send(rows[0].b);
    } catch (e) { next(e); }
  });
}

const photoUrl = (key, thumb = false) => key ? `/p/${key}${thumb ? '-t' : ''}.webp` : null;

module.exports = { upload, savePhotos, photoRoutes, photoUrl, MAX_FILES, MAX_PER_USER };
