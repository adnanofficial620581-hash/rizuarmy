import express from 'express';
import crypto from 'node:crypto';
import { all, get, run, tx, getSetting } from '../db.js';
import { requireUser } from '../auth.js';
import { uploadSingle, saveImageUpload } from '../uploads.js';
import {
  HttpError,
  requireString,
  optionalString,
  toInt,
  isUpiId,
  nowIso,
} from '../util.js';

const router = express.Router();
export const TEAM_SIZE = 4;

function notify(userId, title, body, kind = 'info') {
  run(
    'INSERT INTO notifications (user_id, title, body, kind, created_at) VALUES (?, ?, ?, ?, ?)',
    userId, title, body, kind, nowIso()
  );
}

function teamMembers(teamId) {
  return all(
    `SELECT tm.user_id AS membership_id, u.id, u.user_id AS user_code, u.name, u.player_name, u.ff_uid, tm.joined_at
     FROM team_members tm JOIN users u ON u.id = tm.user_id
     WHERE tm.team_id = ? ORDER BY tm.joined_at ASC`,
    teamId
  );
}

function myMembership(userId) {
  return get(
    `SELECT t.*, tm.joined_at AS joined_at FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = ?`,
    userId
  );
}

function teamView(team, viewerId) {
  const members = teamMembers(team.id);
  const isMember = members.some((m) => m.id === viewerId);
  const captain = get('SELECT id, user_id AS user_code, name, player_name FROM users WHERE id = ?', team.captain_id);
  return {
    id: team.id,
    name: team.name,
    invite_code: isMember ? team.invite_code : undefined,
    captain,
    captain_id: team.captain_id,
    member_count: members.length,
    team_size: TEAM_SIZE,
    members,
    is_member: isMember,
    is_captain: team.captain_id === viewerId,
    created_at: team.created_at,
  };
}

function canManageTeam(team, userId) {
  return team && team.captain_id === userId;
}

function activeTeamRegistration(teamId) {
  return get(
    `SELECT r.*, t.title FROM registrations r JOIN tournaments t ON t.id = r.tournament_id
     WHERE r.team_id = ? AND r.status IN ('pending_payment','under_review','approved')
       AND t.status IN ('open','closed','live')`,
    teamId
  );
}

/* ---------------- PUBLIC SETTINGS ---------------- */
router.get('/settings/public', (req, res) => {
  res.json({
    brand_name: getSetting('brand_name', 'rixuu army'),
    brand_tagline: getSetting('brand_tagline', ''),
    upi_id: getSetting('upi_id', ''),
    upi_name: getSetting('upi_name', ''),
    payment_methods: getSetting('payment_methods', 'UPI'),
    payment_instructions: getSetting('payment_instructions', ''),
    support_email: getSetting('support_email', ''),
    support_phone: getSetting('support_phone', ''),
    support_hours: getSetting('support_hours', ''),
    min_withdrawal: Number(getSetting('min_withdrawal', '100')) || 0,
    team_size: TEAM_SIZE,
  });
});

/* ---------------- TEAMS ---------------- */
router.get('/teams', requireUser, (req, res) => {
  const teams = all('SELECT * FROM teams ORDER BY created_at DESC LIMIT 200');
  const out = teams.map((t) => {
    const members = teamMembers(t.id);
    const captain = get('SELECT id, user_id AS user_code, name, player_name FROM users WHERE id = ?', t.captain_id);
    return {
      id: t.id,
      name: t.name,
      captain,
      member_count: members.length,
      team_size: TEAM_SIZE,
      open: members.length < TEAM_SIZE,
    };
  });
  res.json({ teams: out, team_size: TEAM_SIZE });
});

router.get('/teams/my', requireUser, (req, res) => {
  const team = myMembership(req.user.id);
  if (!team) return res.json({ team: null });
  const view = teamView(team, req.user.id);
  const requests = view.is_captain
    ? all(
        `SELECT tr.id, tr.created_at, u.id AS user_id, u.user_code AS user_code, u.name, u.player_name, u.ff_uid
         FROM team_requests tr JOIN (SELECT id, user_id AS user_code, name, player_name, ff_uid FROM users) u ON u.id = tr.user_id
         WHERE tr.team_id = ? AND tr.status = 'pending' ORDER BY tr.created_at ASC`,
        team.id
      )
    : [];
  res.json({ team: view, join_requests: requests, active_registration: activeTeamRegistration(team.id) || null });
});

