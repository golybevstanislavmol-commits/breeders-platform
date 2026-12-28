-- Only a reconciled archival purchase with an explicit SKU allocation can
-- contribute quantities. Never infer a purchase owner from a phone in a note.
CREATE TABLE IF NOT EXISTS rep_archive_lines(
 ref text NOT NULL REFERENCES level_purchases(ref) ON DELETE CASCADE,
 pid int NOT NULL REFERENCES products(id), revision int NOT NULL,
 qty int NOT NULL CHECK(qty BETWEEN 1 AND 999),ordered_at timestamptz NOT NULL,
 PRIMARY KEY(ref,pid)
);
-- The LED receipt is unique per order, the last refund already includes
-- preceding corrections. An older debit or refund must not be accumulated again.
CREATE OR REPLACE VIEW rep_lines AS
 SELECT p.user_id AS uid,p.kind,p.ref,c.order_id,(x->>'id')::int AS pid,q.qty,
   p.credited_at,o.created_at AS ordered_at
 FROM led_credits c JOIN level_purchases p USING(ref) JOIN orders o ON o.id=c.order_id
 JOIN LATERAL (SELECT * FROM led_debits d WHERE d.order_id=c.order_id ORDER BY d.revision DESC LIMIT 1) d ON true
 LEFT JOIN LATERAL (SELECT lines FROM led_refunds f WHERE f.order_id=c.order_id ORDER BY f.id DESC LIMIT 1) f ON true
 CROSS JOIN LATERAL jsonb_array_elements(d.snapshot->'lines') x
 CROSS JOIN LATERAL (SELECT (x->>'qty')::int - coalesce((x->>'gift')::int,0)
    - coalesce((f.lines->>(x->>'id'))::int,0) AS qty) q
 WHERE p.cash>p.returned AND NOT p.archive AND q.qty>0 AND o.status<>'cancelled'
   AND o.user_id=d.user_id AND p.user_id=d.user_id AND p.kind=d.kind
   AND NOT EXISTS(SELECT FROM led_cancellations l WHERE l.order_id=o.id)
 UNION ALL SELECT p.user_id,p.kind,p.ref,NULL,a.pid,a.qty,p.credited_at,a.ordered_at
 FROM level_purchases p JOIN rep_archive_lines a USING(ref,revision)
 WHERE p.archive AND p.cash>p.returned;

CREATE TABLE IF NOT EXISTS rep_reminders(
 id serial PRIMARY KEY,user_id int NOT NULL,kind text NOT NULL,pid int NOT NULL REFERENCES products(id),
 revision int NOT NULL DEFAULT 1,day date,channels text[] NOT NULL DEFAULT '{}',
 updated timestamptz NOT NULL DEFAULT now(),closed_by_order int REFERENCES orders(id),
 FOREIGN KEY(user_id,kind) REFERENCES iam_memberships(user_id,kind), UNIQUE(user_id,kind,pid)
);
CREATE TABLE IF NOT EXISTS rep_kennels(
 kennel_id int PRIMARY KEY REFERENCES kennel_sites(id) ON DELETE CASCADE,
 adults int NOT NULL DEFAULT 0,babies int NOT NULL DEFAULT 0,food_id int REFERENCES products(id)
);
ALTER TABLE crm_tasks ADD COLUMN IF NOT EXISTS repeat_product int REFERENCES products(id);
ALTER TABLE crm_tasks ADD COLUMN IF NOT EXISTS repeat_kind text;
CREATE UNIQUE INDEX IF NOT EXISTS rep_one_task ON crm_tasks(subject,repeat_kind,repeat_product)
 WHERE repeat_product IS NOT NULL AND done_at IS NULL;
CREATE TABLE IF NOT EXISTS rep_matches(
 order_id int PRIMARY KEY REFERENCES orders(id),manager int REFERENCES users(id),created timestamptz NOT NULL DEFAULT now()
);
-- A corrected order may contain a new pack. Replaying a saved correction
-- must not revoke a fresh reminder for that pack or reassign the sale.
ALTER TABLE rep_matches ADD COLUMN IF NOT EXISTS matched_revision integer NOT NULL DEFAULT 0;
-- Permanent manager is fixed at submission. A newly unowned client can be
-- assigned once later. Holiday substitutes never change this attribute.
CREATE OR REPLACE FUNCTION rep_first_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.manager IS NOT NULL AND NEW.owner_change THEN
  UPDATE rep_matches r SET manager=NEW.manager FROM orders o,crm_clients c
   WHERE r.order_id=o.id AND c.uid=o.user_id AND c.subject=NEW.subject AND r.manager IS NULL AND o.status='new';
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER rep_first_owner AFTER INSERT ON analytics_actions FOR EACH ROW EXECUTE FUNCTION rep_first_owner();

-- Multiple working favourites belong to the pet/kennel, not to the diet
-- shared with the customer or the original breeder recommendation.
CREATE TABLE IF NOT EXISTS rep_pins(
 pet_id int REFERENCES iam_pets(id) ON DELETE CASCADE,
 kennel_id int REFERENCES kennel_sites(id) ON DELETE CASCADE,
 pid int NOT NULL REFERENCES products(id) ON DELETE CASCADE,
 CHECK(num_nonnulls(pet_id,kennel_id)=1),
 UNIQUE(pet_id,pid), UNIQUE(kennel_id,pid)
);
