// ============================================================================
// 🏰 CLUB DONATE  (file name: club-move.js, repo: gaia-herself/club-move)
// ============================================================================
// Written 13 Dec 2026. ONE-TIME job. NOT RUN YET at the time of writing.
// It replaced the older club-move.js (which only left a club / applied).
// The function is still called runClubMove, so mspc.js needs no change.
//
// ---------------- WHAT IT IS FOR --------------------------------------------
// Old accounts on the International server (https://v3.g.ladypopular.com)
// apply to the club VICTORY (id 3625), give the club all their dollars and
// emeralds, and then leave. The president accepts about 3 accounts at a time,
// so LP_ACCOUNTS holds only that batch. The owner does NOT want this run on
// her main account (she controls that through LP_ACCOUNTS, so there is
// deliberately no main-account check in the code).
//
// ---------------- HOW TO USE IT ---------------------------------------------
// Run 1: the account has no club  -> sends an application and stops.
//        (Running again before acceptance just gets "already applied", which
//        is harmless.)
// Run 2: after the president accepts -> does everything below and leaves.
//
// ---------------- WHAT HAPPENS INSIDE VICTORY, IN ORDER ---------------------
//  a) Use 1 of each popularity booster (already owned, nothing is bought).
//     They raise stats so more arena duels are won.
//  b) Burn orange (arena) energy with single duels. When it is 0, refill with
//     diamonds and burn again, until diamonds are not enough.
//       max energy 10 -> refill costs  5 diamonds, gives 10
//       max energy 20 -> refill costs 10 diamonds, gives 20
//     (A talent from a chest can raise the max to 20 in the middle of a run,
//     so the max is re-read before EVERY purchase.)
//     Diamonds cannot be donated, so turning them into duels is the only way
//     to get some value (emeralds) out of them.
//  c) Burn blue (pageant) energy by JUDGING ONLY. It gives some dollars.
//     Tickets are NEVER spent: she does not want these accounts seen
//     competing. Do not add ticket spending.
//  d) Claim ready FREE battle pass chests. Premium chests are never touched.
//  e) Claim achievements, 3 passes (they unlock in layers).
//  f) If chests/achievements gave new energy or diamonds, burn again.
//     At most 3 burn rounds in total, so it can never loop forever.
//  g) Donate all dollars and emeralds.
//  h) Wait 5 s, reload, claim achievements again (donating can unlock some),
//     burn anything new (within the 3 rounds), donate again if there is money.
//  i) Leave the club.
//
// ---------------- IF SOMETHING GOES WRONG -----------------------------------
// - An error (unreadable reply, refused donation) stops the account BEFORE
//   leaving, so it stays in the club and can simply be run again.
// - A refused duel or refill is only logged: the script carries on and still
//   donates and leaves. Check the log for lines starting with a warning sign.
// - One request at a time, 60 s limit each.
//
// ---------------- THINGS NEVER PROVEN IN A REAL RUN -------------------------
// - Donating with one of the two amounts empty (only "1 and 1" was captured).
// - A refill on an account whose max energy is 20.
// - The previous-season chest claim (the style name is built by the code).
// ============================================================================