router.post('/teams', requireUser, (req, res) => {
  const body = req.body || {};
  const name = requireString(body.name, 'Team name', { min: 3, max: 30 });
  if (!/^[a-zA-Z0-9 _.-]+$/.test(name)) throw new HttpError(400, 'Team name can use letters, numbers, spaces and . _ - only');
  if (myMembership(req.user.id)) throw new HttpError(409, 'You are already in a team. Leave your current team first.');
  const dup = get('SELECT id FROM teams WHERE name = ? COLLATE NOCASE', name);
  if (dup) throw new HttpError(409, 'A team with this name already exists');

  const inviteCode = crypto.randomBytes(4).toString('hex').toUpperCase();
  const created = tx(() => {
    const r = run('INSERT INTO teams (name, invite_code, captain_id, created_at) VALUES (?, ?, ?, ?)', name, inviteCode, req.user.id, nowIso());
    run('INSERT INTO team_members (team_id, user_id, joined_at) VALUES (?, ?, ?)', r.lastId, req.user.id, nowIso());
    return r.lastId;
  });
  const team = get('SELECT * FROM teams WHERE id = ?', created);
  res.status(201).json({ team: teamView(team, req.user.id) });
});

router.post('/teams/join', requireUser, (req, res) => {
  const body = req.body || {};
  if (myMembership(req.user.id)) throw new HttpError(409, 'You are already in a team. Leave your current team first.');

  let team;
  const code = optionalString(body.invite_code, 'Invite code', { max: 20 }).toUpperCase();
  const teamId = body.team_id !== undefined && body.team_id !== null && body.team_id !== '' ? toInt(body.team_id, 'Team ID', { min: 1 }) : null;
  if (code) {
    team = get('SELECT * FROM teams WHERE invite_code = ?', code);
    if (!team) throw new HttpError(404, 'No team found for this invite code');
  } else if (teamId) {
    team = get('SELECT * FROM teams WHERE id = ?', teamId);
    if (!team) throw new HttpError(404, 'Team not found');
  } else {
    throw new HttpError(400, 'Enter an invite code or choose a team to join');
  }

  const count = get('SELECT COUNT(*) AS c FROM team_members WHERE team_id = ?', team.id).c;
  if (count >= TEAM_SIZE) throw new HttpError(400, 'This team is already full (4/4 players)');
  if (activeTeamRegistration(team.id)) throw new HttpError(400, 'This team is registered in an active tournament and cannot change players now');

  const user = req.user;
  const pending = get('SELECT * FROM team_requests WHERE team_id = ? AND user_id = ?', team.id, user.id);

  if (code && team.invite_code === code) {
    // Invite link/code joins directly, captain is notified.
    tx(() => {
      run('INSERT OR IGNORE INTO team_members (team_id, user_id, joined_at) VALUES (?, ?, ?)', team.id, user.id, nowIso());
      run("UPDATE team_requests SET status = 'approved' WHERE team_id = ? AND user_id = ? AND status = 'pending'", team.id, user.id);
    });
    notify(team.captain_id, 'New team member joined', `${user.player_name} joined your team "${team.name}" using the invite code.`, 'team');
    return res.status(201).json({ team: teamView(get('SELECT * FROM teams WHERE id = ?', team.id), req.user.id), joined: true });
  }

  if (pending && pending.status === 'pending') throw new HttpError(409, 'You already have a pending join request for this team');
  tx(() => {
    if (pending) {
      run("UPDATE team_requests SET status = 'pending', created_at = ? WHERE id = ?", nowIso(), pending.id);
    } else {
      run('INSERT INTO team_requests (team_id, user_id, status, created_at) VALUES (?, ?, ?, ?)', team.id, user.id, 'pending', nowIso());
    }
  });
  notify(team.captain_id, 'New join request', `${user.player_name} (UID ${user.ff_uid}) wants to join your team "${team.name}".`, 'team');
  res.status(201).json({ requested: true, message: 'Join request sent to the team captain' });
});

router.post('/teams/requests/:id/review', requireUser, (req, res) => {
  const id = toInt(req.params.id, 'Request ID', { min: 1 });
  const body = req.body || {};
  const approve = body.approve === true || body.action === 'approve';
  const reqRow = get('SELECT * FROM team_requests WHERE id = ?', id);
  if (!reqRow) throw new HttpError(404, 'Join request not found');
  const team = get('SELECT * FROM teams WHERE id = ?', reqRow.team_id);
  if (!canManageTeam(team, req.user.id)) throw new HttpError(403, 'Only the team captain can review join requests');
  if (reqRow.status !== 'pending') throw new HttpError(400, 'This request was already reviewed');

  if (!approve) {
    run("UPDATE team_requests SET status = 'rejected' WHERE id = ?", id);
    notify(reqRow.user_id, 'Join request declined', `Your request to join "${team.name}" was declined.`, 'team');
    return res.json({ ok: true });
  }

  if (myMembership(reqRow.user_id)) {
    run("UPDATE team_requests SET status = 'rejected' WHERE id = ?", id);
    throw new HttpError(400, 'This player has already joined another team');
  }
  const count = get('SELECT COUNT(*) AS c FROM team_members WHERE team_id = ?', team.id).c;
  if (count >= TEAM_SIZE) throw new HttpError(400, 'Your team is already full (4/4 players)');
  if (activeTeamRegistration(team.id)) throw new HttpError(400, 'Your team is registered in an active tournament and cannot change players now');

  tx(() => {
    run("UPDATE team_requests SET status = 'approved' WHERE id = ?", id);
    run('INSERT INTO team_members (team_id, user_id, joined_at) VALUES (?, ?, ?)', team.id, reqRow.user_id, nowIso());
    run("UPDATE team_requests SET status = 'rejected' WHERE team_id = ? AND user_id = ? AND status = 'pending'", team.id, reqRow.user_id);
  });
  notify(reqRow.user_id, 'Welcome to the team!', `You joined "${team.name}". Your captain can now register the team for tournaments.`, 'team');
  res.json({ ok: true });
});

