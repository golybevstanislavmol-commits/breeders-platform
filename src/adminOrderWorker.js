const { pool } = require('./db');
const telegram = require('./telegram');
const { message, recipient } = require('./adminOrderAlerts');
const { summary } = require('./adminOrderSummary');

const date = new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Moscow' });
function button(id) {
  const base = telegram.appUrl();
  if (!base) return {};
  const url = new URL('/admin/desk' + (id ? '/' + id : ''), base).href;
  return { reply_markup:{inline_keyboard:[[{text:id?'Открыть заказ':'К заказам',url}]]} };
}

// После вечернего перезапуска можно дослать пропущенную сводку за сегодня.
// Дата календаря питомника и его настройки здесь не используются.
async function schedule(db, now) {
  if (telegram.mskNow(now).hour < 21) return;
  await db.query(`INSERT INTO tg_admin_orders(admin_id,chat_id,epoch,kind,report_day)
    SELECT u.id,u.tg_chat_id,u.access_epoch,'summary',$1 FROM users u WHERE ${recipient}
    ON CONFLICT (admin_id,report_day) DO NOTHING`, [date.format(now)]);
}

// Запрос к Telegram идёт без открытой транзакции. При остановке процесса
// другой экземпляр сможет забрать незавершённое задание через минуту.
async function claim(db) {
  const { rows } = await db.query(`WITH next AS (
    SELECT id FROM tg_admin_orders q
    WHERE due<=now() AND NOT EXISTS (
      SELECT FROM tg_admin_orders old WHERE old.admin_id=q.admin_id AND old.order_id=q.order_id
        AND old.due IS NOT NULL AND old.id<q.id)
    ORDER BY due,id LIMIT 1 FOR UPDATE SKIP LOCKED
  )
  UPDATE tg_admin_orders q SET attempts=attempts+1,due=now()+interval '1 minute'
    FROM next WHERE q.id=next.id
    RETURNING q.*,q.report_day::text AS day,
      (SELECT job->>'number' FROM ut_orders WHERE order_id=q.order_id) AS num`);
  return rows[0];
}

async function drain(db, now=new Date()) {
  let sent=0, failed=0, skipped=0, report;
  for (let i=0; i<20; i++) {
    const row=await claim(db);
    if (!row) break;
    const valid = row.attempts<=5 && (!row.day || row.day===date.format(now)) &&
      (await db.query(`SELECT FROM users u WHERE u.id=$1 AND u.tg_chat_id=$2
        AND u.access_epoch=$3 AND ${recipient}`, [row.admin_id,row.chat_id,row.epoch])).rowCount;
    let retry=false;
    if (!valid) skipped++;
    else {
      const text = row.day ? (report ||= await summary(db,now)) : message(row);
      const ok = await telegram.send(row.chat_id,text,{parse_mode:undefined,...button(row.order_id)});
      if (ok) sent++;
      else {
        failed++;
        retry=row.attempts<5;
      }
    }
    await db.query(`UPDATE tg_admin_orders SET due=CASE WHEN $3
        THEN now()+interval '30 seconds'*power(2,attempts-1) END
      WHERE id=$1 AND attempts=$2`,[row.id,row.attempts,retry]);
  }
  if (sent || failed || skipped) console.log('telegram orders',JSON.stringify({sent,failed,skipped}));
  return {sent,failed,skipped};
}

function start(db=pool) {
  let scheduled, cleaned, busy=false;
  async function tick() {
    if (busy) return;
    busy=true;
    try {
      const now=new Date(), day=date.format(now);
      if (day!==cleaned) {
        await db.query("DELETE FROM tg_admin_orders WHERE created<now()-interval '2 days'");
        const {rows:[{linked}]}=await db.query(`SELECT count(*)::int AS linked FROM users u WHERE ${recipient}`);
        console.log('telegram orders worker',JSON.stringify({linked,summary:'21:00 MSK'}));
        cleaned=day;
      }
      if (day!==scheduled && telegram.mskNow(now).hour>=21) {
        await schedule(db,now);
        scheduled=day;
      }
      await drain(db,now);
    } catch { console.error('telegram orders worker unavailable'); }
    finally { busy=false; }
  }
  setInterval(tick,10000).unref();
  return tick();
}
module.exports = { schedule, drain, start };
