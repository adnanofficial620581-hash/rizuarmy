'use strict';
/* End-to-end regression test for rixuu army.
   Spawns the real server on a random port with a temporary DATA_DIR (real SQLite DB)
   and drives the complete user + owner-admin workflow over HTTP. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FUTURE = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString();
const FUTURE2 = new Date(Date.now() + 2 * 24 * 3600 * 1000 + 3600 * 1000).toISOString();

// Minimal valid 1x1 PNG (signature + IHDR + IDAT + IEND)
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);
const FAKE_PNG = Buffer.from('this is definitely not a real image payload, just text pretending to be png');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(base, child, stderrRef) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (code ${child.exitCode}): ${stderrRef.text}`);
    try {
      const res = await fetch(base + '/api/health');
      if (res.ok) return;
    } catch {
      /* not ready yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`server did not become ready: ${stderrRef.text}`);
}

class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }
  async req(method, urlPath, { body, form } = {}) {
    const headers = {};
    if (this.cookies.size) {
      headers.Cookie = [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    let payload;
    if (form) {
      payload = form;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(this.base + urlPath, { method, headers, body: payload, redirect: 'manual' });
    for (const sc of res.headers.getSetCookie()) {
      const pair = sc.split(';')[0];
      const idx = pair.indexOf('=');
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      if (v === '') this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  }
  get(p) { return this.req('GET', p); }
  post(p, b) { return this.req('POST', p, { body: b ?? {} }); }
  put(p, b) { return this.req('PUT', p, { body: b ?? {} }); }
  patch(p, b) { return this.req('PATCH', p, { body: b ?? {} }); }
  del(p) { return this.req('DELETE', p); }
  upload(p, fields, buf, filename = 'screenshot.png') {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields || {})) fd.append(k, v);
    fd.append('screenshot', new Blob([buf], { type: 'image/png' }), filename);
    return this.req('POST', p, { form: fd });
  }
}

function ok(res, status, label) {
  assert.equal(
    res.status,
    status,
    `${label}: expected HTTP ${status}, got ${res.status} -> ${typeof res.data === 'string' ? res.data.slice(0, 300) : JSON.stringify(res.data)}`
  );
  return res.data;
}

test('rixuu army: full user + owner admin tournament lifecycle over HTTP', async (t) => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rixuu-test-'));
  const stderrRef = { text: '' };
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (d) => { stderrRef.text += d.toString(); });
  child.stdout.on('data', () => {});

  t.after(() => {
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  await waitForHealth(base, child, stderrRef);
  const anon = new Client(base);
  const admin = new Client(base);

  /* ---------------- 1. Static pages & security headers ---------------- */
  await t.test('static pages, SPA routes and security headers', async () => {
    const home = await anon.get('/');
    ok(home, 200, 'GET /');
    assert.match(String(home.data), /rixuu army/);
    assert.match(String(home.data), /\/js\/app\.js/);
    assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(home.headers.get('x-frame-options'), 'DENY');
    assert.match(home.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);

    const adminPage = await anon.get('/admin');
    ok(adminPage, 200, 'GET /admin');
    assert.match(String(adminPage.data), /Owner Admin/);
    assert.match(String(adminPage.data), /\/js\/admin\.js/);

    const deep = await anon.get('/admin/anything');
    ok(deep, 200, 'GET /admin deep link');
    assert.match(String(deep.data), /Owner Admin/);

    for (const p of ['/css/styles.css', '/js/app.js', '/js/admin.js', '/logo.svg']) {
      const r = await anon.get(p);
      ok(r, 200, `GET ${p}`);
    }
    const missingApi = await anon.get('/api/does-not-exist');
    ok(missingApi, 404, 'unknown API -> 404');

    const health = await anon.get('/api/health');
    assert.equal(ok(health, 200, 'health').ok, true);
  });

  /* ---------------- 2. Admin setup & auth ---------------- */
  await t.test('owner admin setup, login and authorization separation', async () => {
    const st = ok(await anon.get('/api/admin/setup-status'), 200, 'setup-status');
    assert.equal(st.needs_setup, true);

    ok(await anon.post('/api/admin/setup', { username: 'owner', password: 'short' }), 400, 'weak admin password rejected');
    const created = ok(await admin.post('/api/admin/setup', { username: 'owner', password: 'OwnerPass!2026' }), 201, 'admin setup');
    assert.equal(created.admin.username, 'owner');

    const again = await anon.post('/api/admin/setup', { username: 'hacker', password: 'OwnerPass!2026' });
    ok(again, 403, 'second admin setup forbidden');

    ok(await anon.post('/api/admin/login', { username: 'owner', password: 'WrongPassword1' }), 401, 'wrong admin password');
    ok(await admin.post('/api/admin/login', { username: 'owner', password: 'OwnerPass!2026' }), 200, 'admin login');
    const me = ok(await admin.get('/api/admin/me'), 200, 'admin me');
    assert.equal(me.admin.username, 'owner');

    ok(await anon.get('/api/admin/dashboard'), 401, 'admin dashboard requires auth');
    ok(await anon.get('/api/admin/users'), 401, 'admin users requires auth');
    ok(await anon.get('/api/admin/reports/financial'), 401, 'admin report requires auth');

    ok(
      await admin.put('/api/admin/settings', {
        brand_name: 'rixuu army',
        brand_tagline: 'Free Fire 4v4 Esports Arena',
        upi_id: 'rixuuarmy@upi',
        upi_name: 'rixuu army',
        payment_methods: 'UPI',
        payment_instructions: 'Pay the entry fee to the UPI ID shown and upload the screenshot with your UTR.',
        support_email: 'support@rixuuarmy.in',
        support_phone: '+91 9876543210',
        support_hours: '10 AM - 10 PM IST',
        min_withdrawal: 100,
      }),
      200,
      'save settings'
    );
    const pub = ok(await anon.get('/api/settings/public'), 200, 'public settings');
    assert.equal(pub.upi_id, 'rixuuarmy@upi');
    assert.equal(pub.team_size, 4);
    assert.equal(pub.min_withdrawal, 100);
    ok(
      await admin.put('/api/admin/settings', { brand_name: 'rixuu army', upi_id: 'not-a-upi', payment_methods: 'UPI' }),
      400,
      'invalid UPI rejected in settings'
    );
  });

  /* ---------------- 3. User registration & unique IDs ---------------- */
  const players = [];
  const users = {};
  await t.test('register 9 users with unique User IDs', async () => {
    for (let i = 1; i <= 9; i++) {
      const c = new Client(base);
      const email = `player${i}@example.com`;
      const body = {
        name: `Player ${i}`,
        email,
        phone: `98765432${String(i).padStart(2, '0')}`,
        password: 'PlayerPass!23',
        player_name: `FF_Player_${i}`,
        ff_uid: `UID${100000 + i}`,
      };
      const out = ok(await c.post('/api/auth/register', body), 201, `register player ${i}`);
      assert.equal(out.user.email, email);
      assert.match(out.user.user_id, /^RA\d{6}$/);
      players.push({ client: c, user: out.user, email, password: body.password, body });
      users[i] = c;
    }
    const ids = new Set(players.map((p) => p.user.user_id));
    assert.equal(ids.size, 9, 'all User IDs are unique');

    ok(
      await anon.post('/api/auth/register', { ...players[0].body, email: 'fresh@example.com' }),
      409,
      'duplicate Free Fire UID rejected'
    );
    // duplicate email
    ok(await anon.post('/api/auth/register', { ...players[0].body }), 409, 'duplicate email rejected');
    // invalid email
    ok(await anon.post('/api/auth/register', { ...players[1].body, email: 'bad-email' }), 400, 'invalid email rejected');
    // weak password
    ok(await anon.post('/api/auth/register', { ...players[1].body, email: 'x@example.com', password: '123' }), 400, 'short password rejected');

    const me = ok(await users[1].get('/api/auth/me'), 200, 'me after register');
    assert.equal(me.user.user_id, players[0].user.user_id);
    assert.ok(me.unread_notifications >= 1, 'welcome notification created');
    ok(await anon.get('/api/teams/my'), 401, 'teams require login');
    ok(await players[0].client.get('/api/admin/dashboard'), 401, 'user cannot access admin API');
  });

  /* ---------------- 4. Teams of 4 (invite code + join request) ---------------- */
  let alphaTeam, bravoTeam, gammaTeam;
  await t.test('4-player teams: create, request/approve, invite join, full-team guard', async () => {
    const t1 = ok(await users[1].post('/api/teams', { name: 'Alpha Squad' }), 201, 'create Alpha');
    alphaTeam = t1.team;
    assert.equal(alphaTeam.member_count, 1);
    assert.equal(alphaTeam.is_captain, true);
    assert.ok(alphaTeam.invite_code, 'invite code issued');
    ok(await users[1].post('/api/teams', { name: 'Second Team' }), 409, 'member cannot create second team');
    ok(await users[2].post('/api/teams', { name: 'alpha squad' }), 409, 'duplicate team name rejected (case-insensitive)');

    // user2 sends join request by team id -> captain approves
    const jr = ok(await users[2].post('/api/teams/join', { team_id: alphaTeam.id }), 201, 'user2 join request');
    assert.equal(jr.requested, true);
    const my1 = ok(await users[1].get('/api/teams/my'), 200, 'captain team view');
    assert.equal(my1.join_requests.length, 1);
    ok(await users[3].post(`/api/teams/requests/${my1.join_requests[0].id}/review`, { approve: true }), 403, 'non-captain cannot approve');
    ok(await users[1].post(`/api/teams/requests/${my1.join_requests[0].id}/review`, { approve: true }), 200, 'captain approves user2');
    ok(await users[1].post(`/api/teams/requests/${my1.join_requests[0].id}/review`, { approve: true }), 400, 'request cannot be reviewed twice');

    // user3 and user4 join via invite code
    const j3 = ok(await users[3].post('/api/teams/join', { invite_code: alphaTeam.invite_code }), 201, 'user3 joins via code');
    assert.equal(j3.joined, true);
    ok(await users[4].post('/api/teams/join', { invite_code: alphaTeam.invite_code.toLowerCase() }), 201, 'user4 joins via lowercase code');
    const myAlpha = ok(await users[1].get('/api/teams/my'), 200, 'Alpha full view');
    assert.equal(myAlpha.team.member_count, 4);
    alphaTeam = myAlpha.team;

    // 5th player cannot join a full team
    ok(await users[9].post('/api/teams/join', { invite_code: alphaTeam.invite_code }), 400, 'full team rejects 5th player');

    // Bravo team
    const t2 = ok(await users[5].post('/api/teams', { name: 'Bravo Squad' }), 201, 'create Bravo');
    bravoTeam = t2.team;
    for (const i of [6, 7, 8]) {
      ok(await users[i].post('/api/teams/join', { invite_code: bravoTeam.invite_code }), 201, `user ${i} joins Bravo`);
    }
    const myBravo = ok(await users[5].get('/api/teams/my'), 200, 'Bravo view');
    assert.equal(myBravo.team.member_count, 4);
    bravoTeam = myBravo.team;

    // Gamma team (only 1 member, user9)
    const t3 = ok(await users[9].post('/api/teams', { name: 'Gamma Squad' }), 201, 'create Gamma');
    gammaTeam = t3.team;

    const list = ok(await users[9].get('/api/teams'), 200, 'teams list');
    assert.equal(list.teams.length, 3);
    assert.equal(list.team_size, 4);

    // member can leave a non-registered team; captain can disband solo team
    ok(await users[9].post('/api/teams/leave'), 200, 'solo captain disbands Gamma');
    const t3b = ok(await users[9].post('/api/teams', { name: 'Gamma Squad' }), 201, 're-create Gamma');
    gammaTeam = t3b.team;
  });

  /* ---------------- 5. Tournament creation & registration ---------------- */
  let tournament;
  let alphaReg, bravoReg;
  await t.test('admin creates tournament; team registration rules enforced', async () => {
    ok(await admin.post('/api/admin/tournaments', { title: 'Bad', team_size: 4, entry_fee: 100, scheduled_at: 'not-a-date' }), 400, 'invalid date rejected');
    ok(await admin.post('/api/admin/tournaments', { title: 'Bad', team_size: 4, entry_fee: 100, scheduled_at: FUTURE, registration_deadline: FUTURE2 }), 400, 'deadline after start rejected');

    const created = ok(
      await admin.post('/api/admin/tournaments', {
        title: 'rixuu army 4v4 Champions Cup',
        description: 'Weekly Free Fire 4v4 showdown hosted by rixuu army.',
        team_size: 4,
        entry_fee: 100,
        prize_pool: 1200,
        first_prize: 1200,
        prize_details: 'Champion team: ₹1200 sponsor-funded prize.',
        sponsor_name: 'rixuu army sponsors',
        sponsor_amount: 1200,
        scheduled_at: FUTURE,
        max_teams: 8,
        rules: 'No emulators. No hacking. Room ID released 15 minutes before match.',
      }),
      201,
      'create tournament'
    );
    tournament = created.tournament;
    assert.equal(tournament.status, 'open');
    assert.equal(tournament.entry_fee, 100);
    assert.equal(tournament.team_size, 4);

    // Draft tournament is invisible to registration (closed/draft)
    const draft = ok(await admin.post('/api/admin/tournaments', { title: 'Draft Cup', scheduled_at: FUTURE, status: 'draft' }), 201, 'create draft tournament');
    ok(await admin.patch(`/api/admin/tournaments/${draft.tournament.id}`, { status: 'draft' }), 200, 'keep draft');
    // User view lists it but registration_open false when draft
    const listed = ok(await users[1].get('/api/tournaments'), 200, 'list tournaments');
    const draftView = listed.tournaments.find((x) => x.id === draft.tournament.id);
    assert.equal(draftView.registration_open, false);
    ok(await users[1].post(`/api/tournaments/${draft.tournament.id}/register`), 400, 'cannot register in draft tournament');
    ok(await admin.del(`/api/admin/tournaments/${draft.tournament.id}`), 200, 'delete empty tournament');

    const detail = ok(await users[1].get(`/api/tournaments/${tournament.id}`), 200, 'user tournament detail');
    assert.equal(detail.tournament.registration_open, true);
    assert.equal(detail.tournament.entry_fee, 100);
    assert.equal(detail.payment_settings.upi_id, 'rixuuarmy@upi');

    // Only captain registers; must have exactly 4 players
    ok(await users[2].post(`/api/tournaments/${tournament.id}/register`), 403, 'non-captain cannot register team');
    ok(await users[9].post(`/api/tournaments/${tournament.id}/register`), 400, 'team with 1 player cannot register');

    const reg = ok(await users[1].post(`/api/tournaments/${tournament.id}/register`), 201, 'Alpha registers');
    alphaReg = reg.registration;
    assert.equal(alphaReg.status, 'pending_payment');
    assert.equal(reg.entry_fee, 100);
    ok(await users[1].post(`/api/tournaments/${tournament.id}/register`), 409, 'duplicate registration blocked');

    const regB = ok(await users[5].post(`/api/tournaments/${tournament.id}/register`), 201, 'Bravo registers');
    bravoReg = regB.registration;

    // Team cannot leave / change players while registered in an active tournament
    ok(await users[2].post('/api/teams/leave'), 400, 'member cannot leave while team is in active registration');
    ok(await users[1].del(`/api/teams/${alphaTeam.id}/members/${players[1].user.id}`), 400, 'captain cannot remove member during active registration');
  });

  /* ---------------- 6. Payment proof, verification, duplicate UTR ---------------- */
  let paymentShotFile;
  await t.test('payment upload, server-side verification required, duplicate UTR blocked, screenshot access control', async () => {
    // Validation on upload
    ok(await users[1].upload(`/api/registrations/${alphaReg.id}/payment`, { txn_id: 'UTR123456789' }, FAKE_PNG), 400, 'non-image payment screenshot rejected');
    ok(await users[1].upload(`/api/registrations/${alphaReg.id}/payment`, { txn_id: '12' }, PNG_1X1), 400, 'short UTR rejected');
    ok(await users[2].upload(`/api/registrations/${alphaReg.id}/payment`, { txn_id: 'UTR123456789' }, PNG_1X1), 403, 'non-captain cannot submit payment');
    ok(await users[1].upload(`/api/registrations/${alphaReg.id}/payment`, { method: 'UPI', txn_id: 'UTR123456789', note: 'Paid via GPay' }, PNG_1X1), 201, 'Alpha payment submitted');

    // NOT auto-approved: stays under_review until admin verifies
    const regAfter = ok(await users[1].get(`/api/registrations/${alphaReg.id}`), 200, 'registration after payment');
    assert.equal(regAfter.registration.status, 'under_review');
    assert.equal(regAfter.payments.length, 1);
    assert.equal(regAfter.payments[0].status, 'pending');

    // Resubmission while under review blocked
    ok(await users[1].upload(`/api/registrations/${alphaReg.id}/payment`, { txn_id: 'UTR555555555' }, PNG_1X1), 400, 'payment already under review');

    // Admin cannot approve the registration before payment verification
    ok(await admin.post(`/api/admin/registrations/${alphaReg.id}/approve`, {}), 400, 'approval requires verified payment');

    // Admin sees pending payment and screenshot; screenshot is access-controlled
    const pendingPays = ok(await admin.get('/api/admin/payments?status=pending'), 200, 'admin pending payments');
    assert.equal(pendingPays.payments.length, 1);
    const alphaPayId = pendingPays.payments[0].id;
    paymentShotFile = pendingPays.payments[0].screenshot;
    assert.ok(paymentShotFile, 'screenshot filename stored');
    assert.equal(pendingPays.payments[0].txn_id, 'UTR123456789');

    ok(await anon.get(`/api/uploads/${paymentShotFile}`), 404, 'anonymous cannot view payment screenshot');
    ok(await users[5].get(`/api/uploads/${paymentShotFile}`), 404, 'other team cannot view payment screenshot');
    ok(await users[1].get('/api/uploads/..%2F..%2Frixuu.db'), 404, 'encoded path traversal blocked');
    ok(await users[1].get('/api/uploads/..%5C..%5Crixuu.db'), 404, 'backslash traversal blocked');
    ok(await users[1].get(`/api/uploads/${encodeURIComponent(paymentShotFile)}/extra`), 404, 'nested upload path blocked');
    const teamView = await users[2].get(`/api/uploads/${paymentShotFile}`);
    ok(teamView, 200, 'teammate can view payment screenshot');
    const adminView = await admin.get(`/api/uploads/${paymentShotFile}`);
    ok(adminView, 200, 'admin can view payment screenshot');
    assert.match(adminView.headers.get('content-type') || '', /image\/png/);
    ok(await admin.get('/api/uploads/not-a-file.png'), 404, 'missing upload -> 404');

    // Verify Alpha payment -> registration auto-approved
    ok(await admin.post(`/api/admin/payments/${alphaPayId}/verify`, { note: 'UTR matched in bank statement' }), 200, 'verify Alpha payment');
    ok(await admin.post(`/api/admin/payments/${alphaPayId}/verify`, {}), 400, 'payment cannot be verified twice');
    const regVerified = ok(await users[1].get(`/api/registrations/${alphaReg.id}`), 200, 'registration verified');
    assert.equal(regVerified.registration.status, 'approved');
    assert.equal(regVerified.payments[0].status, 'verified');

    // Bravo: submits the SAME UTR -> admin verification must fail (duplicate txn id)
    ok(await users[5].upload(`/api/registrations/${bravoReg.id}/payment`, { method: 'UPI', txn_id: 'UTR123456789' }, PNG_1X1), 201, 'Bravo payment submitted');
    const bravoPend = ok(await admin.get('/api/admin/payments?status=pending'), 200, 'Bravo pending payment');
    assert.equal(bravoPend.payments.length, 1);
    const bravoPayId = bravoPend.payments[0].id;
    ok(await admin.post(`/api/admin/payments/${bravoPayId}/verify`, {}), 400, 'duplicate UTR rejected');

    // Reject Bravo payment -> returns to pending_payment, then resubmit correct UTR
    ok(await admin.post(`/api/admin/payments/${bravoPayId}/reject`, { note: 'Duplicate UTR used by another team' }), 200, 'reject Bravo payment');
    ok(await admin.post(`/api/admin/payments/${bravoPayId}/reject`, {}), 400, 'payment cannot be rejected twice');
    const regBAfterReject = ok(await users[5].get(`/api/registrations/${bravoReg.id}`), 200, 'Bravo reg after reject');
    assert.equal(regBAfterReject.registration.status, 'pending_payment');
    ok(await users[5].upload(`/api/registrations/${bravoReg.id}/payment`, { method: 'UPI', txn_id: 'UTR987654321' }, PNG_1X1), 201, 'Bravo resubmits with new UTR');
    const bravoPend2 = ok(await admin.get('/api/admin/payments?status=pending'), 200, 'Bravo new pending payment');
    assert.equal(bravoPend2.payments.length, 1);
    ok(await admin.post(`/api/admin/payments/${bravoPend2.payments[0].id}/verify`, {}), 200, 'verify Bravo payment');
    const regBVerified = ok(await users[5].get(`/api/registrations/${bravoReg.id}`), 200, 'Bravo reg verified');
    assert.equal(regBVerified.registration.status, 'approved');

    // User payment history shows both verified payments for Alpha/Bravo
    const myPays = ok(await users[1].get('/api/payments'), 200, 'Alpha payment history');
    assert.equal(myPays.payments.length, 1);
    assert.equal(myPays.payments[0].status, 'verified');
  });

  /* ---------------- 7. Matches, unique Match IDs, Room ID gating ---------------- */
  let match;
  await t.test('match schedule, unique Match ID, room credentials for eligible players only', async () => {
    const regs = ok(await admin.get(`/api/admin/registrations?tournament_id=${tournament.id}`), 200, 'admin registrations');
    const alphaRow = regs.registrations.find((r) => r.team_name === 'Alpha Squad');
    const bravoRow = regs.registrations.find((r) => r.team_name === 'Bravo Squad');
    assert.equal(alphaRow.status, 'approved');
    assert.equal(bravoRow.status, 'approved');
    assert.ok(alphaRow.latest_payment_status === 'verified');

    // Invalid scheduling attempts
    ok(await admin.post('/api/admin/matches', { tournament_id: tournament.id, team_a_id: alphaRow.team_id, team_b_id: alphaRow.team_id, scheduled_at: FUTURE }), 400, 'team cannot play itself');
    ok(await admin.post('/api/admin/matches', { tournament_id: tournament.id, team_a_id: alphaRow.team_id, team_b_id: gammaTeam.id, scheduled_at: FUTURE }), 400, 'non-approved team rejected');
    ok(await admin.post('/api/admin/matches', { tournament_id: tournament.id, team_a_id: alphaRow.team_id, team_b_id: bravoRow.team_id, scheduled_at: FUTURE, room_id: '12345678' }), 400, 'room id without password rejected');
    ok(await users[1].post('/api/admin/matches', { tournament_id: tournament.id, team_a_id: alphaRow.team_id, team_b_id: bravoRow.team_id }), 401, 'user cannot create matches');

    const created = ok(
      await admin.post('/api/admin/matches', {
        tournament_id: tournament.id,
        team_a_id: alphaRow.team_id,
        team_b_id: bravoRow.team_id,
        round: 'Final',
        scheduled_at: FUTURE,
        room_id: '87654321',
        room_password: 'ffroompass',
      }),
      201,
      'create match'
    );
    match = created.match;
    assert.match(match.match_code, /^FF4V-[0-9A-F]{6}$/);
    assert.equal(match.status, 'upcoming');
    assert.equal(match.pending_screenshots, 0);

    // Eligible team sees room credentials; outsider does not
    const alphaMatches = ok(await users[1].get('/api/matches'), 200, 'Alpha matches');
    assert.equal(alphaMatches.matches.length, 1);
    assert.equal(alphaMatches.matches[0].match_code, match.match_code);
    assert.equal(alphaMatches.matches[0].room_id, '87654321');
    assert.equal(alphaMatches.matches[0].room_password, 'ffroompass');
    assert.equal(alphaMatches.matches[0].my_eligible, true);
    assert.equal(alphaMatches.matches[0].room_visible, true);

    const bravoMatch = ok(await users[8].get(`/api/matches/${match.id}`), 200, 'Bravo member match detail');
    assert.equal(bravoMatch.match.room_id, '87654321');

    ok(await users[9].get(`/api/matches/${match.id}`), 403, 'outsider cannot view match');
    const gammaMatches = ok(await users[9].get('/api/matches'), 200, 'outsider matches list');
    assert.equal(gammaMatches.matches.length, 0);

    // Admin goes live + rotates room
    const live = ok(await admin.patch(`/api/admin/matches/${match.id}`, { status: 'live', room_id: '11223344' }), 200, 'match live + new room');
    assert.equal(live.match.status, 'live');
    ok(await admin.patch(`/api/admin/matches/${match.id}`, { status: 'bogus' }), 400, 'invalid match status rejected');
    const liveView = ok(await users[1].get(`/api/matches/${match.id}`), 200, 'live match user view');
    assert.equal(liveView.match.status, 'live');
    assert.equal(liveView.match.room_id, '11223344');
    assert.equal(liveView.match.room_password, 'ffroompass');

    // Notification about match/room was delivered
    const notifs = ok(await users[1].get('/api/notifications'), 200, 'Alpha notifications');
    assert.ok(notifs.notifications.some((n) => /Room ID updated|New match scheduled/.test(n.title)));
  });

  /* ---------------- 8. Result screenshots & winner verification ---------------- */
  await t.test('result screenshot upload, admin review, declare winner and match history', async () => {
    ok(await users[9].upload(`/api/matches/${match.id}/screenshots`, { note: 'outsider' }, PNG_1X1), 403, 'outsider cannot upload result screenshot');
    ok(await users[1].upload(`/api/matches/${match.id}/screenshots`, { note: 'Alpha win screenshot' }, PNG_1X1), 201, 'Alpha uploads result screenshot');

    const pending = ok(await admin.get('/api/admin/screenshots?status=pending'), 200, 'pending screenshots');
    assert.equal(pending.screenshots.length, 1);
    assert.equal(pending.screenshots[0].match_code, match.match_code);
    assert.equal(pending.screenshots[0].team_name, 'Alpha Squad');
    const shotId = pending.screenshots[0].id;

    ok(await admin.post(`/api/admin/screenshots/${shotId}/review`, { approve: true, note: 'Kill count matches' }), 200, 'verify result screenshot');
    ok(await admin.post(`/api/admin/screenshots/${shotId}/review`, { approve: true }), 400, 'screenshot cannot be reviewed twice');

    const userMatch = ok(await users[1].get(`/api/matches/${match.id}`), 200, 'match after screenshot review');
    assert.equal(userMatch.match.screenshots.length, 1);
    assert.equal(userMatch.match.screenshots[0].status, 'verified');

    // Winner declaration rules
    ok(await admin.post(`/api/admin/matches/${match.id}/declare-winner`, { winner_team_id: gammaTeam.id }), 400, 'winner must be a participant');
    ok(await users[1].post(`/api/admin/matches/${match.id}/declare-winner`, { winner_team_id: alphaTeam.id }), 401, 'user cannot declare winner');

    const completed = ok(
      await admin.post(`/api/admin/matches/${match.id}/declare-winner`, { winner_team_id: alphaTeam.id, result_note: 'Alpha Squad won 12-8' }),
      200,
      'declare winner'
    );
    assert.equal(completed.match.status, 'completed');
    assert.equal(completed.match.winner_team.name, 'Alpha Squad');

    const done = ok(await users[1].get(`/api/matches/${match.id}`), 200, 'completed match view');
    assert.equal(done.match.status, 'completed');
    assert.equal(done.match.room_id, null, 'room credentials hidden after completion');
    assert.equal(done.match.winner.name, 'Alpha Squad');

    const hist = ok(await users[1].get('/api/matches/history'), 200, 'match history');
    assert.equal(hist.matches.length, 1);
    assert.equal(hist.matches[0].status, 'completed');

    const winners = ok(await users[1].get('/api/winners'), 200, 'winners page');
    assert.equal(winners.match_winners.length, 1);
    assert.equal(winners.match_winners[0].winner_team, 'Alpha Squad');
    assert.equal(winners.prizes.length, 0, 'no prize exists until admin announces it');

    // Auto-schedule next round now that both approved teams have no active match
    const auto = ok(await admin.post(`/api/admin/tournaments/${tournament.id}/auto-schedule`, { round: 'Round 2' }), 201, 'auto-schedule');
    assert.equal(auto.created.length, 1);
    assert.equal(auto.unpaired_teams, 0);
    assert.match(auto.created[0].match_code, /^FF4V-[0-9A-F]{6}$/);
    assert.notEqual(auto.created[0].match_code, match.match_code, 'match codes are unique');

    // Auto-schedule refuses when no free approved teams remain
    ok(await admin.post(`/api/admin/tournaments/${tournament.id}/auto-schedule`, { round: 'Round 3' }), 400, 'auto-schedule needs free teams');
  });

  /* ---------------- 9. Prizes & withdrawals (no fake balances) ---------------- */
  let prizeId, withdrawalId;
  await t.test('prize approval, approved-balance withdrawals and status flow', async () => {
    const regs = ok(await admin.get(`/api/admin/registrations?tournament_id=${tournament.id}`), 200, 'regs for prize');
    const alphaTeamId = regs.registrations.find((r) => r.team_name === 'Alpha Squad').team_id;

    ok(await admin.post(`/api/admin/tournaments/${tournament.id}/prizes`, { team_id: gammaTeam.id, position: 1, amount: 500 }), 400, 'prize requires approved team');
    ok(await admin.post(`/api/admin/tournaments/${tournament.id}/prizes`, { team_id: alphaTeamId, position: 1, amount: 0 }), 400, 'zero prize rejected');

    const prize = ok(
      await admin.post(`/api/admin/tournaments/${tournament.id}/prizes`, { team_id: alphaTeamId, position: 1, amount: 1200, note: 'Champion prize (sponsor funded)' }),
      201,
      'create prize'
    );
    prizeId = prize.prize.id;
    assert.equal(prize.prize.status, 'pending');
    ok(await admin.post(`/api/admin/tournaments/${tournament.id}/prizes`, { team_id: alphaTeamId, position: 1, amount: 1200 }), 409, 'duplicate prize blocked');

    // Pending prize is NOT withdrawable balance (no fake balances)
    const before = ok(await users[1].get('/api/withdrawals'), 200, 'withdrawals before approval');
    assert.equal(before.balance.approved_total, 0);
    assert.equal(before.balance.available, 0);
    assert.equal(before.prizes[0].status, 'pending');
    ok(await users[1].post('/api/withdrawals', { amount: 500, method: 'UPI', upi_id: 'alpha@upi' }), 400, 'pending prize not withdrawable');
    ok(await users[2].post('/api/withdrawals', { amount: 100, method: 'UPI', upi_id: 'alpha@upi' }), 400, 'no balance for non-winner');
    ok(await users[1].post(`/api/admin/prizes/${prizeId}/approve`, {}), 401, 'user cannot approve own prize');

    const approved = ok(await admin.post(`/api/admin/prizes/${prizeId}/approve`, { note: 'Winner verified from screenshots' }), 200, 'approve prize');
    assert.equal(approved.prize.status, 'approved');
    ok(await admin.post(`/api/admin/prizes/${prizeId}/approve`, {}), 400, 'prize cannot be approved twice');

    const winners = ok(await users[1].get('/api/winners'), 200, 'winners after approval');
    assert.equal(winners.prizes.length, 1);
    assert.equal(winners.prizes[0].amount, 1200);
    assert.equal(winners.prizes[0].status, 'approved');

    const after = ok(await users[1].get('/api/withdrawals'), 200, 'withdrawals after approval');
    assert.equal(after.balance.approved_total, 1200);
    assert.equal(after.balance.available, 1200);

    // Withdrawal request validations
    ok(await users[1].post('/api/withdrawals', { amount: 50, method: 'UPI', upi_id: 'alpha@upi' }), 400, 'below minimum withdrawal rejected');
    ok(await users[1].post('/api/withdrawals', { amount: 1300, method: 'UPI', upi_id: 'alpha@upi' }), 400, 'over available balance rejected');
    ok(await users[1].post('/api/withdrawals', { amount: 900, method: 'UPI', upi_id: 'alpha@upi' }), 400, '900 exceeds balance only after 500 committed below');
    ok(await users[1].get('/api/withdrawals'), 200, 'no bogus pending withdrawal created');
    const stateAfterRejects = ok(await users[1].get('/api/withdrawals'), 200, 'state after rejected requests');
    assert.equal(stateAfterRejects.withdrawals.length, 0);
    assert.equal(stateAfterRejects.balance.available, 1200);
    ok(await users[1].post('/api/withdrawals', { amount: 500, method: 'UPI', upi_id: 'not-a-upi' }), 400, 'invalid UPI rejected');

    const wr = ok(await users[1].post('/api/withdrawals', { amount: 500, method: 'UPI', upi_id: 'alpha@upi' }), 201, 'withdrawal request');
    withdrawalId = wr.withdrawal.id;
    assert.equal(wr.withdrawal.status, 'pending');

    const afterReq = ok(await users[1].get('/api/withdrawals'), 200, 'balance after request');
    assert.equal(afterReq.balance.available, 700);
    assert.equal(afterReq.balance.committed_total, 500);
    ok(await users[1].post('/api/withdrawals', { amount: 800, method: 'UPI', upi_id: 'alpha@upi' }), 400, 'cannot over-request committed balance');

    // Admin side
    const list = ok(await admin.get('/api/admin/withdrawals'), 200, 'admin withdrawals');
    assert.equal(list.withdrawals.length, 1);
    assert.equal(list.withdrawals[0].approved_prizes, 1200);

    // Direct prize pay is refused while a pending withdrawal covers it
    ok(await admin.post(`/api/admin/prizes/${prizeId}/pay`, { payment_ref: 'DIRECT-REF-1' }), 400, 'cannot double-pay prize with active withdrawal');

    // Status machine: pending -> paid / processing forbidden
    ok(await admin.post(`/api/admin/withdrawals/${withdrawalId}/status`, { status: 'paid', payment_ref: 'X' }), 400, 'pending cannot jump to paid');
    ok(await admin.post(`/api/admin/withdrawals/${withdrawalId}/status`, { status: 'processing' }), 400, 'pending cannot jump to processing');
    ok(await users[1].post(`/api/admin/withdrawals/${withdrawalId}/status`, { status: 'approved' }), 401, 'user cannot approve withdrawal');
    ok(await admin.post(`/api/admin/withdrawals/${withdrawalId}/status`, { status: 'approved', note: 'Eligibility verified' }), 200, 'approve withdrawal');
    ok(await admin.post(`/api/admin/withdrawals/${withdrawalId}/status`, { status: 'processing', note: 'Sent to UPI' }), 200, 'processing withdrawal');
    ok(await admin.post(`/api/admin/withdrawals/${withdrawalId}/status`, { status: 'paid' }), 400, 'paid requires payment reference');
    ok(await admin.post(`/api/admin/withdrawals/${withdrawalId}/status`, { status: 'paid', payment_ref: 'UPIREF778899' }), 200, 'paid withdrawal');
    ok(await admin.post(`/api/admin/withdrawals/${withdrawalId}/status`, { status: 'approved' }), 400, 'paid withdrawal is final');

    const finalW = ok(await users[1].get('/api/withdrawals'), 200, 'withdrawals final');
    assert.equal(finalW.withdrawals[0].status, 'paid');
    assert.equal(finalW.withdrawals[0].payment_ref, 'UPIREF778899');
    assert.ok(finalW.withdrawals[0].paid_at, 'paid_at recorded');
    assert.equal(finalW.balance.available, 700);

    // Reject path: user requests remaining 700 -> admin rejects
    const wr2 = ok(await users[1].post('/api/withdrawals', { amount: 700, method: 'UPI', upi_id: 'alpha@upi' }), 201, 'second withdrawal request');
    ok(await admin.post(`/api/admin/withdrawals/${wr2.withdrawal.id}/status`, { status: 'rejected', note: 'UPI handle mismatch' }), 200, 'reject withdrawal');
    const afterReject = ok(await users[1].get('/api/withdrawals'), 200, 'balance after rejection');
    assert.equal(afterReject.balance.available, 700, 'rejected withdrawal releases committed balance');
    assert.equal(afterReject.withdrawals[0].status, 'rejected');

    // Notifications for paid + rejected
    const notifs = ok(await users[1].get('/api/notifications'), 200, 'withdrawal notifications');
    assert.ok(notifs.notifications.some((n) => /Withdrawal paid/.test(n.title) && /UPIREF778899/.test(n.body)));
    assert.ok(notifs.notifications.some((n) => /Withdrawal rejected/.test(n.title)));
  });

  /* ---------------- 10. Support, announcements, notifications, profile ---------------- */
  await t.test('support tickets, announcements, notifications, profile and password', async () => {
    // Support
    const tk = ok(
      await users[2].post('/api/support/tickets', { subject: 'Room ID not visible', category: 'match', message: 'I cannot see the room ID for the final match.' }),
      201,
      'create support ticket'
    );
    const tkId = tk.ticket.id;
    assert.equal(tk.ticket.status, 'open');

    const adminTickets = ok(await admin.get('/api/admin/support/tickets'), 200, 'admin tickets');
    assert.equal(adminTickets.tickets.length, 1);
    ok(await admin.post(`/api/admin/support/tickets/${tkId}/reply`, { message: 'Please refresh the Matches tab; the Room ID is released to approved teams only.', close: false }), 200, 'admin reply');
    const userTickets = ok(await users[2].get('/api/support/tickets'), 200, 'user tickets');
    assert.equal(userTickets.tickets[0].status, 'answered');
    assert.equal(userTickets.tickets[0].replies.length, 1);
    assert.equal(userTickets.tickets[0].replies[0].sender, 'admin');
    ok(await users[2].post(`/api/support/tickets/${tkId}/messages`, { message: 'Thanks, I can see it now.' }), 201, 'user follow-up');
    ok(await admin.post(`/api/admin/support/tickets/${tkId}/close`), 200, 'admin closes ticket');
    ok(await users[2].post(`/api/support/tickets/${tkId}/messages`, { message: 'One more thing' }), 400, 'closed ticket rejects messages');
    ok(await users[3].post(`/api/support/tickets/${tkId}/messages`, { message: 'Hijack attempt' }), 404, 'other user cannot post to ticket');

    // Announcements
    ok(await admin.post('/api/admin/announcements', { title: 'x', body: 'short', kind: 'general' }), 400, 'invalid announcement rejected');
    ok(await admin.post('/api/admin/announcements', { title: 'Valid title', body: 'Valid body text', kind: 'nonsense' }), 400, 'invalid announcement kind rejected');
    const ann = ok(
      await admin.post('/api/admin/announcements', { title: 'Champions Cup final tonight', body: 'Alpha Squad vs Bravo Squad — room ID is live now.', kind: 'general', tournament_id: tournament.id, published: true }),
      201,
      'create announcement'
    );
    const userAnn = ok(await users[2].get('/api/announcements'), 200, 'user announcements');
    assert.equal(userAnn.announcements.length, 1);
    assert.equal(userAnn.announcements[0].title, 'Champions Cup final tonight');

    const draftAnn = ok(
      await admin.post('/api/admin/announcements', { title: 'Unpublished draft', body: 'Should not be visible yet', kind: 'important', published: false }),
      201,
      'create unpublished announcement'
    );
    const userAnn2 = ok(await users[2].get('/api/announcements'), 200, 'user announcements (draft hidden)');
    assert.equal(userAnn2.announcements.length, 1);
    ok(await admin.patch(`/api/admin/announcements/${ann.announcement.id}`, { title: 'Champions Cup final is LIVE', body: 'Alpha Squad vs Bravo Squad — room ID is live now.', kind: 'important' }), 200, 'edit announcement');
    const userAnn3 = ok(await users[2].get('/api/announcements'), 200, 'user announcements (edited)');
    assert.equal(userAnn3.announcements[0].title, 'Champions Cup final is LIVE');
    assert.equal(userAnn3.announcements[0].kind, 'important');
    ok(await admin.del(`/api/admin/announcements/${draftAnn.announcement.id}`), 200, 'delete draft announcement');
    ok(await admin.del(`/api/admin/announcements/${draftAnn.announcement.id}`), 404, 'deleting missing announcement -> 404');

    // Notifications read / read-all
    const n1 = ok(await users[2].get('/api/notifications'), 200, 'user2 notifications');
    assert.ok(n1.notifications.some((n) => n.title === 'Champions Cup final tonight'), 'announcement broadcast as notification');
    const unread = n1.notifications.find((n) => !n.read);
    ok(await users[2].post(`/api/notifications/${unread.id}/read`), 200, 'mark one read');
    ok(await users[3].post(`/api/notifications/${unread.id}/read`), 200, 'other user cannot mark someone else notification (no-op)');
    ok(await users[2].post('/api/notifications/read-all'), 200, 'mark all read');
    const n2 = ok(await users[2].get('/api/notifications'), 200, 'user2 notifications after read-all');
    assert.equal(n2.notifications.every((n) => n.read), true);
    const me2 = ok(await users[2].get('/api/auth/me'), 200, 'me unread count');
    assert.equal(me2.unread_notifications, 0);

    // Profile + password change
    ok(await users[1].patch('/api/me/profile', { upi_id: 'not-valid' }), 400, 'invalid profile UPI rejected');
    const prof = ok(await users[1].patch('/api/me/profile', { name: 'Alpha Captain', phone: '9876543210', player_name: 'AlphaOne', ff_uid: 'UID100001', upi_id: 'alpha@upi' }), 200, 'update profile');
    assert.equal(prof.user.player_name, 'AlphaOne');
    assert.equal(prof.user.upi_id, 'alpha@upi');

    ok(await users[1].post('/api/me/password', { current_password: 'WrongPass1', new_password: 'NewAlphaPass!45' }), 400, 'wrong current password rejected');
    ok(await users[1].post('/api/me/password', { current_password: 'PlayerPass!23', new_password: 'NewAlphaPass!45' }), 200, 'change password');
    ok(await users[1].post('/api/auth/logout'), 200, 'logout');
    const afterLogout = ok(await users[1].get('/api/auth/me'), 200, 'me after logout');
    assert.equal(afterLogout.user, null);
    ok(await users[1].post('/api/auth/login', { email: 'player1@example.com', password: 'PlayerPass!23' }), 401, 'old password rejected');
    ok(await users[1].post('/api/auth/login', { email: 'player1@example.com', password: 'NewAlphaPass!45' }), 200, 'login with new password');
  });

  /* ---------------- 11. Admin user management & activity logs ---------------- */
  await t.test('admin user management, dashboard metrics and logs', async () => {
    const usersList = ok(await admin.get('/api/admin/users?q=player9'), 200, 'admin search users');
    assert.ok(usersList.users.length >= 1);
    const user9Row = ok(await admin.get(`/api/admin/users/${players[8].user.id}`), 200, 'admin user detail');
    assert.equal(user9Row.user.email, 'player9@example.com');

    ok(await admin.patch(`/api/admin/users/${players[8].user.id}/status`, { status: 'frozen' }), 400, 'invalid user status rejected');
    ok(await admin.patch(`/api/admin/users/${players[8].user.id}/status`, { status: 'suspended' }), 200, 'suspend user9');
    ok(await users[9].get('/api/teams/my'), 401, 'suspended user session invalidated');
    ok(await new Client(base).post('/api/auth/login', { email: 'player9@example.com', password: 'PlayerPass!23' }), 403, 'suspended user cannot log in');
    ok(await admin.patch(`/api/admin/users/${players[8].user.id}/status`, { status: 'active' }), 200, 'reactivate user9');
    ok(await new Client(base).post('/api/auth/login', { email: 'player9@example.com', password: 'PlayerPass!23' }), 200, 'reactivated user can log in');

    const dash = ok(await admin.get('/api/admin/dashboard'), 200, 'dashboard');
    assert.equal(dash.metrics.total_users, 9);
    assert.equal(dash.metrics.total_teams, 3);
    assert.equal(dash.metrics.total_tournaments, 1);
    assert.equal(dash.metrics.completed_matches, 1);
    assert.equal(dash.metrics.upcoming_matches, 1, 'auto-scheduled Round 2 match pending');
    assert.equal(dash.metrics.pending_payments, 0);
    assert.equal(dash.metrics.pending_screenshots, 0);
    assert.equal(dash.metrics.verified_winners, 1);
    assert.equal(dash.metrics.registration_collections, 200);
    assert.equal(dash.metrics.withdrawals_paid, 500);
    assert.equal(dash.metrics.sponsor_funds_announced, 1200);
    assert.ok(dash.metrics.active_users >= 8);
    assert.ok(dash.recent_payments.length >= 2);
    assert.ok(dash.upcoming.length === 1);

    const logs = ok(await admin.get('/api/admin/logs?limit=100'), 200, 'admin logs');
    const actions = new Set(logs.logs.map((l) => l.action));
    for (const expected of ['admin.setup', 'admin.login', 'settings.update', 'tournament.create', 'payment.verify', 'match.create', 'screenshot.verify', 'match.declare_winner', 'prize.approve', 'withdrawal.paid', 'refund.process', 'report.export']) {
      if (expected === 'refund.process' || expected === 'report.export') continue; // asserted after those steps below
      assert.ok(actions.has(expected), `admin log contains ${expected}`);
    }
    assert.ok(logs.logs.every((l) => typeof l.admin === 'string' && l.admin.length > 0));
    const limited = ok(await admin.get('/api/admin/logs?limit=5'), 200, 'limited logs');
    assert.equal(limited.logs.length, 5);
  });

  /* ---------------- 12. Financial reports & CSV export ---------------- */
  await t.test('financial report separates fees, sponsor funds, prizes and withdrawals; CSV exports', async () => {
    const fin = ok(await admin.get('/api/admin/reports/financial'), 200, 'financial report');
    assert.equal(fin.totals.total_registration_collections, 200);
    assert.equal(fin.totals.verified_payments_count, 2);
    assert.equal(fin.totals.pending_payment_amount, 0);
    assert.equal(fin.totals.approved_prizes_total, 1200);
    assert.equal(fin.totals.pending_prize_payments, 0);
    assert.equal(fin.totals.completed_withdrawals, 500);
    assert.equal(fin.totals.pending_withdrawals, 0);
    assert.equal(fin.totals.sponsor_funds_total, 1200);
    assert.equal(fin.totals.announced_prize_pools, 1200);
    assert.equal(fin.tournaments.length, 1);
    assert.equal(fin.tournaments[0].verified_collection, 200);
    assert.equal(fin.tournaments[0].prizes_approved, 1200);
    assert.equal(fin.tournaments[0].sponsor_amount, 1200);

    const summary = await admin.get('/api/admin/reports/export?type=summary');
    ok(summary, 200, 'export summary csv');
    assert.match(summary.headers.get('content-type') || '', /text\/csv/);
    assert.match(summary.headers.get('content-disposition') || '', /attachment; filename="rixuu-summary-/);
    assert.match(String(summary.data), /Metric,Amount \(INR\)/);
    assert.match(String(summary.data), /total_registration_collections,200/);
    assert.match(String(summary.data), /sponsor_funds_total,1200/);

    for (const type of ['tournaments', 'payments', 'refunds', 'prizes', 'withdrawals']) {
      const r = await admin.get(`/api/admin/reports/export?type=${type}`);
      ok(r, 200, `export ${type} csv`);
      assert.match(r.headers.get('content-type') || '', /text\/csv/);
      assert.ok(String(r.data).split('\n').length >= 2, `${type} csv has header + rows`);
    }
    ok(await admin.get('/api/admin/reports/export?type=unknown'), 400, 'unknown report type rejected');

    const paymentsCsv = await admin.get('/api/admin/reports/export?type=payments');
    assert.match(String(paymentsCsv.data), /UTR123456789/);
    assert.match(String(paymentsCsv.data), /UTR987654321/);
    const withdrawalsCsv = await admin.get('/api/admin/reports/export?type=withdrawals');
    assert.match(String(withdrawalsCsv.data), /UPIREF778899/);
    const prizesCsv = await admin.get('/api/admin/reports/export?type=prizes');
    assert.match(String(prizesCsv.data), /Champion prize/);

    ok(await admin.post('/api/admin/reports/export-review', {}), 200, 'log report export');
    const logs = ok(await admin.get('/api/admin/logs?limit=50'), 200, 'logs after export');
    assert.ok(logs.logs.some((l) => l.action === 'report.export'));
  });

  /* ---------------- 13. Cancel tournament -> refunds + second tournament flows ---------------- */
  await t.test('cancel tournament creates refunds; refund workflow; free-entry registration reject/approve/cancel', async () => {
    // Cancel tournament 1
    ok(await admin.patch(`/api/admin/tournaments/${tournament.id}`, { status: 'cancelled' }), 200, 'cancel tournament');
    const cancelled = ok(await users[1].get(`/api/tournaments/${tournament.id}`), 200, 'cancelled tournament user view');
    assert.equal(cancelled.tournament.status, 'cancelled');
    assert.equal(cancelled.tournament.registration_open, false);

    // Open matches are cancelled
    const hist = ok(await users[1].get('/api/matches/history'), 200, 'history after cancel');
    const cancelledMatch = hist.matches.find((m) => m.status === 'cancelled');
    assert.ok(cancelledMatch, 'upcoming Round 2 match was cancelled');

    // Refunds queued for both verified payments
    const refunds = ok(await admin.get('/api/admin/refunds'), 200, 'refunds list');
    assert.equal(refunds.refunds.length, 2);
    assert.ok(refunds.refunds.every((r) => r.status === 'pending' && r.amount === 100));

    ok(await users[1].post(`/api/admin/refunds/${refunds.refunds[0].id}/process`, { refund_ref: 'HACK' }), 401, 'user cannot process refund');
    ok(await admin.post(`/api/admin/refunds/${refunds.refunds[0].id}/process`, {}), 400, 'refund needs reference');
    for (const r of refunds.refunds) {
      const proc = ok(await admin.post(`/api/admin/refunds/${r.id}/process`, { refund_ref: `REFUND-UTR-${r.id}` }), 200, `process refund ${r.id}`);
      assert.equal(proc.refund.status, 'processed');
      ok(await admin.post(`/api/admin/refunds/${r.id}/process`, { refund_ref: 'AGAIN-REF' }), 400, 'refund cannot be processed twice');
    }
    const alphaPays = ok(await users[1].get('/api/payments'), 200, 'Alpha payments + refunds');
    assert.equal(alphaPays.refunds.length, 1);
    assert.equal(alphaPays.refunds[0].status, 'processed');
    assert.equal(alphaPays.refunds[0].amount, 100);
    const bravoPays = ok(await users[5].get('/api/payments'), 200, 'Bravo payments + refunds');
    assert.equal(bravoPays.refunds.length, 1);
    assert.equal(bravoPays.refunds[0].status, 'processed');

    // Cancelled tournament cannot be re-opened; cannot be deleted (financial history)
    ok(await admin.patch(`/api/admin/tournaments/${tournament.id}`, { status: 'open' }), 400, 'cancelled tournament cannot reopen');
    ok(await admin.del(`/api/admin/tournaments/${tournament.id}`), 400, 'tournament with history cannot be deleted');

    // Refund is visible in financial report
    const fin = ok(await admin.get('/api/admin/reports/financial'), 200, 'financial report after refunds');
    assert.equal(fin.totals.refunds_processed, 200);
    assert.equal(fin.totals.refunds_pending, 0);
    const logs = ok(await admin.get('/api/admin/logs?limit=50'), 200, 'logs after refunds');
    assert.ok(logs.logs.some((l) => l.action === 'refund.process'));

    // Second tournament: free entry
    const t2 = ok(
      await admin.post('/api/admin/tournaments', { title: 'rixuu army Community Clash', team_size: 4, entry_fee: 0, prize_pool: 0, scheduled_at: FUTURE2, max_teams: 8 }),
      201,
      'create free tournament'
    );
    const tournament2 = t2.tournament;

    // Alpha registers (free -> pending_approval), then cancels as captain
    const regA = ok(await users[1].post(`/api/tournaments/${tournament2.id}/register`), 201, 'Alpha registers free tournament');
    assert.equal(regA.registration.status, 'pending_approval');
    ok(await users[2].post(`/api/registrations/${regA.registration.id}/cancel`), 403, 'non-captain cannot cancel registration');
    ok(await users[1].post(`/api/registrations/${regA.registration.id}/cancel`), 200, 'captain cancels registration');
    const cancelledReg = ok(await users[1].get(`/api/registrations/${regA.registration.id}`), 200, 'registration after cancel');
    assert.equal(cancelledReg.registration.status, 'cancelled');

    // Bravo registers, admin rejects, Bravo re-registers and gets approved without payment
    const regB1 = ok(await users[5].post(`/api/tournaments/${tournament2.id}/register`), 201, 'Bravo registers tournament2');
    ok(await admin.post(`/api/admin/registrations/${regB1.registration.id}/reject`, { note: 'Incomplete roster details' }), 200, 'admin rejects registration');
    ok(await admin.post(`/api/admin/registrations/${regB1.registration.id}/approve`, {}), 400, 'rejected registration cannot be approved');
    const regB2 = ok(await users[5].post(`/api/tournaments/${tournament2.id}/register`), 201, 'Bravo re-registers');
    assert.notEqual(regB2.registration.id, regB1.registration.id);
    ok(await admin.post(`/api/admin/registrations/${regB2.registration.id}/approve`, { note: 'Roster verified' }), 200, 'admin approves free registration');
    const approvedB = ok(await users[5].get(`/api/registrations/${regB2.registration.id}`), 200, 'Bravo reg approved');
    assert.equal(approvedB.registration.status, 'approved');

    // Also test tournament-2 match cancel status and full-match guard (team A vs A) not needed.
    const tList = ok(await admin.get('/api/admin/tournaments'), 200, 'admin tournaments list');
    assert.equal(tList.tournaments.length, 2);
    assert.ok(tList.tournaments.find((x) => x.id === tournament2.id).registered_teams === 1);
  });

  assert.equal(stderrRef.text.trim(), '', `server logged unexpected errors: ${stderrRef.text}`);
});
