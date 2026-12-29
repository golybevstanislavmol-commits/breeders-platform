-- Session-bound previews, distinct from a posted order. Successful attempts
-- can replay the receipt even when all selected rows have left the basket.
CREATE TABLE IF NOT EXISTS ord_attempts(
 token uuid PRIMARY KEY, actor integer NOT NULL REFERENCES users(id), buyer integer NOT NULL REFERENCES users(id),
 kind text NOT NULL CHECK(kind IN ('breeder','owner')), scope text NOT NULL,
 base_id int REFERENCES orders(id), base_revision int, quote jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),result int REFERENCES orders(id),
 proposed jsonb, sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS ord_attempts_time ON ord_attempts(created_at) WHERE result IS NULL;
CREATE INDEX IF NOT EXISTS ord_proposals ON ord_attempts(base_id) WHERE sent_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS ord_events(
 id bigserial PRIMARY KEY, order_id integer NOT NULL REFERENCES orders(id),
 actor integer NOT NULL REFERENCES users(id), revision int NOT NULL, event text NOT NULL,
 snapshot jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(order_id,revision,event)
);
-- The sole local hand-off to UT. A matching approved revision and current
-- confirmed order are both required. No export on INSERT into orders.
CREATE TABLE IF NOT EXISTS ord_approval(
 order_id integer PRIMARY KEY REFERENCES orders(id), revision int NOT NULL CHECK(revision>0),
 actor integer NOT NULL REFERENCES users(id),name text NOT NULL,agreed boolean NOT NULL,
 created timestamptz NOT NULL DEFAULT now(),snapshot jsonb NOT NULL
);

-- Existing forwarded drafts stay pending until the responsible employee reviews them.
ALTER TABLE ord_attempts ADD COLUMN IF NOT EXISTS proposal_task int REFERENCES crm_tasks(id);
ALTER TABLE ord_attempts ADD COLUMN IF NOT EXISTS decision text CHECK(decision IN ('accepted','declined','cancelled'));
ALTER TABLE ord_attempts ADD COLUMN IF NOT EXISTS decision_reason text;
ALTER TABLE ord_attempts ADD COLUMN IF NOT EXISTS decided_by int REFERENCES users(id);
ALTER TABLE ord_attempts ADD COLUMN IF NOT EXISTS decided_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS ord_proposal_task ON ord_attempts(proposal_task) WHERE proposal_task IS NOT NULL;

-- Before proposal_task the draft and CRM task were written in the same
-- transaction. Only link unambiguous pairs. Rescheduling may change due_at.
WITH pairs AS (
 SELECT a.token,t.id,count(*) OVER(PARTITION BY a.token) AS tasks,count(*) OVER(PARTITION BY t.id) AS drafts
 FROM ord_attempts a JOIN crm_tasks t ON t.order_id=a.base_id AND t.creator=a.actor AND t.created=a.sent_at
 WHERE a.sent_at IS NOT NULL AND a.proposed IS NOT NULL AND a.proposal_task IS NULL AND a.decision IS NULL
   AND t.title='Рассмотреть изменения покупателя'
   AND NOT EXISTS (SELECT FROM ord_attempts linked WHERE linked.proposal_task=t.id)
)
UPDATE ord_attempts a SET proposal_task=p.id FROM pairs p
WHERE p.token=a.token AND p.tasks=1 AND p.drafts=1;

-- Callback requests have no buyer, agreement, price, payment or inventory hold.
CREATE TABLE IF NOT EXISTS ord_call_drafts (
 token uuid PRIMARY KEY,
 actor integer NOT NULL REFERENCES users(id),
 phone_digest text NOT NULL,
 ending text NOT NULL CHECK(ending ~ '^[0-9]{4}$'),
 kind text NOT NULL CHECK(kind IN ('owner','breeder')),
 items jsonb NOT NULL CHECK(jsonb_typeof(items)='array' AND jsonb_array_length(items) BETWEEN 1 AND 200),
 created_at timestamptz NOT NULL DEFAULT now(),
 order_id integer UNIQUE REFERENCES orders(id)
);
CREATE INDEX IF NOT EXISTS ord_call_pending ON ord_call_drafts(actor,created_at DESC) WHERE order_id IS NULL;
