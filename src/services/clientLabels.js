// Список и подбор читают сохранённые поля, разбор комментариев выполняется только при миграции.
const fold = sql => `translate(lower(${sql}),
  'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯё','абвгдеежзийклмнопрстуфхцчшщъыьэюяе')`;
const key = s => s.toLowerCase().replaceAll('ё','е');
const compact = s => s.replace(/\s+/gu,' ').trim();
const searchKey = q => key(compact(q));

// И в справочнике, и при создании заказа у клиента одна строка. Питомники
// принадлежат кабинету по user_id. Совпадение телефона с архивом связи не даёт.
const contactOK = "(c.disposition='customer' OR (c.disposition='pending' AND NOT c.suspect))";
const buyers = `buyers AS (
  SELECT 'u'||u.id AS subject,u.name,CASE WHEN u.desk_guest THEN '+'||u.phone ELSE u.phone END AS phone,
    u.kennel,u.city,u.desk_guest AS guest,u.id AS uid,NULL::int AS cid,k.site_titles
  FROM users u LEFT JOIN (
    SELECT user_id,array_agg(title ORDER BY id) AS site_titles FROM kennel_sites GROUP BY user_id
  ) k ON k.user_id=u.id
  WHERE NOT u.is_admin AND u.role='breeder' AND u.desk_contact_id IS NULL
  UNION ALL
  SELECT 'c'||c.id,coalesce(nullif(trim(c.display_name),''),trim(g.name),''),c.phone,
    coalesce(nullif(trim(c.kennel),''),g.kennel,''),coalesce(c.city,g.city),true,NULL,c.id,NULL
  FROM archive_contacts c LEFT JOIN users g ON g.desk_contact_id=c.id AND g.desk_guest WHERE ${contactOK}
)`;
function matchesText(param, {includeCity=false}={}) {
  const fields=`concat_ws(' ',b.name,b.kennel${includeCity?',b.city':''},array_to_string(b.site_titles,'; '))`;
  return matchesValue(fields,param);
}
function matchesValue(fields,param) {
  // Для одного слова пробелы в названии не важны. Не запускаем регулярное
  // выражение по всему архиву на каждое нажатие клавиши.
  const normalized=`CASE WHEN strpos(${param},' ')=0 THEN ${fields}
    ELSE regexp_replace(${fields},'[[:space:]\u00a0\u202f]+',' ','g') END`;
  return `strpos(${fold(normalized)},${param})>0`;
}
function distinctNames(names) {
  const unique=new Map();
  for(const name of names) {
    const text=compact(name);
    if(text&&!unique.has(key(text)))unique.set(key(text),text);
  }
  return [...unique.values()];
}
function kennels(...values) {
  return distinctNames(values.flat().filter(Boolean).flatMap(value=>value.split(';')));
}
function display({site_titles,...row}){
  // В форме редактируется только row.kennel. Название сайта может само содержать «;».
  return {...row,kennelNames:distinctNames([...(row.kennel||'').split(';'),...(site_titles||[])])};
}

// Перед телефоном на отдельной строке бывает также город, способ оплаты или
// инструкция для водителя. Для одиночного имени принимаем только знакомые имена.
const givenNames = `Аврора Агата Агния Анастасия Александра Алёна Алена Алина Алиса Алла Альбина Амина Ангелина Анна Антонина
Арина Валентина Валерия Варвара Василиса Вера Вероника Виктория Галина Дарья Диана Дина Екатерина Елена Елизавета
Евгения Жанна Зоя Инга Инна Ирина Карина Кира Кристина Ксения Лариса Лидия Любовь Людмила Майя Маргарита Марина
Мария Марианна Надежда Наталия Наталья Нина Оксана Олеся Ольга Полина Раиса Регина Светлана София Софья Таисия
Тамара Татьяна Ульяна Юлия Яна Александр Алексей Андрей Антон Артём Артем Борис Вадим Валерий Василий Виктор
Владимир Владислав Георгий Григорий Денис Дмитрий Евгений Егор Иван Игорь Илья Кирилл Константин Леонид Максим
Михаил Николай Олег Павел Пётр Петр Роман Сергей Станислав Тимур Фёдор Федор Юрий Ярослав`.split(/\s+/);
const otherRole='(получател[ья]|для связи|контакт при доставке|менеджер[а]?|курьер[а]?|водител[ья]|экспедитор[а]?)[[:space:]:.,=–—-]*$';