router.delete('/teams/:id/members/:userId', requireUser, (req, res) => {
  const teamId = toInt(req.params.id, 'Team ID', { min: 1 });
  const userId = toInt(req.params.userId, 'User ID', { min: 1 });
  const team = get('SELECT * FROM teams WHERE id = ?', teamId);
  if (!team) throw new HttpError(404, 'Team not found');
  if (!canManageTeam(team, req.user.id)) throw new HttpError(403, 'Only the team captain can remove members');
  if (userId === team.captain_id) throw new HttpError(400, 'The captain cannot be removed');
  if (activeTeamRegistration(team.id)) throw new HttpError(400, 'This team is registered in an active tournament and cannot change players now');
  const member = get('SELECT * FROM team_members WHERE team_id = ? AND user_id = ?', teamId, userId);
  if (!member) throw new HttpError(404, 'This player is not in your team');
  run('DELETE FROM team_members WHERE team_id = ? AND user_id = ?', teamId, userId);
  notify(userId, 'Removed from team', `You were removed from team "${team.name}" by the captain.`, 'team');
  res.json({ ok: true });
});

router.post('/teams/leave', requireUser, (req, res) => {
  const team = myMembership(req.user.id);
  if (!team) throw new HttpError(400, 'You are not in a team');
  if (activeTeamRegistration(team.id)) throw new HttpError(400, 'Your team is registered in an active tournament. You cannot leave now.');
  if (team.captain_id === req.user.id) {
    const others = get('SELECT COUNT(*) AS c FROM team_members WHERE team_id = ? AND user_id <> ?', team.id, req.user.id).c;
    if (others > 0) throw new HttpError(400, 'You are the captain. Remove all members first or disband the team.');
    tx(() => {
      run('DELETE FROM team_requests WHERE team_id = ?', team.id);
      run('DELETE FROM teams WHERE id = ?', team.id);
    });
    return res.json({ ok: true, disbanded: true });
  }
  run('DELETE FROM team_members WHERE team_id = ? AND user_id = ?', team.id, req.user.id);
  notify(team.captain_id, 'Member left team', `${req.user.player_name} left your team "${team.name}".`, 'team');
  res.json({ ok: true });
});

router.patch('/teams/:id', requireUser, (req, res) => {
  const teamId = toInt(req.params.id, 'Team ID', { min: 1 });
  const team = get('SELECT * FROM teams WHERE id = ?', teamId);
  if (!team) throw new HttpError(404, 'Team not found');
  if (!canManageTeam(team, req.user.id)) throw new HttpError(403, 'Only the team captain can edit the team');
  const body = req.body || {};
  const name = requireString(body.name, 'Team name', { min: 3, max: 30 });
  if (!/^[a-zA-Z0-9 _.-]+$/.test(name)) throw new HttpError(400, 'Team name can use letters, numbers, spaces and . _ - only');
  const dup = get('SELECT id FROM teams WHERE name = ? COLLATE NOCASE AND id <> ?', name, teamId);
  if (dup) throw new HttpError(409, 'A team with this name already exists');
  run('UPDATE teams SET name = ? WHERE id = ?', name, teamId);
  res.json({ team: teamView(get('SELECT * FROM teams WHERE id = ?', teamId), req.user.id) });
});

router.post('/teams/:id/invite/rotate', requireUser, (req, res) => {
  const teamId = toInt(req.params.id, 'Team ID', { min: 1 });
  const team = get('SELECT * FROM teams WHERE id = ?', teamId);
  if (!team) throw new HttpError(404, 'Team not found');
  if (!canManageTeam(team, req.user.id)) throw new HttpError(403, 'Only the team captain can rotate the invite code');
  const code = crypto.randomBytes(4).toString('hex').toUpperCase();
  run('UPDATE teams SET invite_code = ? WHERE id = ?', code, teamId);
  res.json({ team: teamView(get('SELECT * FROM teams WHERE id = ?', teamId), req.user.id) });
});

