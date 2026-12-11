// Иконки приложения для установки на телефон (PWA) из public/brand/cat.svg.
// Запуск: node scripts/make-icons.js  — перезаписывает файлы в public/icons/.
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'public/brand/cat.svg');
const OUT = path.join(ROOT, 'public/icons');
const BG = '#DDF0FA'; // --blue-soft из style.css

// scale — ширина кота относительно иконки; anchor bottom — кот «выглядывает» снизу,
// center — по центру (для maskable: Android обрезает края кругом/скруглением).
async function icon(file, size, { scale, anchor, bg = BG }) {
  const w = Math.round(size * scale);
  const cat = await sharp(SRC, { density: 600 }).resize({ width: w }).png().toBuffer();
  const { height: h } = await sharp(cat).metadata();
  const left = Math.round((size - w) / 2);
  const top = anchor === 'bottom' ? size - h + Math.round(size * 0.02) : Math.round((size - h) / 2);
  // кот может чуть выходить за нижний край — обрезаем по холсту
  const crop = Math.min(h, size - top);
  const piece = await sharp(cat).extract({ left: 0, top: 0, width: w, height: crop }).toBuffer();
  await sharp({ create: { width: size, height: size, channels: 4, background: bg } })
    .composite([{ input: piece, left, top }]).flatten({ background: bg }).png({ compressionLevel: 9 })
    .toFile(path.join(OUT, file));
  console.log('✓', file);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await icon('icon-192.png', 192, { scale: 0.92, anchor: 'bottom' });
  await icon('icon-512.png', 512, { scale: 0.92, anchor: 'bottom' });
  await icon('icon-maskable-512.png', 512, { scale: 0.66, anchor: 'center' });
  await icon('apple-touch-icon.png', 180, { scale: 0.92, anchor: 'bottom' });
  await icon('favicon-32.png', 32, { scale: 1, anchor: 'center' });
})();