// Не связываем аккаунты по совпадению телефона. Учитываем только профиль,
// который уже привязан к этой архивной карточке по desk_contact_id.
const proposals = `WITH contacts AS (
    SELECT c.id,c.phone,c.revision,coalesce(nullif(trim(c.display_name),''),trim(g.name),'') AS name,
      coalesce(nullif(trim(c.kennel),''),trim(g.kennel),'') AS kennel
    FROM archive_contacts c LEFT JOIN users g ON g.desk_contact_id=c.id AND g.desk_guest
    WHERE c.disposition='customer' OR (c.disposition='pending' AND NOT c.suspect)
  ), candidates AS MATERIALIZED (
    SELECT o.phones[1] AS phone, o.ordered, o.id,
      trim(regexp_replace(o.data->>'name','[[:space:]]+',' ','g')) AS candidate,
      coalesce(o.data->>'note','') AS note,trim(o.data->>'kennel') AS kennel,
      coalesce(o.data->>'address','') AS address
    FROM archive_orders o
    WHERE (o.phones[1] IN (SELECT phone FROM contacts)) IS TRUE
      AND o.group_id IS NULL AND cardinality(o.phones)=1 AND o.posted AND o.total>0
      AND ${fold('o.status')} !~ 'отмен|отказ|аннулир'
      AND NOT (o.data ? 'redacted') AND NOT coalesce((o.data->'service') ? o.phones[1],false)
      AND EXISTS (SELECT FROM jsonb_array_elements(o.data->'lines') l
        WHERE (l->>'qty')::numeric>0 AND l->>'cancelled' IS DISTINCT FROM 'true')
      AND NOT EXISTS (SELECT FROM ut_orders ut WHERE lower(ut.job->>'ref')=o.ref::text)
  ), evidence AS MATERIALIZED (
    SELECT *,${fold('candidate')} AS normalized FROM candidates
    WHERE coalesce(candidate,'')='' OR ${fold("right(split_part(note,candidate,1),60)")} !~ '${otherRole}'
  ), nurseries AS (
    SELECT phone,array_agg(DISTINCT label ORDER BY label) AS titles
    FROM evidence CROSS JOIN LATERAL (
      SELECT kennel AS label
      UNION ALL
      SELECT trim(m[1]) FROM regexp_matches(replace(note,chr(13),''),
        '(?n)^[[:blank:]]*(?:[Пп]итомник|[Kk]ennel|[Cc]attery)[[:blank:]:=-]+[«"“„]?([^»"”[:cntrl:]]{2,70})[»"”]?[[:blank:]]*$','g') m
    ) labels
    WHERE length(label) BETWEEN 2 AND 70 AND label ~ '[А-Яа-яЁёA-Za-z]'
      AND label !~ '[[:cntrl:]<>;@]|[0-9]{4}|[+]7|://|[0-9]([ ().-]*[0-9]){6}'
      AND ${fold('label')} !~ '(^| )(доставка|адрес|телефон|тел[.]|получатель|заказчик|менеджер|курьер|наличные|самовывоз)( |:|$)'
    GROUP BY phone
  ), person_names AS (
    SELECT phone,candidate,normalized,ordered,id
    FROM evidence
    WHERE candidate ~ '^[А-ЯЁ][а-яё]+(-[А-ЯЁ][а-яё]+)? [А-ЯЁ][а-яё]+( [А-ЯЁ][а-яё]+(вич|вна|ична))?$'
      AND normalized !~ '(^| )(область|район|город|посад|поселок|село|деревня|улица|питомник|заводчик|заказ|доставка|менеджер|курьер|водитель|получатель)( |$)'
      AND strpos(${fold("regexp_replace(address,'[[:space:]]+',' ','g')")},normalized)=0
      AND ${fold("right(split_part(note,candidate,1),50)")} !~ '(^|[^а-я])(г|город|д|деревня|с|село|пос|поселок|ул|улица|адрес|питомник[ау]?|kennel|cattery)[[:space:]:.=«"-]*$'
    UNION ALL
    SELECT phone,m[1],${fold('m[1]')},ordered,id
    FROM evidence CROSS JOIN LATERAL regexp_matches(replace(note,chr(13),''),
      '(?n)^[[:blank:]]*([А-ЯЁ][а-яё]+)[[:blank:]]*\n[[:blank:]]*([+0-9()][0-9() .–—‑-]{9,26})[[:blank:]]*$','g') m
    WHERE m[1]=ANY(string_to_array('${givenNames.join(' ')}',' '))
      AND regexp_replace(m[2],'[^0-9]','','g') IN (right(phone,10),'8'||right(phone,10),'7'||right(phone,10))
      AND ${fold("right(split_part(note,m[1],1),60)")} !~ '${otherRole}'
  ), people AS (
    SELECT phone,(array_agg(candidate ORDER BY length(candidate) DESC,ordered DESC,id DESC))[1] AS hint,
      count(DISTINCT coalesce(nullif(split_part(normalized,' ',2),''),normalized))>1
      OR count(DISTINCT split_part(normalized,' ',1)) FILTER (WHERE strpos(normalized,' ')>0)>1
      OR count(DISTINCT nullif(split_part(normalized,' ',3),''))>1 AS ambiguous
    FROM person_names p
    WHERE NOT EXISTS (SELECT FROM nurseries n CROSS JOIN LATERAL unnest(n.titles) label
      WHERE n.phone=p.phone AND ${fold('label')}=p.normalized)
    GROUP BY phone
  ), named AS (
    SELECT a.*,CASE WHEN a.name='' AND NOT p.ambiguous THEN p.hint END AS hint,
      CASE WHEN p.ambiguous IS NOT TRUE AND (p.hint IS NULL OR a.name=''
         OR strpos(${fold("p.hint")},${fold('a.name')})>0 OR strpos(${fold("a.name")},${fold('p.hint')})>0)
        THEN n.titles END AS archive_kennels
    FROM contacts a
    LEFT JOIN people p ON p.phone=a.phone
    LEFT JOIN nurseries n ON n.phone=a.phone
  )
  SELECT id,revision,hint,CASE WHEN kennel='' THEN archive_kennels END AS titles FROM named
  WHERE hint IS NOT NULL OR (kennel='' AND archive_kennels IS NOT NULL)`;