/* ---------------- TOURNAMENTS ---------------- */
function tournamentView(t, userId) {
  const approved = get("SELECT COUNT(*) AS c FROM registrations WHERE tournament_id = ? AND status = 'approved'", t.id).c;
  const pending = get("SELECT COUNT(*) AS c FROM registrations WHERE tournament_id = ? AND status IN ('pending_payment','under_review')", t.id).c;
  const rows = get(`SELECT
      (SELECT COUNT(*) FROM registrations WHERE tournament_id = ? AND status = 'approved') AS approved_teams,
      (SELECT COUNT(*) FROM registrations WHERE tournament_id = ? AND status IN ('pending_payment','under_review')) AS pending_teams`,
    t.id, t.id);
  const reg = userId
    ? get(
        `SELECT r.*, tms.name AS team_name FROM registrations r JOIN team_members tm ON tm.team_id = r.team_id AND tm.user_id = ?
         JOIN teams tms ON tms.id = r.team_id WHERE r.tournament_id = ? ORDER BY r.id DESC LIMIT 1`,
        userId, t.id
      )
    : null;
  const myTeam = userId ? myMembership(userId) : null;
  const anyReg = myTeam ? get('SELECT * FROM registrations WHERE tournament_id = ? AND team_id = ?', t.id, myTeam.id) : null;
  const fee = Number(t.entry_fee);
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    team_size: t.team_size,
    entry_fee: fee,
    prize_pool: Number(t.prize_pool),
    first_prize: Number(t.first_prize),
    prize_details: t.prize_details,
    sponsor_name: t.sponsor_name,
    scheduled_at: t.scheduled_at,
    registration_deadline: t.registration_deadline,
    max_teams: t.max_teams,
    rules: t.rules,
    status: t.status,
    approved_teams: rows.approved_teams,
    pending_teams: rows.pending_teams,
    my_registration: anyReg
      ? {
          id: anyReg.id,
          status: anyReg.status,
          team_id: anyReg.team_id,
          team_name: myTeam.name,
          created_at: anyReg.created_at,
        }
      : null,
    registration_open:
      t.status === 'open' &&
      rows.approved_teams < t.max_teams &&
      (!t.registration_deadline || new Date(t.registration_deadline).getTime() > Date.now()),
  };
}

router.get('/tournaments', requireUser, (req, res) => {
  const rows = all('SELECT * FROM tournaments ORDER BY CASE WHEN status = \'cancelled\' THEN 1 ELSE 0 END, scheduled_at ASC');
  res.json({ tournaments: rows.map((t) => tournamentView(t, req.user.id)) });
});

router.get('/tournaments/:id', requireUser, (req, res) => {
  const id = toInt(req.params.id, 'Tournament ID', { min: 1 });
  const t = get('SELECT * FROM tournaments WHERE id = ?', id);
  if (!t) throw new HttpError(404, 'Tournament not found');
  const view = tournamentView(t, req.user.id);
  const payments = view.my_registration
    ? all('SELECT id, amount, method, txn_id, screenshot, status, admin_note, created_at, verified_at FROM payments WHERE registration_id = ? ORDER BY id DESC', view.my_registration.id)
    : [];
  const winners = all(
    `SELECT p.position, p.amount, p.status, p.created_at, tms.name AS team_name
     FROM prizes p JOIN teams tms ON tms.id = p.team_id
     WHERE p.tournament_id = ? AND p.status IN ('approved','paid') ORDER BY p.position ASC`,
    id
  );
  res.json({
    tournament: view,
    payments,
    winners,
    payment_settings: {
      upi_id: getSetting('upi_id', ''),
      upi_name: getSetting('upi_name', ''),
      payment_methods: getSetting('payment_methods', 'UPI'),
      payment_instructions: getSetting('payment_instructions', ''),
    },
  });
});

router.post('/tournaments/:id/register', requireUser, (req, res) => {
  const id = toInt(req.params.id, 'Tournament ID', { min: 1 });
  const t = get('SELECT * FROM tournaments WHERE id = ?', id);
  if (!t) throw new HttpError(404, 'Tournament not found');
  if (t.status !== 'open') throw new HttpError(400, 'Registration is not open for this tournament');
  if (t.registration_deadline && new Date(t.registration_deadline).getTime() <= Date.now()) {
    throw new HttpError(400, 'The registration deadline has passed');
  }
  const team = myMembership(req.user.id);
  if (!team) throw new HttpError(400, 'Create or join a team before registering');
  if (team.captain_id !== req.user.id) throw new HttpError(403, 'Only the team captain can register the team');
  const members = get('SELECT COUNT(*) AS c FROM team_members WHERE team_id = ?', team.id).c;
  if (members !== t.team_size) {
    throw new HttpError(400, `Your team must have exactly ${t.team_size} players to register (currently ${members})`);
  }
  if (activeTeamRegistration(team.id)) throw new HttpError(409, 'Your team is already registered in an active tournament');
  const existing = get('SELECT * FROM registrations WHERE tournament_id = ? AND team_id = ?', id, team.id);
  if (existing && existing.status !== 'rejected' && existing.status !== 'cancelled') {
    throw new HttpError(409, 'Your team is already registered for this tournament');
  }
  if (existing && (existing.status === 'rejected' || existing.status === 'cancelled')) {
    run('DELETE FROM payments WHERE registration_id = ?', existing.id);
    run('DELETE FROM registrations WHERE id = ?', existing.id);
  }
  const approvedCount = get("SELECT COUNT(*) AS c FROM registrations WHERE tournament_id = ? AND status = 'approved'", id).c;
  if (approvedCount >= t.max_teams) throw new HttpError(400, 'This tournament is full');

  const fee = Number(t.entry_fee);
  const status = fee > 0 ? 'pending_payment' : 'pending_approval';
  const r = run(
    'INSERT INTO registrations (tournament_id, team_id, user_id, status, created_at) VALUES (?, ?, ?, ?, ?)',
    id, team.id, req.user.id, status, nowIso()
  );
  run(
    'INSERT INTO notifications (user_id, title, body, kind, created_at) VALUES (?, ?, ?, ?, ?)',
    req.user.id,
    'Tournament registration submitted',
    fee > 0
      ? `Team "${team.name}" is registered for "${t.title}". Pay the ₹${fee} entry fee and submit your payment proof to complete registration.`
      : `Team "${team.name}" is registered for "${t.title}". Your registration is awaiting admin approval.`,
    'tournament',
    nowIso()
  );
  res.status(201).json({ registration: get('SELECT * FROM registrations WHERE id = ?', r.lastId), entry_fee: fee });
});

