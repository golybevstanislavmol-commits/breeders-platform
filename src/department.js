// В отдел входят только сотрудники магазина. Роль администратора проверяется отдельно.
const isStaff = u => !!u && !u.is_admin && !u.desk_guest && ['manager','lead_manager'].includes(u.role);
const isLead = u => isStaff(u) && u.role === 'lead_manager';
function normalizeLogin(raw) {
  const name = typeof raw === 'string' ? raw.trim() : '';
  return /^[a-z][a-z0-9._-]{3,39}$/i.test(name) ? name.toLowerCase() : null;
}
const teamView = (user, q) => isStaff(user) && q.team === '1';
function ownerFilter(user, q) {
  if (!teamView(user,q) || typeof q.owner !== 'string') return '';
  return q.owner==='free' || /^[1-9]\d{0,8}$/.test(q.owner) ? q.owner : '';
}

// SQL-выражения задаёт вызывающий модуль. Проверку самого контакта (тип, исключения)
// выполняет каждый запрос. Администратор может быть ответственным за покупателя. Нераспределённый архив остаётся закрытым.
const currentStaff = `EXISTS(SELECT FROM users viewer WHERE viewer.id=$1 AND viewer.role IN ('manager','lead_manager')
  AND NOT viewer.is_admin AND NOT viewer.desk_guest)`;
const eligible = (subject, manager) => `(
  (${manager} IS NOT NULL AND ${manager} IN (SELECT id FROM users WHERE (is_admin OR role IN ('manager','lead_manager')) AND NOT desk_guest))
  OR (${manager} IS NULL AND ${subject} IN (
    SELECT 'u'||d.user_id FROM orders d JOIN users du ON du.id=d.user_id
    WHERE du.desk_contact_id IS NULL AND du.role='breeder' AND NOT du.is_admin
  ))
)`;

// Только для полного номера. В обоих списках действует тот же доступ к
// карточке. Дополнительный телефон не открывает свободный или закрытый архив
// и не связывает профиль с чужим основным или гостевым номером.
const alternateBuyer = digits => `(
  SELECT 'u'||v.uid FROM verified_phones v
  JOIN users u ON u.id=v.uid AND NOT u.is_admin AND u.role='breeder' AND NOT u.desk_guest
  LEFT JOIN latest a ON a.subject='u'||v.uid
  WHERE v.phone='+7'||right(${digits},10) AND a.result IS DISTINCT FROM 'stop'
    AND ${eligible("'u'||v.uid",'a.manager')}
    AND NOT EXISTS (SELECT FROM users p WHERE p.phone IN (v.phone,substr(v.phone,2)))
    AND NOT EXISTS (SELECT FROM archive_contacts c LEFT JOIN latest l ON l.subject='c'||c.id
      WHERE c.phone=v.phone AND (c.disposition IS DISTINCT FROM 'customer' OR l.result='stop'
        OR ${eligible("'c'||c.id",'l.manager')} IS NOT TRUE))
)`;

module.exports = {isStaff,isLead,teamView,ownerFilter,eligible,currentStaff,normalizeLogin,alternateBuyer};