// Маркер и заполнение сохраняются одной транзакцией. Повторный запуск, новый
// импорт и ручная очистка поля не приводят к повторному заполнению.
async function fillOnce(db){
  const key='archive_client_labels_v1';
  await db.query('BEGIN');
  try{
    const claim=await db.query("INSERT INTO settings(key,value) VALUES($1,'running') ON CONFLICT DO NOTHING",[key]);
    if(!claim.rowCount){
      await db.query('COMMIT');
      return null;
    }
    await db.query('SELECT pg_advisory_xact_lock(915341)');
    const {rows}=await db.query(proposals);
    const updates=[];
    for(const {id,revision,hint,titles} of rows){
      const name=hint && hint.length<=100 ? hint : null;
      const list=kennels(titles||[]).join('; ');
      const kennel=list && list.length<=150 ? list : null;
      if(name||kennel)updates.push({id,revision,name,kennel});
    }
    const result=await db.query(`UPDATE archive_contacts c SET
      display_name=coalesce(p.name,c.display_name),kennel=coalesce(p.kennel,c.kennel),revision=c.revision+1
      FROM jsonb_to_recordset($1::jsonb) p(id int,revision int,name text,kennel text)
      WHERE c.id=p.id AND c.revision=p.revision
        AND (p.name IS NULL OR trim(c.display_name)='')
        AND (p.kennel IS NULL OR trim(c.kennel)='')
        AND (c.disposition='customer' OR (c.disposition='pending' AND NOT c.suspect))
      RETURNING p.name IS NOT NULL AS named,p.kennel IS NOT NULL AS titled`,[JSON.stringify(updates)]);
    const counts={contacts:result.rowCount,names:result.rows.filter(r=>r.named).length,
      kennels:result.rows.filter(r=>r.titled).length};
    await db.query('UPDATE settings SET value=$2 WHERE key=$1',[key,JSON.stringify(counts)]);
    await db.query('COMMIT');
    return counts;
  }catch(e){
    await db.query('ROLLBACK');
    throw e;
  }
}
module.exports={fold,kennels,display,fillOnce,contactOK,buyers,matchesText,matchesValue,searchKey};