router.get('/registrations/:id', requireUser, (req, res) => {
  const id = toInt(req.params.id, 'Registration ID', { min: 1 });
  const reg = get('SELECT * FROM registrations WHERE id = ?', id);
  if (!reg) throw new HttpError(404, 'Registration not found');
  const team = get('SELECT * FROM teams WHERE id = ?', reg.team_id);
  const member = get('SELECT 1 AS ok FROM team_members WHERE team_id = ? AND user_id = ?', reg.team_id, req.user.id);
  if (!member && !canManageTeam(team, req.user.id)) throw new HttpError(403, 'You do not have access to this registration');
  const t = get('SELECT * FROM tournaments WHERE id = ?', reg.tournament_id);
  const payments = all('SELECT id, amount, method, txn_id, screenshot, status, admin_note, created_at, verified_at FROM payments WHERE registration_id = ? ORDER BY id DESC', id);
  res.json({
    registration: { ...reg, tournament_title: t.title, entry_fee: t.entry_fee, team_name: team.name },
    payments,
    payment_settings: {
      upi_id: getSetting('upi_id', ''),
      upi_name: getSetting('upi_name', ''),
      payment_methods: getSetting('payment_methods', 'UPI'),
      payment_instructions: getSetting('payment_instructions', ''),
    },
  });
});

router.post('/registrations/:id/cancel', requireUser, (req, res) => {
  const id = toInt(req.params.id, 'Registration ID', { min: 1 });
  const reg = get('SELECT * FROM registrations WHERE id = ?', id);
  if (!reg) throw new HttpError(404, 'Registration not found');
  const team = get('SELECT * FROM teams WHERE id = ?', reg.team_id);
  if (!canManageTeam(team, req.user.id)) throw new HttpError(403, 'Only the team captain can cancel the registration');
  if (!['pending_payment', 'pending_approval', 'under_review'].includes(reg.status)) {
    throw new HttpError(400, 'This registration can no longer be cancelled. Please contact support.');
  }
  const verifiedPayment = get("SELECT id FROM payments WHERE registration_id = ? AND status = 'verified'", id);
  if (verifiedPayment) throw new HttpError(400, 'Your payment is already verified. Please contact support for help.');
  run("UPDATE registrations SET status = 'cancelled', note = 'Cancelled by team captain', reviewed_at = ? WHERE id = ?", nowIso(), id);
  res.json({ ok: true });
});

