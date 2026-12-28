const { activeStatusSql } = require('./archiveStatus');

// Вызывается после проверки доступа к карточке. c и u — разные владельцы даже
// при совпадении телефона. При изменении исходных данных скрываем старый снимок.
const sources = `
  SELECT 'c'||c.id AS subject,a.city,a.street,a.flat,a.entrance,a.floor,o.ordered AS stamp
  FROM archive_contact_addresses a
  JOIN archive_contacts c ON c.id=a.contact_id
  JOIN archive_orders o ON o.id=a.source_order_id AND o.phones=ARRAY[c.phone]
  WHERE 'c'||c.id=ANY($1::text[])
    AND (c.disposition='customer' OR (c.disposition='pending' AND NOT c.suspect))
    AND o.posted AND o.total>0 AND o.status ~ '[^[:space:]]' AND ${activeStatusSql('o.status')}
    AND NOT (o.data ? 'redacted') AND NOT coalesce((o.data->'service') ? c.phone,false)
    AND a.source_hash=md5(jsonb_build_array(o.data->>'address',o.data->>'note',o.data->>'delivery',o.data->>'extra')::text)
    AND EXISTS (SELECT FROM jsonb_array_elements(o.data->'lines') l
      WHERE (l->>'qty')::numeric>0 AND (l->>'cancelled') IS DISTINCT FROM 'true')
    AND NOT EXISTS (SELECT FROM ut_orders ut WHERE lower(ut.job->>'ref')=o.ref::text)
  UNION ALL
  SELECT 'u'||u.id,b.city,b.street,b.flat,b.entrance,b.floor,o.created_at AT TIME ZONE 'Europe/Moscow'
  FROM users u JOIN user_addresses b ON b.user_id=u.id
  JOIN orders o ON o.user_id=u.id AND o.created_by IS NULL
  WHERE 'u'||u.id=ANY($1::text[]) AND NOT u.is_admin AND u.role='breeder'
    AND NOT u.desk_guest AND u.desk_contact_id IS NULL
    AND o.status<>'cancelled' AND o.details->>'method'='courier'
    AND coalesce(o.details->>'for_other','false')='false'
    AND (coalesce(o.details->>'phone','')='' OR
      right(regexp_replace(o.details->>'phone','[^0-9]','','g'),10)=right(u.phone,10))
    AND b.city<>'' AND b.street<>''
    AND b.city=o.details->'addr'->>'city' AND b.street=o.details->'addr'->>'street'
    AND b.flat=coalesce(o.details->'addr'->>'flat','')
    AND b.entrance=coalesce(o.details->'addr'->>'entrance','')
    AND b.floor=coalesce(o.details->'addr'->>'floor','')
`;
const visible = `FROM (${sources}) s WHERE
  (SELECT result FROM analytics_actions x WHERE x.subject=s.subject ORDER BY id DESC LIMIT 1)
    IS DISTINCT FROM 'stop'`;

// При поиске в браузер уходит только признак наличия адресов.
async function available(db,subjects) {
  if (!subjects.length) return new Set();
  const {rows}=await db.query(`SELECT DISTINCT subject ${visible}`,[subjects]);
  return new Set(rows.map(r=>r.subject));
}

async function list(db,subject) {
  const {rows}=await db.query(`SELECT city,street,flat,entrance,floor,to_char(max(stamp),'DD.MM.YYYY') AS day
    ${visible} GROUP BY city,street,flat,entrance,floor ORDER BY max(stamp) DESC,city,street,flat`,[[subject]]);
  return rows;
}

module.exports={available,list};