module.exports = async function runClubMove(page) {

  // ---------------------------- SETTINGS ----------------------------
  const CLUB_ID = '3625';                  // from .../guilds.php?id=3625
  const CLUB_NAME = 'VICTORY';             // checked together with the id
  const APPLY_MESSAGE = ':D';              // the game turns it into an emoji
  const BOOSTER_IDS = [191, 192, 193, 194]; // the 4 popularity boosters (from the tutorial snippet)
  const REFILL_COST = { 10: 5, 20: 10 };   // max orange energy -> diamonds per refill
  const MAX_ROUNDS = 3;                    // burn rounds in total (stops endless loops)
  const MAX_REFILLS = 200;                 // safety net only
  const MAX_DUELS = 3000;                  // safety net only

  // mspc.js sets LP_BASE to the server of the logged-in account
  const BASE = process.env.LP_BASE || 'https://v3.g.ladypopular.com';
  const sleep = ms => page.waitForTimeout(ms);
  // game numbers arrive as text ("1,234"); this turns them into real numbers
  const num = v => Number(String(v ?? '').replace(/,/g, '')) || 0;

  // ---------------------------- HELPERS ----------------------------

  // One request sent from inside the game page (so it uses this account's login).
  // Returns { http, text }. Gives up after 60 s.
  async function request(method, path, body) {
    return await page.evaluate(async ({ method, path, body }) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const headers = { 'X-Requested-With': 'XMLHttpRequest' };
        if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
        const res = await fetch(path, {
          method, headers, credentials: 'same-origin', cache: 'no-store', signal: ctrl.signal,
          body: body ? new URLSearchParams(body).toString() : undefined
        });
        return { http: res.status, text: await res.text() };
      } finally {
        clearTimeout(timer);
      }
    }, { method, path, body: body || null });
  }

  // Same, but the reply must be JSON. Anything else is an error.
  async function json(method, path, body) {
    const r = await request(method, path, body);
    try { return JSON.parse(r.text); }
    catch (e) { throw new Error(`${path.split('?')[0]} did not return data (HTTP ${r.http})`); }
  }

  // Every game page contains setLadyStats({...}) with energy, money and level.
  // This cuts out that {...} by matching braces.
  function ladyStatsFrom(html) {
    const marker = html.indexOf('setLadyStats(');
    const start = marker === -1 ? -1 : html.indexOf('{', marker);
    if (start === -1) return null;
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < html.length; i++) {
      const c = html[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) return JSON.parse(html.slice(start, i + 1));
      }
    }
    return null;
  }

  // Fresh values, read from the arena page. "credits" is the game's word for diamonds.
  async function readState() {
    const r = await request('GET', '/duels.php');
    const j = ladyStatsFrom(r.text);
    if (!j) throw new Error('could not read the account stats');
    return {
      arena: num(j.energy_arena?.lady_energy),     // orange energy now
      maxArena: num(j.energy_arena?.max_energy),   // 10, or 20 with the talent
      blue: num(j.energy_pageant?.lady_energy),    // blue energy now
      diamonds: num(j.credits),
      dollars: num(j.dollars),
      emeralds: num(j.emeralds)
    };
  }

  // Loads a real game page so that requests go out with this account's session
  async function openGuild() {
    await page.goto(`${BASE}/guild.php`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  }

  // ---------------------------- a) BOOSTERS ----------------------------
  // Uses one of each. A refusal (for example none left) is only logged.
  async function useBoosters() {
    for (const id of BOOSTER_IDS) {
      const res = await json('POST', '/ajax/items.php', { type: 'useItem', item_id: id, price: 'false' });
      console.log(res?.status === 1
        ? `🚀 Booster ${id} used.`
        : `⚠️ Booster ${id} not used: status ${res?.status} ${res?.message || ''}`);
      await sleep(1000);
    }
  }

  // ---------------------------- b) ORANGE ENERGY ----------------------------
  // Rule: always use up what is stored BEFORE buying more.
  async function burnArena() {
    let duels = 0, wins = 0, refills = 0;

    while (duels < MAX_DUELS) {
      const s = await readState();

      // energy left: fight one duel per point
      if (s.arena > 0) {
        let refused = false;
        for (let i = 0; i < s.arena; i++) {
          const res = await json('POST', '/ajax/arena.php', { action: 'challenge' });
          if (!res || res.status !== 1) {
            console.log(`⚠️ Duel refused: status ${res?.status} ${res?.message || ''}`);
            refused = true;
            break;
          }
          duels++;
          if (Number(res.original?.won_duels_cnt) > 0) wins++;
          if (num(res.lady_stats?.energy_arena?.lady_energy) === 0) break;
        }
        if (refused) break;
        continue;                      // read again (a level up can give energy)
      }

      // energy is 0: refill if the diamonds are enough for this account's max
      const cost = REFILL_COST[s.maxArena];
      if (!cost) { console.log(`⚠️ Unknown max energy ${s.maxArena}. Not buying.`); break; }
      if (s.diamonds < cost) { console.log(`💎 ${s.diamonds} diamonds, refill needs ${cost}. Done buying.`); break; }
      if (refills >= MAX_REFILLS) break;

      // the refill request captured from a manual purchase
      const res = await json('POST', '/ajax/vip_shop.php', { type: 'fillUpEnergy', energyType: 1, page: 'duels' });
      if (!res || res.status !== 1) { console.log(`⚠️ Refill refused: status ${res?.status} ${res?.message || ''}`); break; }
      refills++;
      console.log(`🔋 Refill ${refills}: ${s.maxArena} energy for ${cost} diamonds.`);

      // never buy twice if the energy did not actually arrive
      if ((await readState()).arena === 0) { console.log('⚠️ Energy did not go up after the refill. Stopping.'); break; }
    }

    console.log(`🟧 Arena: ${duels} duel(s), ${wins} won, ${refills} refill(s).`);
  }

  // ---------------------------- c) BLUE ENERGY ----------------------------
  // JUDGING ONLY. No ticket request (competeInDuel / massCompete) exists here.

  // Asks for a pair of ladies to judge. The server is sometimes still
  // "searching", so it asks again every 0.5 s for up to 10 s.
  async function getDuel() {
    const t0 = Date.now();
    while (Date.now() - t0 < 10000) {
      try {
        const res = await json('POST', '/ajax/beauty_pageant.php', { action: 'judgeDuel' });
        const ladies = [...String(res?.html || '').matchAll(/<a id="ladyIdContainer-(\d+)-([^"]+)"/g)];
        if (res?.duel_id && ladies.length === 2) {
          return { duelId: res.duel_id, ladies: ladies.map(m => ({ id: m[1], gameId: m[2] })) };
        }
      } catch (e) { /* ask again */ }
      await sleep(500);
    }
    return null;
  }

  // Each judging costs 2 blue energy. A random lady wins.
  // Stops after 3 failed tries in a row.
  async function burnPageant() {
    let blue = (await readState()).blue;
    let judged = 0, skips = 0;

    for (let attempt = 0; attempt < 100 && blue >= 2 && skips < 3; attempt++) {
      const duel = await getDuel();
      if (!duel) { skips++; continue; }

      const winner = duel.ladies[Math.random() < 0.5 ? 0 : 1];
      const res = await json('POST', '/ajax/beauty_pageant.php', {
        action: 'chooseWinner', duel_id: duel.duelId, winner_id: winner.id, winner_game_id: winner.gameId
      });

      // the reply is confirmed by the duel id (its status number here is not 1)
      if (String(res?.duel?.duel_id) === String(duel.duelId) && res?.lady_stats?.energy_pageant) {
        blue = num(res.lady_stats.energy_pageant.lady_energy);
        judged++;
        skips = 0;
      } else {
        skips++;
        blue = (await readState()).blue;
      }
    }

    console.log(`🔷 Pageant: ${judged} judging(s), blue energy left ${blue}.`);
  }

  // ---------------------------- d) BATTLE PASS CHESTS ----------------------------
  // Only chests the game shows as ready in the FREE column. Ids are read live,
  // so event seasons with new ids work. Claiming unready chests would cost
  // diamonds, which is why only ready ones are sent.

  async function claimChest(id, season, css) {
    const res = await json('POST', '/ajax/battlepass/chest.php', {
      action: 'chestClaim', chest_id: id, previousSeason: season, chest_css_class: css
    });
    if (res?.status !== 1) { console.log(`⛔ Chest ${id} (season ${season}) not claimed.`); return false; }
    console.log(`✅ Chest ${css} (ID ${id}), season ${season}`);
    return true;
  }

  async function claimChests() {
    const popup = await json('GET', '/ajax/battlepass/quests.php?type=getDailyQuestsPopup&page=welcome');
    if (popup?.status !== 1 || typeof popup.popup !== 'string') { console.log('⚠️ Could not read the season popup.'); return; }

    // read the popup: ready free chests, repeatable bonus chest, previous season badge
    const found = await page.evaluate((html) => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const re = /claimSeasonChest\(this,\s*'(\d+)',\s*(\d+),\s*'([^']+)'\)/;
      const ready = [];
      doc.querySelectorAll('.seasons-wrapper ul.chests > li').forEach(li => {
        if (li.classList.contains('bonus-chest') || !li.classList.contains('level-reached')) return;
        const right = li.querySelector('.right-col.reward-chest');   // free column only
        if (!right || right.classList.contains('claimed')) return;
        const m = re.exec(right.getAttribute('onclick') || '');
        if (m) ready.push({ id: m[1], season: Number(m[2]), css: m[3] });
      });
      let bonus = null;
      const right = doc.querySelector('.seasons-wrapper ul.chests > li.bonus-chest .right-col');
      if (right) {
        const m = re.exec(right.getAttribute('onclick') || '');
        const txt = right.querySelector('.chest.r-2 .checked');       // how many are waiting
        const count = txt ? parseInt(txt.textContent.trim(), 10) : 0;
        if (m && count > 0) bonus = { id: m[1], season: Number(m[2]), css: m[3], count };
      }
      const ind = doc.querySelector('#previous-season-notify-counter .claim-rewards-indicator');
      return { ready, bonus, previous: ind ? parseInt(ind.textContent.trim(), 10) || 0 : 0 };
    }, popup.popup);

    // current season
    for (const c of found.ready) if (!(await claimChest(c.id, 0, c.css))) break;
    if (found.bonus) {
      for (let i = 0; i < found.bonus.count; i++) if (!(await claimChest(found.bonus.id, 0, found.bonus.css))) break;
    }

    // previous season, only if the game says something is waiting
    if (found.previous > 0) {
      const prev = await json('GET', '/ajax/battlepass/quests.php?type=getPreviousSeasonChestsPopup');
      const data = prev?.season?.season_chests_data;
      if (!data || !Array.isArray(data.free)) return;
      for (const c of data.free.filter(x => x.status === 1 && !x.is_chest_repeatable)) {
        if (!(await claimChest(c.id, 1, `c${c.level}-2`))) return;
      }
      const rep = data.free.find(x => x.is_chest_repeatable);
      for (let i = 0; rep && i < num(data.unclaimed_repeatable_count); i++) {
        if (!(await claimChest(rep.id, 1, 'r-2'))) return;
      }
    }
  }

  // ---------------------------- e) ACHIEVEMENTS ----------------------------
  // 3 passes: claiming one layer can reveal the next. Stops early if none left.
  async function claimAchievements() {
    let total = 0;
    for (let pass = 1; pass <= 3; pass++) {
      const popup = await json('POST', '/ajax/quests.php', { type: 'getAchievementsPopup', tab: 'main' });
      if (!popup || popup.status !== 1 || !popup.html) { console.log('⚠️ Could not read achievements.'); break; }

      // ids of the tiles marked "ready"
      const ids = await page.evaluate((html) => {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const out = [];
        doc.querySelectorAll('article.single-achievement').forEach(a => {
          if (a.classList.contains('dummy-achievement-tile') || !a.classList.contains('ready')) return;
          const btn = a.querySelector('.achievement-action-button');
          const m = btn && (btn.getAttribute('onclick') || '').match(/this,\s*(\d+)/);
          if (m) out.push(m[1]);
        });
        return out;
      }, popup.html);

      if (!ids.length) break;

      for (const id of ids) {
        const res = await json('POST', '/ajax/quests.php', { type: 'getReward', quest_id: id });
        if (res?.won_reward?.status === 1) total++;
        await sleep(500);
      }
      await sleep(2000);
    }
    console.log(`🏅 Achievements claimed: ${total}`);
  }

  // ---------------------------- f) BURN ROUNDS ----------------------------
  // One round = arena, pageant, chests, achievements.
  // "rounds" counts for the whole account, including after the first donation.
  let rounds = 0;

  // is there anything left to burn?
  async function canBurn() {
    const s = await readState();
    const cost = REFILL_COST[s.maxArena];
    return s.arena > 0 || s.blue >= 2 || (!!cost && s.diamonds >= cost);
  }

  async function burnRound() {
    rounds++;
    console.log(`🔥 Burn round ${rounds}`);
    await burnArena();
    await burnPageant();
    await claimChests();
    await claimAchievements();
  }

  // ---------------------------- g) DONATE ----------------------------
  // Everything in dollars and emeralds. "credits" (diamonds) is always empty.
  // A refusal throws an error, so the account does NOT leave the club.
  async function donate() {
    const s = await readState();
    if (s.dollars <= 0 && s.emeralds <= 0) { console.log('💰 Nothing to donate.'); return; }

    console.log(`💰 Donating ${s.dollars} dollars and ${s.emeralds} emeralds...`);
    const res = await json('POST', '/ajax/guilds.php', {
      type: 'bankDeposit',
      dollars: s.dollars > 0 ? s.dollars : '',
      emeralds: s.emeralds > 0 ? s.emeralds : '',
      credits: ''
    });
    if (!res || res.status !== 1) throw new Error(`donation refused: status ${res?.status} ${res?.message || ''}`);
    console.log(`✅ Donated. Left: ${res.lady_stats?.dollars} dollars, ${res.lady_stats?.emeralds} emeralds.`);
  }

  // ============================================================================
  // RUN
  // ============================================================================

  await openGuild();

  // which club is this account in? (name and id are on the club page)
  const guildHtml = (await request('GET', '/guild.php')).text;
  if (!/var LADY_ID = '\d+'/.test(guildHtml)) throw new Error('could not read the club page');

  const name = (guildHtml.match(/<h2 id="guildName">([^<]*)<\/h2>/) || [])[1];
  const id = (guildHtml.match(/showInfoPopup\((\d+)\)/) || [])[1];

  // 1) no club: apply and stop
  if (!name) {
    const res = await json('POST', '/ajax/guilds.php', { type: 'sendApplication', guild: CLUB_ID, message: APPLY_MESSAGE });
    console.log(`📨 No club. Application to ${CLUB_NAME}: status ${res?.status} ${res?.message || ''}`);
    return;
  }

  // 2) some other club: touch nothing
  if (id !== CLUB_ID || !name.toUpperCase().includes(CLUB_NAME)) {
    console.log(`⏭️ In another club (${name.trim()}, ID ${id}). Nothing done.`);
    return;
  }

  console.log(`🏰 In ${name.trim()}. Starting.`);

  // 3) boosters, then burn until nothing is left (max 3 rounds), then donate
  await useBoosters();

  do { await burnRound(); } while (rounds < MAX_ROUNDS && await canBurn());

  await donate();

  // 4) donating can unlock achievements: claim, burn anything new, donate again
  await sleep(5000);
  await openGuild();
  await claimAchievements();

  while (rounds < MAX_ROUNDS && await canBurn()) await burnRound();

  await donate();

  // 5) leave the club (the request needs no club id)
  const left = await json('POST', '/ajax/guilds.php', { type: 'leaveGuild' });
  console.log(left?.status === 1 ? '🚪 Left the club.' : `⚠️ Leave failed: status ${left?.status} ${left?.message || ''}`);
};