/* ---------------- PAYMENTS ---------------- */
router.post('/registrations/:id/payment', requireUser, uploadSingle('screenshot'), (req, res) => {
  const id = toInt(req.params.id, 'Registration ID', { min: 1 });
  const reg = get('SELECT * FROM registrations WHERE id = ?', id);
  if (!reg) throw new HttpError(404, 'Registration not found');
  const team = get('SELECT * FROM teams WHERE id = ?', reg.team_id);
  if (!canManageTeam(team, req.user.id)) throw new HttpError(403, 'Only the team captain can submit payment');
  if (reg.status !== 'pending_payment') {
    throw new HttpError(400, reg.status === 'under_review'
      ? 'Your payment is already under review by the admin'
      : reg.status === 'approved'
        ? 'Your registration is already approved'
        : 'Payment is not required for this registration');
  }
  const t = get('SELECT * FROM tournaments WHERE id = ?', reg.tournament_id);
  if (t.status === 'cancelled' || t.status === 'completed') throw new HttpError(400, 'This tournament is no longer accepting payments');
  const body = req.body || {};
  const method = requireString(body.method || 'UPI', 'Payment method', { min: 2, max: 30 });
  const txnId = requireString(body.txn_id, 'Transaction ID / UTR', { min: 6, max: 60 });
  if (!/^[0-9A-Za-z-]+$/.test(txnId)) throw new HttpError(400, 'Transaction ID / UTR should be letters and numbers only');
  const notes = optionalString(body.note, 'Note', { max: 300 });
  if (!req.file) throw new HttpError(400, 'Please upload a screenshot of your payment');
  const filename = saveImageUpload(req.file, 'pay');

  tx(() => {
    run(
      `INSERT INTO payments (registration_id, tournament_id, user_id, amount, method, txn_id, screenshot, status, admin_note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      reg.id, t.id, req.user.id, Number(t.entry_fee), method, txnId, filename, notes, nowIso()
    );
    run("UPDATE registrations SET status = 'under_review' WHERE id = ?", reg.id);
  });
  notify(
    req.user.id,
    'Payment submitted for verification',
    `We received your payment for "${t.title}". The owner will verify it shortly. No entry is confirmed until verification.`,
    'payment'
  );
  res.status(201).json({ ok: true, message: 'Payment submitted. Await admin verification.' });
});

router.get('/payments', requireUser, (req, res) => {
  const rows = all(
    `SELECT p.id, p.amount, p.method, p.txn_id, p.screenshot, p.status, p.admin_note, p.created_at, p.verified_at,
            t.title AS tournament_title, tms.name AS team_name
     FROM payments p JOIN tournaments t ON t.id = p.tournament_id JOIN registrations r ON r.id = p.registration_id
     JOIN teams tms ON tms.id = r.team_id
     WHERE p.user_id = ? ORDER BY p.id DESC`,
    req.user.id
  );
  const refunds = all(
    `SELECT rf.id, rf.amount, rf.status, rf.refund_ref, rf.note, rf.created_at, rf.processed_at, t.title AS tournament_title
     FROM refunds rf JOIN tournaments t ON t.id = rf.tournament_id WHERE rf.user_id = ? ORDER BY rf.id DESC`,
    req.user.id
  );
  res.json({ payments: rows, refunds });
});

/* ---------------- MATCHES ---------------- */
function userTeamIds(userId) {
  return new Set(all('SELECT team_id FROM team_members WHERE user_id = ?', userId).map((r) => r.team_id));
}

function isEligibleForMatch(match, teamIds) {
  const inMatch = teamIds.has(match.team_a_id) || teamIds.has(match.team_b_id);
  if (!inMatch) return false;
  const myTeamId = teamIds.has(match.team_a_id) ? match.team_a_id : match.team_b_id;
  const reg = get('SELECT status FROM registrations WHERE tournament_id = ? AND team_id = ?', match.tournament_id, myTeamId);
  return !!reg && reg.status === 'approved';
}

function matchView(m, teamIds) {
  const t = get('SELECT title, scheduled_at, entry_fee FROM tournaments WHERE id = ?', m.tournament_id);
  const teamA = get('SELECT id, name FROM teams WHERE id = ?', m.team_a_id);
  const teamB = get('SELECT id, name FROM teams WHERE id = ?', m.team_b_id);
  const eligible = isEligibleForMatch(m, teamIds);
  const showRoom = eligible && m.room_id && ['upcoming', 'live'].includes(m.status);
  const winner = m.winner_team_id ? get('SELECT id, name FROM teams WHERE id = ?', m.winner_team_id) : null;
  const screenshots = eligible
    ? all('SELECT id, team_id, file, note, status, admin_note, created_at FROM match_screenshots WHERE match_id = ? ORDER BY id DESC', m.id)
    : [];
  return {
    id: m.id,
    match_code: m.match_code,
    tournament_id: m.tournament_id,
    tournament_title: t ? t.title : '',
    round: m.round,
    team_a: teamA,
    team_b: teamB,
    scheduled_at: m.scheduled_at,
    status: m.status,
    room_id: showRoom ? m.room_id : null,
    room_password: showRoom ? m.room_pass : null,
    room_visible: showRoom,
    my_eligible: eligible,
    winner,
    result_note: m.result_note,
    completed_at: m.completed_at,
    screenshots,
    created_at: m.created_at,
  };
}

router.get('/matches', requireUser, (req, res) => {
  const teamIds = userTeamIds(req.user.id);
  if (!teamIds.size) return res.json({ matches: [] });
  const ids = [...teamIds];
  const placeholders = ids.map(() => '?').join(',');
  const rows = all(
    `SELECT * FROM matches WHERE team_a_id IN (${placeholders}) OR team_b_id IN (${placeholders})
     ORDER BY CASE WHEN status = 'upcoming' THEN 0 WHEN status = 'live' THEN 1 ELSE 2 END, scheduled_at ASC`,
    ...ids, ...ids
  );
  res.json({ matches: rows.map((m) => matchView(m, teamIds)) });
});

router.get('/matches/history', requireUser, (req, res) => {
  const teamIds = userTeamIds(req.user.id);
  if (!teamIds.size) return res.json({ matches: [] });
  const ids = [...teamIds];
  const placeholders = ids.map(() => '?').join(',');
  const rows = all(
    `SELECT * FROM matches WHERE (team_a_id IN (${placeholders}) OR team_b_id IN (${placeholders}))
       AND status IN ('completed','cancelled') ORDER BY scheduled_at DESC LIMIT 100`,
    ...ids, ...ids
  );
  res.json({ matches: rows.map((m) => matchView(m, teamIds)) });
});

router.get('/matches/:id', requireUser, (req, res) => {
  const id = toInt(req.params.id, 'Match ID', { min: 1 });
  const m = get('SELECT * FROM matches WHERE id = ?', id);
  if (!m) throw new HttpError(404, 'Match not found');
  const teamIds = userTeamIds(req.user.id);
  if (!teamIds.has(m.team_a_id) && !teamIds.has(m.team_b_id)) throw new HttpError(403, 'This match is not part of your team schedule');
  res.json({ match: matchView(m, teamIds) });
});

router.post('/matches/:id/screenshots', requireUser, uploadSingle('screenshot'), (req, res) => {
  const id = toInt(req.params.id, 'Match ID', { min: 1 });
  const m = get('SELECT * FROM matches WHERE id = ?', id);
  if (!m) throw new HttpError(404, 'Match not found');
  const teamIds = userTeamIds(req.user.id);
  if (!teamIds.has(m.team_a_id) && !teamIds.has(m.team_b_id)) throw new HttpError(403, 'This match is not part of your team');
  const teamId = teamIds.has(m.team_a_id) ? m.team_a_id : m.team_b_id;
  if (m.status === 'cancelled') throw new HttpError(400, 'This match was cancelled');
  const reg = get('SELECT status FROM registrations WHERE tournament_id = ? AND team_id = ?', m.tournament_id, teamId);
  if (!reg || reg.status !== 'approved') throw new HttpError(403, 'Only approved teams can submit match results');
  if (!req.file) throw new HttpError(400, 'Please attach the result screenshot');
  const note = optionalString((req.body || {}).note, 'Note', { max: 300 });
  const filename = saveImageUpload(req.file, 'result');
  run(
    `INSERT INTO match_screenshots (match_id, team_id, uploaded_by, file, note, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
    id, teamId, req.user.id, filename, note, nowIso()
  );
  res.status(201).json({ ok: true, message: 'Result screenshot uploaded. Await admin verification.' });
});

/* ---------------- ANNOUNCEMENTS & WINNERS ---------------- */
router.get('/announcements', requireUser, (req, res) => {
  const rows = all(
    `SELECT a.id, a.title, a.body, a.kind, a.tournament_id, a.created_at, t.title AS tournament_title
     FROM announcements a LEFT JOIN tournaments t ON t.id = a.tournament_id
     WHERE a.published = 1 ORDER BY a.created_at DESC LIMIT 100`
  );
  res.json({ announcements: rows });
});

router.get('/winners', requireUser, (req, res) => {
  const prizeRows = all(
    `SELECT p.id, p.position, p.amount, p.status, p.note, p.created_at,
            t.id AS tournament_id, t.title AS tournament_title,
            tms.name AS team_name, u.player_name, u.user_id AS user_code
     FROM prizes p JOIN tournaments t ON t.id = p.tournament_id
     JOIN teams tms ON tms.id = p.team_id JOIN users u ON u.id = p.user_id
     WHERE p.status IN ('approved','paid') ORDER BY p.created_at DESC LIMIT 100`
  );
  const matchWinners = all(
    `SELECT m.id, m.match_code, m.round, m.completed_at, m.result_note,
            t.title AS tournament_title, tms.name AS winner_team
     FROM matches m JOIN tournaments t ON t.id = m.tournament_id JOIN teams tms ON tms.id = m.winner_team_id
     WHERE m.status = 'completed' AND m.winner_team_id IS NOT NULL ORDER BY m.completed_at DESC LIMIT 100`
  );
  res.json({ prizes: prizeRows, match_winners: matchWinners });
});

/* ---------------- NOTIFICATIONS ---------------- */
router.get('/notifications', requireUser, (req, res) => {
  const rows = all('SELECT id, title, body, kind, read, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 100', req.user.id);
  res.json({ notifications: rows.map((n) => ({ ...n, read: !!n.read })) });
});

router.post('/notifications/:id/read', requireUser, (req, res) => {
  const id = toInt(req.params.id, 'Notification ID', { min: 1 });
  run('UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?', id, req.user.id);
  res.json({ ok: true });
});

router.post('/notifications/read-all', requireUser, (req, res) => {
  run('UPDATE notifications SET read = 1 WHERE user_id = ? AND read = 0', req.user.id);
  res.json({ ok: true });
});

/* ---------------- SUPPORT ---------------- */
router.get('/support/tickets', requireUser, (req, res) => {
  const tickets = all('SELECT id, subject, category, message, status, created_at, updated_at FROM support_tickets WHERE user_id = ? ORDER BY id DESC', req.user.id);
  const out = tickets.map((t) => ({
    ...t,
    replies: all('SELECT id, sender, body, created_at FROM support_replies WHERE ticket_id = ? ORDER BY id ASC', t.id),
  }));
  res.json({ tickets: out });
});

router.post('/support/tickets', requireUser, (req, res) => {
  const body = req.body || {};
  const subject = requireString(body.subject, 'Subject', { min: 3, max: 100 });
  const category = requireString(body.category || 'general', 'Category', { min: 2, max: 30 });
  const message = requireString(body.message, 'Message', { min: 5, max: 2000 });
  const r = run(
    'INSERT INTO support_tickets (user_id, subject, category, message, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    req.user.id, subject, category, message, 'open', nowIso(), nowIso()
  );
  res.status(201).json({ ticket: get('SELECT * FROM support_tickets WHERE id = ?', r.lastId) });
});

router.post('/support/tickets/:id/messages', requireUser, (req, res) => {
  const id = toInt(req.params.id, 'Ticket ID', { min: 1 });
  const ticket = get('SELECT * FROM support_tickets WHERE id = ? AND user_id = ?', id, req.user.id);
  if (!ticket) throw new HttpError(404, 'Support ticket not found');
  if (ticket.status === 'closed') throw new HttpError(400, 'This ticket is closed. Please open a new ticket.');
  const message = requireString((req.body || {}).message, 'Message', { min: 2, max: 2000 });
  tx(() => {
    run('INSERT INTO support_replies (ticket_id, sender, body, created_at) VALUES (?, ?, ?, ?)', id, 'user', message, nowIso());
    run("UPDATE support_tickets SET status = 'open', updated_at = ? WHERE id = ?", nowIso(), id);
  });
  res.status(201).json({ ok: true });
});

/* ---------------- WITHDRAWALS ---------------- */
function prizeBalance(userId) {
  const approved = get("SELECT COALESCE(SUM(amount), 0) AS s FROM prizes WHERE user_id = ? AND status = 'approved'", userId).s;
  const committed = get(
    "SELECT COALESCE(SUM(amount), 0) AS s FROM withdrawals WHERE user_id = ? AND status IN ('pending','approved','processing','paid')",
    userId
  ).s;
  return {
    approved_total: Number(approved),
    committed_total: Number(committed),
    available: Number(approved) - Number(committed),
  };
}

router.get('/withdrawals', requireUser, (req, res) => {
  const balance = prizeBalance(req.user.id);
  const prizes = all(
    `SELECT p.id, p.tournament_id, t.title AS tournament_title, p.position, p.amount, p.status, p.payment_ref, p.created_at, p.approved_at, p.paid_at
     FROM prizes p JOIN tournaments t ON t.id = p.tournament_id WHERE p.user_id = ? ORDER BY p.id DESC`,
    req.user.id
  );
  const withdrawals = all(
    'SELECT id, amount, method, upi_id, status, note, payment_ref, created_at, reviewed_at, paid_at FROM withdrawals WHERE user_id = ? ORDER BY id DESC',
    req.user.id
  );
  res.json({
    balance,
    prizes,
    withdrawals,
    min_withdrawal: Number(getSetting('min_withdrawal', '100')) || 0,
  });
});

router.post('/withdrawals', requireUser, (req, res) => {
  const body = req.body || {};
  const amount = toInt(body.amount, 'Amount', { min: 1, max: 10000000 });
  const method = requireString(body.method || 'UPI', 'Payment method', { min: 2, max: 30 });
  const upiId = requireString(body.upi_id || req.user.upi_id, 'UPI ID / payment details', { min: 3, max: 80 });
  if (method === 'UPI' && !isUpiId(upiId)) throw new HttpError(400, 'Enter a valid UPI ID (example: yourname@bank)');
  const minWithdrawal = Number(getSetting('min_withdrawal', '100')) || 0;
  if (amount < minWithdrawal) throw new HttpError(400, `Minimum withdrawal amount is ₹${minWithdrawal}`);
  const balance = prizeBalance(req.user.id);
  if (balance.available <= 0) throw new HttpError(400, 'You have no approved prize balance available to withdraw');
  if (amount > balance.available) throw new HttpError(400, `You can withdraw up to ₹${balance.available}`);

  let withdrawalId = 0;
  tx(() => {
    const r = run(
      "INSERT INTO withdrawals (user_id, amount, method, upi_id, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
      req.user.id, amount, method, upiId, nowIso()
    );
    withdrawalId = r.lastId;
    notify(req.user.id, 'Withdrawal request submitted', `Your withdrawal request of ₹${amount} is pending admin review.`, 'withdrawal');
    return r.lastId;
  });
  res.status(201).json({ ok: true, withdrawal: get('SELECT * FROM withdrawals WHERE id = ?', withdrawalId) });
});

export default router;
