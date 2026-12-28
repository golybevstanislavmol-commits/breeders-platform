'use strict';
const {stop}=require('./crmCalendar');

async function addSlots(db,l,count,start=0){
 if(!count)return;
 await db.query(`INSERT INTO offspring(user_id,kennel_id,litter_id,name,sort,is_public,kit_placeholder)
   SELECT $1,$2,$3,'Малыш '||n,n,false,true FROM generate_series($4::int+1,$4::int+$5::int) n`,
   [l.user_id,l.kennel_id,l.id,start,count]);
}

// Changing the total never changes the owner of a baby or withdraws an
// invitation. Only blank placeholders have no record that needs preserving.
async function resize(db,l,total,previous){
 if(previous!==l.total)stop(409,'Количество уже изменилось. Обновите карточку помёта.');
 if(total===previous)return;
 const {rows:kids}=await db.query(`SELECT * FROM offspring WHERE litter_id=$1 AND user_id=$2 AND kennel_id=$3
    ORDER BY sort DESC,id DESC FOR UPDATE`,[l.id,l.user_id,l.kennel_id]);
 const remove=kids.length-total;
 if(remove>0){
   const {rows}=await db.query(`SELECT o.id FROM offspring o WHERE o.litter_id=$1 AND o.user_id=$2 AND o.kennel_id=$3
     AND o.kit_placeholder AND o.status='available' AND o.name='Малыш '||o.sort AND o.color IS NULL
     AND o.klass IS NULL AND o.price IS NULL AND o.note IS NULL AND o.inquiry_id IS NULL
     AND NOT EXISTS (SELECT FROM iam_invitations WHERE offspring_id=o.id)
     AND NOT EXISTS (SELECT FROM photos WHERE offspring_id=o.id)
     AND NOT EXISTS (SELECT FROM inquiries WHERE offspring_id=o.id)
     AND NOT EXISTS (SELECT FROM home_inquiries WHERE baby_id=o.id)
     ORDER BY o.sort DESC,o.id DESC LIMIT $4`,[l.id,l.user_id,l.kennel_id,remove]);
   if(rows.length<remove)stop(409,'У малышей уже есть данные или приглашения. Уточните количество с менеджером.');
   await db.query('DELETE FROM offspring WHERE id=ANY($1::int[])',[rows.map(x=>x.id)]);
 }else if(remove<0)await addSlots(db,l,-remove,kids[0]?.sort||0);
 await db.query(`UPDATE site_litters SET total=$2,
    available=(SELECT count(*) FROM offspring WHERE litter_id=$1 AND status='available') WHERE id=$1`,[l.id,total]);
 if(l.legacy_id)await db.query('UPDATE litters SET puppies=$2 WHERE id=$1 AND user_id=$3',[l.legacy_id,total,l.user_id]);
 await reviewCount(db,l.id);
}
async function reviewCount(db,id){
 await db.query(`UPDATE kit_bookings b SET issue='recheck'
   FROM kit_litters k JOIN site_litters l ON l.id=k.litter_id,kit_programs p
   WHERE b.litter_id=$1 AND k.litter_id=$1 AND b.program_id=p.id AND b.released_at IS NULL AND b.issue IS NULL
     AND (SELECT sum(approved) FROM kit_bookings WHERE litter_id=$1 AND released_at IS NULL)>
       least(k.requested,l.total*(p.policy->>'perBaby')::int,(p.policy->>'limit')::int)`,[id]);
}
async function publish(db,l,visible){
 const args=[visible,l.id,l.user_id];
 await db.query('UPDATE site_litters SET is_public=$1 WHERE id=$2 AND user_id=$3',args);
 await db.query(`UPDATE offspring SET is_public=$1 AND status='available'
   WHERE litter_id=$2 AND user_id=$3 AND kennel_id=$4`,[...args,l.kennel_id]);
 // The v2 public page additionally requires a published kennel page and
 // available status. This never publishes a kennel or its contacts.
 await db.query(`INSERT INTO home_babies(baby_id,kennel_id,visible)
   SELECT id,kennel_id,is_public FROM offspring WHERE litter_id=$1 AND user_id=$2 AND kennel_id=$3
   ON CONFLICT(baby_id) DO UPDATE SET visible=excluded.visible,kennel_id=excluded.kennel_id`,
   [l.id,l.user_id,l.kennel_id]);
}
module.exports={addSlots,resize,publish,reviewCount};
