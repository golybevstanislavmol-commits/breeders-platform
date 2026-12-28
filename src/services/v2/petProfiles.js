'use strict';
const {moscowDay}=require('../../delivery/runs');
const years=new Intl.PluralRules('ru');
function ageAt(born,today){
  if(born>today)return '';
  const [y,m,d]=born.split('-').map(Number),[yr,mo,day]=today.split('-').map(Number);
  const total=(yr-y)*12+mo-m-(day<d?1:0);
  if(!total)return (Date.parse(today)-Date.parse(born))/86400000+' дн.';
  const n=Math.floor(total/12),months=total%12;
  const unit={one:'год',few:'года',many:'лет'}[years.select(n)];
  return [n&&n+' '+unit,months&&months+' мес.'].filter(Boolean).join(' ');
}

// The current attribution can change. Only the issuer of a still-matching
// invitation supplies a recommendation or a specific kennel for this pet.
async function profiles(db,uid,{staff=false}={}){
  const fields=staff?
    `u.name AS breeder,coalesce(k.title,nullif(u.kennel,'')) AS kennel,
     nullif(concat_ws(' · ',pr.name,pr.pack),'') AS recommendation`:
    `p.photo IS NOT NULL AS pictured,p.claimed_kennel,p.breeder_id,c.id IS NOT NULL AS reviewing,
     i.color,pr.id AS product_id,pr.brand,pr.name,pr.pack,k.slug,
     CASE WHEN h.published->>'phone'=u.phone THEN h.published-'phone' ELSE h.published END AS published,
     CASE WHEN h.kennel_id IS NULL AND k.published THEN k.title END AS legacy_title`;
  const {rows}=await db.query(`SELECT p.id,p.revision,p.pet,p.breed,p.species,p.age,to_char(p.born,'YYYY-MM-DD') AS born,
    p.weight_grams,p.diet,p.food_id,i.feed,${fields}
    FROM iam_pets p
    LEFT JOIN iam_attribution_cases c ON c.pet_id=p.id AND c.resolved_at IS NULL
    LEFT JOIN users u ON u.id=p.breeder_id AND u.home_closed_at IS NULL AND c.id IS NULL
      AND u.role='breeder' AND NOT u.desk_guest AND NOT u.is_admin AND u.staff_login IS NULL
      AND EXISTS(SELECT FROM iam_memberships m WHERE m.user_id=u.id AND m.kind='breeder' AND m.status='approved')
    LEFT JOIN iam_invitations i ON i.id=p.invitation_id AND i.accepted_by=p.owner_id AND i.breeder_id=u.id AND i.revoked_at IS NULL
    LEFT JOIN products pr ON pr.id=i.product_id AND pr.active
    LEFT JOIN kennel_sites k ON k.id=i.kennel_id AND k.user_id=u.id
    LEFT JOIN home_pages h ON h.kennel_id=k.id
    WHERE p.owner_id=$1 AND p.archived IS NULL ORDER BY p.id`,[uid]);
  const today=moscowDay();
  for(const p of rows)if(p.born)p.age=ageAt(p.born,today);
  return rows;
}
module.exports={profiles};
