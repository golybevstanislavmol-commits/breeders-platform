'use strict';

const PAGE_SIZE=20;

// A single snapshot covers membership, totals and the visible page. Raw sources,
// snapshots and other participants' order numbers never leave the query.
async function history(db,{userId,kind,now=new Date(),filter='all',page=1}){
  if(!Number.isSafeInteger(userId)||userId<1||!['owner','breeder'].includes(kind)){
    throw Object.assign(new Error('Проверьте участника.'),{levelStatus:422});
  }
  if(!Number.isSafeInteger(page)||page<1)page=1;
  if(!['credit','debit','returns','expiry'].includes(filter))filter='all';
  const {rows}=await db.query(`
    WITH debits AS (
      SELECT order_id,revision,created_at,snapshot->'allocations' AS allocations
      FROM led_debits WHERE user_id=$1 AND kind=$2 AND created_at<$3::timestamptz+interval '1 millisecond'
    ), allocated AS (
      SELECT order_id,revision,(a->>'lotId')::int AS lot_id,(a->>'amount')::int AS amount
      FROM debits CROSS JOIN LATERAL jsonb_array_elements(allocations) a
    ), lots AS (
      SELECT l.id,l.amount,l.issued_at,l.expires_at,l.source,
        CASE WHEN source='welcome' THEN 'welcome'
          WHEN source ~ '^referral:[0-9]+:refund[.][0-9]+$' THEN 'referralAdjustment'
          WHEN source LIKE 'referral:%' THEN 'referral'
          WHEN source LIKE 'review:%' THEN 'review'
          WHEN source ~ '^sale:[0-9]+$' THEN 'sale'
          WHEN source ~ '^refund[.][0-9]+$' THEN 'refund'
          WHEN source ~ '^restore:[0-9]+:cancel:[0-9]+$' THEN 'cancel'
          WHEN source ~ '^restore:[0-9]+:refund[.][0-9]+:[0-9]+$' THEN 'restore'
          ELSE 'other' END AS reason,
        d.order_id AS edit_order,d.revision AS edit_revision
      FROM level_lots l LEFT JOIN debits d ON d.revision>1 AND
        source ~ '^restore:[0-9]+:edit[.][0-9]+:[0-9]+$' AND
        split_part(source,':',2)=d.order_id::text AND split_part(source,':',3)='edit.'||d.revision
      WHERE user_id=$1 AND kind=$2 AND issued_at<$3::timestamptz+interval '1 millisecond'
    ), own AS (
      SELECT s.order_id FROM level_spending s JOIN orders o ON o.id=s.order_id
      WHERE s.user_id=$1 AND s.kind=$2 AND o.user_id=$1 AND coalesce(o.details->>'kind',$2)=$2
    ), posted AS (
      SELECT l.*,
        CASE WHEN reason IN ('restore','cancel') THEN split_part(source,':',3) ELSE source END AS event,
        CASE WHEN l.reason IN ('sale','restore','cancel') THEN split_part(l.source,':',2)
             WHEN l.reason='refund' THEN r.order_id::text END AS order_key
      FROM lots l LEFT JOIN led_refunds r ON r.id=CASE WHEN l.source ~ '^refund[.][0-9]{1,10}$'
        THEN split_part(l.source,'.',2)::bigint END
      WHERE edit_order IS NULL
    ), events(reason,amount,at,expires_at,order_key,origin,id,revision) AS (
      -- Keep different validity dates visible even within a single return.
      SELECT reason,sum(amount)::int,issued_at,expires_at,order_key,2,max(id),0
      FROM posted GROUP BY reason,event,issued_at,expires_at,order_key
      UNION ALL
      -- Editing releases the old allocations and debits the new ones. Show
      -- just the difference, including edits to or from zero redeemed points.
      SELECT CASE WHEN revision=1 THEN 'spend' ELSE 'edit' END,
        coalesce(released,0)-coalesce(spent,0),created_at,NULL,order_id::text,1,order_id,revision
      FROM debits
      LEFT JOIN (SELECT order_id,revision,sum(amount)::int AS spent FROM allocated GROUP BY 1,2) a USING(order_id,revision)
      LEFT JOIN (SELECT edit_order AS order_id,edit_revision AS revision,sum(amount)::int AS released
        FROM lots WHERE edit_order IS NOT NULL GROUP BY 1,2) e USING(order_id,revision)
      UNION ALL
      -- Even releases folded into edits remain distinct lots for expiry.
      SELECT 'expiry',coalesce(used,0)-l.amount,l.expires_at,NULL,NULL,3,l.id,0
      FROM lots l LEFT JOIN (SELECT lot_id,sum(amount)::int AS used FROM allocated GROUP BY 1) a ON a.lot_id=l.id
      WHERE date_trunc('milliseconds',l.expires_at)<=$3
      UNION ALL
      -- Like level.wallet, the breeder's lot 0 is the entire old balance.
      SELECT 'legacy',sum(amount)::int,min(created_at),NULL,NULL,0,0,0
      FROM points WHERE $2='breeder' AND user_id=$1
    ), filtered AS (
      SELECT * FROM events WHERE amount<>0 AND
        ($4='all' OR $4='credit' AND amount>0 OR $4='debit' AND amount<0
          OR $4='returns' AND reason IN ('restore','cancel','refund','referralAdjustment') OR $4='expiry' AND reason='expiry')
    ), counts AS (
      SELECT count(*)::int AS total FROM filtered
    ), visible AS (
      SELECT * FROM filtered ORDER BY at DESC,origin DESC,id DESC,revision DESC
      LIMIT $6 OFFSET (SELECT least($5::bigint-1,(total-1)/$6)*$6 FROM counts)
    )
    SELECT total,reason,amount,at,expires_at,own.order_id
    FROM counts LEFT JOIN visible ON true LEFT JOIN own ON own.order_id::text=visible.order_key
    WHERE EXISTS (SELECT FROM iam_memberships WHERE user_id=$1 AND kind=$2 AND status='approved')
    ORDER BY at DESC,origin DESC,id DESC,revision DESC`,[userId,kind,now,filter,page,PAGE_SIZE]);
  if(!rows.length)throw Object.assign(new Error('Нет доступа к программе.'),{levelStatus:403});
  const total=rows[0].total,pages=Math.max(1,Math.ceil(total/PAGE_SIZE));
  return {page:Math.min(page,pages),pages,total,
    rows:total?rows.map(({reason,amount,at,expires_at,order_id})=>({
      reason,amount,at,...(order_id&&{orderId:order_id}),...(expires_at&&{expiresAt:expires_at})
    })):[]};
}

module.exports={history};
