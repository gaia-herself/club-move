// ================================================================
// 🏰 CLUB MOVE (one-off): leave the current club, then (optional) apply to one club
// ================================================================
// Settings below. Run once, then remove the entry from mspc.js.
// One request at a time, 60 s limit, no retries. Never spends anything.
// ================================================================

module.exports = async function runClubMove(page) {

  const LEAVE = true;            // true = leave the current club
  const APPLY_TO = 0;            // club id to apply to (0 = don't apply)
  const MESSAGE = 'Hi! I would love to join your club 💕';

  const BASE = process.env.LP_BASE || 'https://v3.g.ladypopular.com';

  // open a game page so the request goes with this account's session
  await page.goto(`${BASE}/guild.php`, { waitUntil: 'domcontentloaded', timeout: 60000 });

  async function guildPost(body) {
    return await page.evaluate(async (body) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const r = await fetch('/ajax/guilds.php', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
          body: new URLSearchParams(body),
          signal: ctrl.signal
        });
        const text = await r.text();
        try { return JSON.parse(text); } catch (e) { return { status: 'not json', text: text.slice(0, 200) }; }
      } catch (e) {
        return { status: 'failed', text: String(e) };
      } finally {
        clearTimeout(timer);
      }
    }, body);
  }

  const say = res => `status=${res?.status}${res?.message ? ' | ' + res.message : ''}${res?.text ? ' | ' + res.text : ''}`;

  // ---- 1) leave
  if (LEAVE) {
    const res = await guildPost({ type: 'leaveGuild' });
    console.log(res?.status === 1 ? `🚪 Left the club. ${say(res)}` : `ℹ️ Leave club: ${say(res)}`);
    await page.waitForTimeout(1000);
  } else {
    console.log('⏭️ Leave is switched off.');
  }

  // ---- 2) apply
  if (APPLY_TO > 0) {
    const res = await guildPost({ type: 'sendApplication', guild: String(APPLY_TO), message: MESSAGE });
    console.log(res?.status === 1 ? `📨 Application sent to club ${APPLY_TO}. ${say(res)}` : `⚠️ Apply to club ${APPLY_TO}: ${say(res)}`);
  } else {
    console.log('⏭️ Apply is switched off (APPLY_TO = 0).');
  }
};
