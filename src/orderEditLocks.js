const { randomUUID } = require('node:crypto');

const ttl = 120;
const warnAfter = 5 * 60;
const idleLimit = warnAfter + 2 * 60;
const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);

// В выборку очереди и карточки никогда не отдаём ключ пишущей вкладки.
const name = "coalesce(nullif(trim(editor.name),''),'Сотрудник')";
const fields = `editing.lock_id, CASE WHEN editing.lock_id IS NOT NULL THEN ${name} END AS lock_name`;
const join = `LEFT JOIN order_edit_locks editing ON editing.order_id=o.id AND editing.expires_at>statement_timestamp()
  LEFT JOIN users editor ON editor.id=editing.editor_id`;
const busy = who => 'Заказ редактирует ' + who + '. Пока доступен только просмотр.';

// Все изменения блокировки выполняются после FOR UPDATE заказа, в той же транзакции.
// После ожидания читаем актуальное состояние отдельным запросом. Время берём у БД.
async function current(db,id) {
  const {rows:[row]} = await db.query(`SELECT ${name} AS editor FROM order_edit_locks editing
    JOIN users editor ON editor.id=editing.editor_id
    WHERE editing.order_id=$1 AND editing.expires_at>clock_timestamp()`,[id]);
  return row?.editor;
}

async function acquire(db,id,actor) {
  const lease=randomUUID(), writer=randomUUID();
  const result=await db.query(`INSERT INTO order_edit_locks(order_id,editor_id,lock_id,lease,expires_at,last_activity_at)
    VALUES ($1,$2,$3,$4,statement_timestamp()+$5*interval '1 second',statement_timestamp())
    ON CONFLICT (order_id) DO UPDATE SET editor_id=excluded.editor_id,lock_id=excluded.lock_id,
      lease=excluded.lease,expires_at=excluded.expires_at,last_activity_at=excluded.last_activity_at
    WHERE order_edit_locks.expires_at<=clock_timestamp()`,[id,actor,writer,lease,ttl]);
  return result.rowCount ? {lease,writer,ttl,warnAfter,idleLimit} : null;
}

async function renew(db,id,actor,lease,activityAgeMs) {
  if (!uuid(lease)) return null;
  // Вкладка сообщает возраст нового действия, а не время на устройстве.
  // Без действия фоновый запрос подтверждает только наличие связи.
  const age=typeof activityAgeMs==='string' && /^\d{1,6}$/.test(activityAgeMs) && +activityAgeMs<idleLimit*1000
    ? +activityAgeMs : null;
  const activity=`greatest(last_activity_at,statement_timestamp()-$4*interval '1 millisecond')`;
  const {rows:[result]}=await db.query(`UPDATE order_edit_locks SET last_activity_at=${activity},
    expires_at=least(statement_timestamp()+$5*interval '1 second',${activity}+$6*interval '1 second')
    WHERE order_id=$1 AND editor_id=$2 AND lease=$3 AND expires_at>clock_timestamp()
    RETURNING ceil(extract(epoch FROM expires_at-statement_timestamp()))::int AS ttl`,
    [id,actor,lease,age,ttl,idleLimit]);
  return result;
}

// При сохранении удаление фиксируется только вместе с заказом. Если валидация
// не пройдёт, откат транзакции вернёт редактору его действующий ключ.
async function release(db,id,actor,lease) {
  if (!uuid(lease)) return false;
  const result=await db.query(`DELETE FROM order_edit_locks
    WHERE order_id=$1 AND editor_id=$2 AND lease=$3 AND expires_at>clock_timestamp()`,[id,actor,lease]);
  return result.rowCount===1;
}

async function revoke(db,id,lockId) {
  if (!uuid(lockId)) return false;
  const result=await db.query(`DELETE FROM order_edit_locks
    WHERE order_id=$1 AND lock_id=$2 AND expires_at>clock_timestamp()`,[id,lockId]);
  return result.rowCount===1;
}

module.exports={fields,join,busy,current,acquire,renew,release,revoke,uuid};
