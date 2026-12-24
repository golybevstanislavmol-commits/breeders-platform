// Названия из профиля имеют приоритет. Архивные подсказки существуют только в выдаче.
const fold = sql => `translate(lower(${sql}),
  'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯё','абвгдеежзийклмнопрстуфхцчшщъыьэюяе')`;
const key = s => s.toLowerCase().replaceAll('ё','е');
function kennels(...values) {
  const unique=new Map();
  for(const value of values.flat()) {
    if(!value)continue;
    for(const part of value.split(';')){
      const text=part.replace(/\s+/gu,' ').trim();
      if(text&&!unique.has(key(text)))unique.set(key(text),text);
    }
  }
  return [...unique.values()];
}
function display(row){
  const {archive_kennels,...client}=row;
  return {...client,kennelNames:kennels(client.kennel,archive_kennels)};
}

// Доступ определяет вызывающий запрос. Учитываем только одиночные архивные
// телефоны c<ID>. Совпадение телефона с кабинетом u<ID> не связывает их.
function withLabels(source,scope,single=false){
  // Для карточки используем индекс телефонов. Для списка проверяем принадлежность
  // множеству, чтобы не выполнять поиск пересечений сразу с тысячами номеров.
  const phones=`SELECT a.phone FROM ${source} a WHERE a.subject LIKE 'c%' AND (${scope})`;
  const matches=single ? `o.phones && ARRAY(${phones})` : `(o.phones[1] IN (${phones})) IS TRUE`;
  return `candidates AS MATERIALIZED (
    SELECT o.phones[1] AS phone, o.ordered, o.id,
      trim(regexp_replace(o.data->>'name','[[:space:]]+',' ','g')) AS candidate,
      coalesce(o.data->>'note','') AS note,trim(o.data->>'kennel') AS kennel
    FROM archive_orders o
    WHERE ${matches}
      AND o.group_id IS NULL AND cardinality(o.phones)=1 AND o.posted AND o.total>0
      AND ${fold('o.status')} !~ 'отмен|отказ|аннулир'
      AND NOT (o.data ? 'redacted') AND NOT coalesce((o.data->'service') ? o.phones[1],false)
      AND EXISTS (SELECT FROM jsonb_array_elements(o.data->'lines') l
        WHERE (l->>'qty')::numeric>0 AND l->>'cancelled' IS DISTINCT FROM 'true')
      AND NOT EXISTS (SELECT FROM ut_orders ut WHERE lower(ut.job->>'ref')=o.ref::text)
  ), evidence AS MATERIALIZED (
    SELECT *,${fold('candidate')} AS normalized FROM candidates
    WHERE coalesce(candidate,'')='' OR ${fold("right(split_part(note,candidate,1),60)")} !~ '(получател[ья]|для связи|контакт при доставке|менеджер[а]?|курьер[а]?|водител[ья]|экспедитор[а]?)[[:space:]:.,=–—-]*$'
  ), people AS (
    SELECT phone,(array_agg(candidate ORDER BY length(candidate) DESC,ordered DESC,id DESC))[1] AS hint,
      count(DISTINCT (split_part(normalized,' ',1),split_part(normalized,' ',2)))>1
      OR count(DISTINCT nullif(split_part(normalized,' ',3),''))>1 AS ambiguous
    FROM evidence
    WHERE candidate ~ '^[А-ЯЁ][а-яё]+(-[А-ЯЁ][а-яё]+)? [А-ЯЁ][а-яё]+( [А-ЯЁ][а-яё]+(вич|вна|ична))?$'
      AND normalized !~ '(^| )(область|район|город|улица|питомник|заводчик|заказ|доставка|менеджер|курьер|водитель|получатель)( |$)'
      AND ${fold("right(split_part(note,candidate,1),30)")} !~ 'питомник[[:space:]:=«"-]*$'
    GROUP BY phone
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
  ), named AS (
    SELECT a.*,CASE WHEN a.name='' AND NOT p.ambiguous THEN p.hint END AS hint,
      CASE WHEN p.ambiguous IS NOT TRUE AND (p.hint IS NULL OR a.name=''
         OR strpos(${fold("p.hint")},${fold('a.name')})>0 OR strpos(${fold("a.name")},${fold('p.hint')})>0)
        THEN n.titles END AS archive_kennels
    FROM ${source} a
    LEFT JOIN people p ON a.subject LIKE 'c%' AND p.phone=a.phone
    LEFT JOIN nurseries n ON a.subject LIKE 'c%' AND n.phone=a.phone
  )`;
}
module.exports={fold,kennels,display,withLabels};
