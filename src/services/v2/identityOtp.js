'use strict';

const { randomInt, timingSafeEqual } = require('node:crypto');
const { hash, smsAllowed } = require('../../phones');
const { iamEnabled:privateStand } = require('../../config');

const digest = (challenge, code) => hash([challenge.id,challenge.sid,challenge.purpose,challenge.phone,code].join(':'));
const stale = {status:409, error:'Запрос устарел. Запросите новый код.'};
const paused = {status:429, error:'Пять ошибок. Попробуйте снова через 15 минут.'};

async function locked(db, phone) {
  return (await db.query(`SELECT FROM iam_otp_failures WHERE phone=$1 AND failures>=5
    AND last_failure>now()-interval '15 minutes'`,[phone])).rowCount > 0;
}

async function invalidate(db, phone) {
  await db.query(`UPDATE phone_challenges SET digest=NULL,registration_verified_at=NULL
    WHERE phone=$1 AND purpose LIKE 'iam:%' AND (digest IS NOT NULL OR registration_verified_at IS NOT NULL)`,[phone]);
  await db.query("DELETE FROM iam_sms_outbox WHERE phone=$1 OR created<=now()-interval '5 minutes'",[phone]);
}

// All issuance, verification and account writes use the same lock as SMSC
// and admin-created logins. Never send an SMS over the network on this stand.
async function issue(db, ctx, phone, stage, account) {
  if (!privateStand()) throw Error('IAM preview required');
  if (!await smsAllowed(db,phone,null,ctx.ip)) {
    return {status:429,error:'Между отправками нужна минута. Если исчерпан дневной лимит, повторите завтра.'};
  }
  await db.query("DELETE FROM iam_otp_failures WHERE last_failure<=now()-interval '15 minutes'");
  if (await locked(db,phone)) return paused;
  const previous = (await db.query('SELECT code FROM iam_sms_outbox WHERE phone=$1',[phone])).rows[0];
  await invalidate(db,phone);
  const {rows:[challenge]} = await db.query(`INSERT INTO phone_challenges(uid,phone,sid,ip,purpose,access_epoch)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
    [account?.id,phone,hash(ctx.sid),hash(ctx.ip),'iam:'+stage,account?.access_epoch]);
  let code;
  do { code = String(randomInt(100000,1000000)); } while (code === previous?.code);
  await db.query('UPDATE phone_challenges SET digest=$1 WHERE id=$2',[digest(challenge,code),challenge.id]);
  await db.query('INSERT INTO iam_sms_outbox(challenge_id,purpose,phone,code) VALUES($1,$2,$3,$4)',
    [challenge.id,stage,phone,code]);
  return {step:{id:challenge.id,phone,stage}};
}

const binding = (ctx, step) => [step.id,hash(ctx.sid),'iam:'+step.stage,step.phone];
// A wrong attempt commits its counter. Replacing a code does not reset it.
async function verify(db, ctx, step, code) {
  if (await locked(db,step.phone)) return paused;
  const {rows:[challenge]} = await db.query(`UPDATE phone_challenges SET attempts=attempts+1
    WHERE id=$1 AND sid=$2 AND purpose=$3 AND phone=$4 AND digest IS NOT NULL
      AND created>now()-interval '5 minutes' AND attempts<5 RETURNING *`,binding(ctx,step));
  const invalid = {status:422,error:'Проверьте код. Он действует 5 минут.'};
  if (!challenge) return invalid;
  if (typeof code !== 'string' || !/^\d{6}$/.test(code) ||
      !timingSafeEqual(Buffer.from(challenge.digest), Buffer.from(digest(challenge,code)))) {
    const {rows:[fail]} = await db.query(`INSERT INTO iam_otp_failures(phone,failures) VALUES($1,1)
      ON CONFLICT(phone) DO UPDATE SET failures=CASE
        WHEN iam_otp_failures.last_failure<=now()-interval '15 minutes' THEN 1
        ELSE iam_otp_failures.failures+1 END,last_failure=now() RETURNING failures`,[step.phone]);
    if (fail.failures<5) return invalid;
    await invalidate(db,step.phone);
    return paused;
  }
  await db.query('DELETE FROM iam_otp_failures WHERE phone=$1',[step.phone]);
  await db.query('DELETE FROM iam_sms_outbox WHERE challenge_id=$1',[step.id]);
  await db.query('UPDATE phone_challenges SET digest=NULL,registration_verified_at=now() WHERE id=$1',[step.id]);
  return {challenge};
}

// Keep the short-lived proof server-side. A previously verified form cannot
// complete after a resend, change of browser or a competing submission.
async function consume(db, ctx, step) {
  const {rows:[proof]} = await db.query(`UPDATE phone_challenges SET registration_verified_at=NULL
    WHERE id=$1 AND sid=$2 AND purpose=$3 AND phone=$4 AND digest IS NULL
      AND registration_verified_at>now()-interval '5 minutes' RETURNING *`,binding(ctx,step));
  return proof;
}

async function cancel(db, ctx, step) {
  const result = await db.query(`UPDATE phone_challenges SET digest=NULL, registration_verified_at=NULL
    WHERE id=$1 AND sid=$2 AND purpose=$3 AND phone=$4`,binding(ctx,step));
  if (result.rowCount) await db.query('DELETE FROM iam_sms_outbox WHERE challenge_id=$1',[step.id]);
}

module.exports = {privateStand,issue,verify,consume,cancel,invalidate,stale};
