async function grant(db, uid, kind, basis) {
  const {rows:[row]} = await db.query(`INSERT INTO iam_memberships (user_id,kind,status,basis) VALUES($1,$2,'approved',$3)
    ON CONFLICT (user_id,kind) DO UPDATE SET status='approved',basis=$3,revision=iam_memberships.revision+1
    WHERE iam_memberships.status <> 'approved' RETURNING *`,[uid,kind,basis]);
  if(row) await db.query('UPDATE iam_applications SET reason=NULL,due_at=NULL,updated=now() WHERE user_id=$1 AND kind=$2',[uid,kind]);
  return row;
}
module.exports={grant};
