const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Use the same isolated PostgreSQL runtime as staging-schema.verify.cjs.
const runtimePath = process.env.MESSAGING_PGLITE_PATH ||
  path.join(__dirname, '../node_modules/.cache/messaging-sql-runtime/package/dist/index.cjs');

async function main() {
  const { PGlite } = require(runtimePath);
  const { btree_gist } = require(path.join(path.dirname(runtimePath), 'contrib/btree_gist.cjs'));
  const db = new PGlite({ extensions: { btree_gist } });
  const migration = (file) => fs.readFileSync(path.join(__dirname, '../docs', file), 'utf8');
  const [client, other, admin, existing, pending, overlap, adjacent, first, second] = Array.from({ length: 9 }, (_, i) =>
    `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
  const runAs = async (user) => {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
    await db.exec('set role authenticated');
  };
  const booking = (id, owner, start, end, status) => db.query(
    `insert into public.bookings (id,client_id,booking_date,start_time,end_time,status)
     values ($1,$2,'2028-02-01',$3,$4,$5)`, [id, owner, start, end, status]);
  const options = async (id) => (await db.query('select * from public.get_booking_photographer_options($1)', [id])).rows;
  const assign = (id, photographer) => db.query('select public.assign_booking_photographer($1,$2)', [id, photographer]);
  const visible = async () => (await db.query(
    'select booking_id, photographer_name from public.booking_photographer_assignments order by booking_id')).rows;

  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      grant usage on schema public, auth to authenticated, anon;
      alter default privileges in schema public grant all on tables to authenticated, anon;
      alter default privileges in schema public grant execute on functions to authenticated, anon;
      create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
    `);
    await db.exec(migration('supabase-schema.sql'));
    for (const id of [client, other, admin]) {
      await db.query('insert into auth.users values ($1,$2,$3)', [id, `${id}@example.test`, '{}']);
    }
    await db.query("update public.profiles set role='admin' where id=$1", [admin]);
    await booking(existing, client, '09:00', '10:00', 'confirmed');
    await booking(pending, client, '12:00', '13:00', 'pending');

    await db.exec(migration('supabase-photographer-assignments.sql'));
    assert.equal((await db.query('select count(*)::int as n from public.bookings')).rows[0].n, 2);
    assert.equal((await db.query('select count(*)::int as n from public.photographers')).rows[0].n, 0);
    await db.query('insert into public.photographers (id,display_name) values ($1,$2), ($3,$4)',
      [first, 'First Photographer', second, 'Second Photographer']);

    await runAs(client);
    await assert.rejects(() => options(existing), { code: '42501' });
    await assert.rejects(() => assign(existing, first), { code: '42501' });
    await assert.rejects(() => db.query("insert into public.photographers (display_name) values ('Unauthorized')"), { code: '42501' });
    await assert.rejects(() => db.query('update public.booking_photographer_assignments set photographer_name = $1', ['Unauthorized']), { code: '42501' });
    assert.deepEqual(await visible(), []);

    await runAs(admin);
    assert.equal((await options(existing)).filter((p) => p.available).length, 2);
    await assert.rejects(() => assign(pending, first), { code: '22023' });
    await assign(existing, first);
    assert.equal((await options(existing)).find((p) => p.assigned).id, first);
    await assign(existing, second);
    assert.equal((await db.query('select status from public.bookings where id=$1', [existing])).rows[0].status, 'confirmed');
    await runAs(client);
    assert.deepEqual(await visible(), [{ booking_id: existing, photographer_name: 'Second Photographer' }]);
    await runAs(other);
    assert.deepEqual(await visible(), []);

    await db.exec('reset role');
    await assert.rejects(() => booking(overlap, other, '09:30', '10:30', 'confirmed'), { code: '23P01' });
    await booking(adjacent, other, '10:00', '11:00', 'confirmed');
    await runAs(admin);
    await assign(adjacent, second);

    // Isolate the new staff exclusion from the existing studio-wide guard.
    // Only this in-memory fixture accepts overlapping confirmed bookings.
    await db.exec('reset role; alter table public.bookings drop constraint no_overlapping_confirmed_bookings');
    await booking(overlap, other, '09:30', '10:30', 'confirmed');
    await runAs(admin);
    assert.equal((await options(overlap)).find((p) => p.id === second).available, false);
    await assign(overlap, first);
    await assert.rejects(() => assign(overlap, second), { code: '23P01', constraint: 'photographer_assignment_no_overlap' });
    assert.equal((await options(overlap)).find((p) => p.assigned).id, first);

    await db.exec('reset role');
    await db.query("update public.bookings set status='pending' where id=$1", [existing]);
    await db.query("update public.bookings set status='completed' where id=$1", [adjacent]);
    await runAs(admin);
    assert.equal((await options(overlap)).find((p) => p.id === second).available, true);
    await assign(overlap, second);
    await runAs(client);
    assert.deepEqual(await visible(), []);
    await runAs(other);
    assert.deepEqual(await visible(), [adjacent, overlap].sort().map((id) => ({
      booking_id: id, photographer_name: 'Second Photographer',
    })));
    await db.exec('reset role');
    await db.query("update public.bookings set status='cancelled' where id=$1", [overlap]);
    await runAs(other);
    assert.deepEqual(await visible(), [{ booking_id: adjacent, photographer_name: 'Second Photographer' }]);

    await db.exec('reset role');
    const [older, newer, liveFirst, liveSecond, unavailable, future] = Array.from({ length: 6 }, (_, i) =>
      `00000000-0000-4000-8001-${String(i + 1).padStart(12, '0')}`);
    await booking(older, client, '13:00', '14:00', 'confirmed');
    await booking(newer, other, '14:00', '15:00', 'confirmed');
    await db.query(`insert into public.booking_status_history (booking_id, status, changed_by, created_at)
      values ($1, 'confirmed', $3, '2027-01-02'), ($2, 'confirmed', $3, '2027-01-01')`, [older, newer, admin]);
    await booking(liveFirst, client, '13:30', '14:30', 'pending');
    await booking(liveSecond, other, '14:45', '15:30', 'pending');
    await booking(unavailable, client, '13:45', '14:15', 'pending');
    await booking(future, client, '15:45', '16:15', 'pending');
    await db.exec(migration('supabase-photographer-round-robin.sql'));

    const assignment = async (id) => (await db.query(`select photographer_id, assignment_type
      from public.booking_photographer_assignments where booking_id = $1`, [id])).rows[0];
    const backfill = async () => (await db.query('select * from photographer_assignment_internal.backfill_confirmed()')).rows[0];
    const confirm = (id) => db.query("update public.bookings set status = 'confirmed' where id = $1", [id]);
    const notices = async (id) => (await db.query('select user_id, title from public.notifications where booking_id = $1 order by user_id, title', [id])).rows;
    assert.deepEqual(await backfill(), { processed: 2, assigned: 2 });
    assert.deepEqual(await backfill(), { processed: 0, assigned: 0 });
    assert.deepEqual(await assignment(newer), { photographer_id: first, assignment_type: 'automatic' });
    assert.deepEqual(await assignment(older), { photographer_id: second, assignment_type: 'automatic' });
    assert.deepEqual(await assignment(adjacent), { photographer_id: second, assignment_type: 'manual' });
    assert.deepEqual(await notices(older), [
      { user_id: client, title: 'Photographer assigned' },
      { user_id: admin, title: 'New booking assignment recorded' },
    ]);

    await runAs(admin);
    await assert.rejects(() => backfill(), { code: '42501' });
    await assert.rejects(() => options(liveFirst), { code: '22023' });
    // Both photographers have a reservation somewhere inside this window.
    await confirm(liveFirst);
    // The next turn is the first photographer, who is busy during this window.
    await confirm(liveSecond);
    // The older reservation ends before the end of this booking. A partial conflict still blocks it.
    await confirm(unavailable);
    await confirm(future);
    await assign(future, second);
    await assign(future, second);
    await assert.rejects(() => assign(liveSecond, first), { code: '23P01', constraint: 'photographer_assignment_no_overlap' });

    await db.exec('reset role');
    assert.equal(await assignment(liveFirst), undefined);
    assert.deepEqual(await assignment(liveSecond), { photographer_id: second, assignment_type: 'automatic' });
    assert.equal(await assignment(unavailable), undefined);
    assert.equal((await db.query('select status from public.bookings where id=$1', [unavailable])).rows[0].status, 'confirmed');
    assert.deepEqual(await assignment(future), { photographer_id: second, assignment_type: 'manual' });
    assert.deepEqual(await notices(liveFirst), [{ user_id: admin, title: 'New booking needs a photographer' }]);
    assert.deepEqual(await notices(future), [
      { user_id: client, title: 'Photographer assigned' },
      { user_id: client, title: 'Photographer changed' },
    ]);
    console.log('PASS: round-robin continuity, chronological backfill, manual replacement, conflict checks, permissions, and notification retries.');

    const [legacyService, regularService, eventService, firstEvent, blockedEvent, regularBooking, incompleteEvent,
      inactiveEvent] = Array.from({ length: 8 }, (_, i) =>
      `00000000-0000-4000-8002-${String(i + 1).padStart(12, '0')}`);
    await db.query("insert into public.services(id, name, duration_minutes) values ($1, 'Legacy', 180)", [legacyService]);
    // Booking paging also reads the package image column from the storage migration.
    await db.exec('alter table public.packages add column image_url text');
    await db.exec(migration('supabase-booking-pagination.sql'));
    await db.exec(migration('supabase-service-categories.sql'));
    await db.exec(migration('supabase-booking-page-service-category.sql'));
    await db.exec(migration('supabase-single-event-team.sql'));
    await assert.rejects(() => db.query("insert into public.services(name, duration_minutes) values ('Missing category', 60)"),
      { code: '23514' });
    await assert.rejects(() => db.query("insert into public.services(name, duration_minutes, service_category) values ('Too long', 121, 'regular')"),
      { code: '23514' });
    assert.deepEqual((await db.query('select service_category, duration_minutes from public.services where id=$1', [legacyService])).rows,
      [{ service_category: null, duration_minutes: 180 }]);
    await db.query(`insert into public.services(id, name, duration_minutes, service_category, required_event_roles)
      values ($1, 'First service', 60, 'regular', '{}'), ($2, 'Second service', 480, 'large_event', '{photographer,videographer}')`,
      [regularService, eventService]);
    const roles = ['assistant_photographer', 'photographer', 'same_day_editor', 'video_assistant', 'videographer'];
    const teams = (await db.query('select id, name, is_active from public.event_teams')).rows;
    assert.equal(teams.length, 1);
    assert.equal(teams[0].name, 'Event Team 1');
    assert.equal(teams[0].is_active, true);
    const team = teams[0].id;
    const roster = (await db.query(`select p.id, p.display_name, m.role
      from public.event_team_members m join public.event_personnel p on p.id=m.person_id order by m.role`)).rows;
    assert.deepEqual(roster.map((person) => person.role), roles);
    assert.ok(roster.every((person) => person.display_name === null));
    assert.deepEqual((await db.query('select required_event_roles from public.services where id=$1', [eventService]))
      .rows[0].required_event_roles.sort(), roles);
    const categorizedBooking = (id, service, date, start, end) => db.query(
      `insert into public.bookings (id,client_id,service_id,booking_date,start_time,end_time) values ($1,$2,$3,$4,$5,$6)`,
      [id, client, service, date, start, end]);
    await assert.rejects(() => categorizedBooking(regularBooking, regularService, '2028-02-02', '08:00', '10:01'), { code: '23514' });
    await categorizedBooking(regularBooking, regularService, '2028-02-02', '08:00', '10:00');
    await categorizedBooking(firstEvent, eventService, '2028-02-03', '08:00', '16:00');
    await categorizedBooking(blockedEvent, eventService, '2028-02-03', '09:00', '17:00');
    await categorizedBooking(incompleteEvent, eventService, '2028-02-04', '08:00', '16:00');
    await categorizedBooking(inactiveEvent, eventService, '2028-02-05', '08:00', '16:00');
    await db.query("update public.services set service_category='regular', duration_minutes=60, required_event_roles='{}' where id=$1", [eventService]);
    await runAs(admin);
    await confirm(regularBooking);
    await confirm(firstEvent);
    await confirm(blockedEvent);
    await assert.rejects(() => assign(firstEvent, first), { code: '22023' });
    const assignTeam = (id) => db.query('select public.assign_booking_event_team($1,$2)', [id, team]);
    await assert.rejects(() => assignTeam(blockedEvent), { code: '22023' });
    await assert.rejects(() => db.query("insert into public.event_teams(name) values ('Extra team')"), { code: '42501' });
    await db.query('update public.event_personnel set display_name=$1, is_active=false where id=$2', ['Test Member', roster[0].id]);
    await confirm(incompleteEvent);
    await assert.rejects(() => assignTeam(incompleteEvent), { code: '22023' });
    await db.query('update public.event_personnel set is_active=true where id=$1', [roster[0].id]);
    await db.query('update public.event_teams set is_active=false where id=$1', [team]);
    await confirm(inactiveEvent);
    await assert.rejects(() => assignTeam(inactiveEvent), { code: '22023' });
    await assignTeam(firstEvent);
    await db.exec('reset role');
    assert.equal((await assignment(regularBooking)).assignment_type, 'automatic');
    assert.equal(await assignment(firstEvent), undefined);
    assert.equal(await assignment(blockedEvent), undefined);
    await assert.rejects(() => db.query(`insert into public.booking_event_assignments
      (booking_id, team_id, team_name, reserved_during)
      values ($1, $2, 'Event Team 1', '[2028-02-03 15:59,2028-02-03 16:01)')`, [blockedEvent, team]),
    { code: '23P01', constraint: 'event_team_no_overlap' });
    await runAs(client);
    assert.equal((await db.query('select public.get_booking_page(p_booking_id => $1) as page', [firstEvent]))
      .rows[0].page.items[0].service_category, 'large_event');
    assert.deepEqual((await db.query('select booking_id, team_name from public.booking_event_assignments')).rows,
      [{ booking_id: firstEvent, team_name: 'Event Team 1' }]);
    assert.deepEqual((await db.query('select display_name, role from public.booking_event_member_reservations order by role')).rows,
      roles.map((role) => ({ display_name: null, role })));
    await assert.rejects(() => assignTeam(firstEvent), { code: '42501' });
    await runAs(other);
    assert.deepEqual((await db.query('select booking_id, team_name from public.booking_event_assignments')).rows, []);
    assert.deepEqual((await db.query('select booking_id, role from public.booking_event_member_reservations')).rows, []);
    await db.exec('reset role');
    for (const id of [blockedEvent, incompleteEvent, inactiveEvent]) {
      assert.deepEqual(await notices(id), [{ user_id: admin, title: 'New booking needs an event team' }]);
      assert.equal((await db.query('select status from public.bookings where id=$1', [id])).rows[0].status, 'confirmed');
      assert.equal((await db.query('select count(*)::int as n from public.booking_event_member_reservations where booking_id=$1', [id])).rows[0].n, 0);
    }
    assert.deepEqual(await notices(firstEvent), [{ user_id: client, title: 'Event team updated' }]);
    await db.query("update public.bookings set status='completed' where id=$1", [firstEvent]);
    assert.deepEqual((await db.query('select released_at, reserved_during from public.booking_event_assignments where booking_id=$1', [firstEvent])).rows,
      [{ released_at: null, reserved_during: null }]);
    await runAs(admin);
    await db.query('update public.event_teams set is_active=true where id=$1', [team]);
    await assignTeam(blockedEvent);
    await db.exec('reset role');
    assert.equal((await db.query('select count(*)::int as n from public.booking_event_member_reservations where booking_id=$1 and reserved_during is not null', [blockedEvent])).rows[0].n, 5);
    assert.equal((await db.query('select display_name from public.booking_event_member_reservations where booking_id=$1 and role=$2', [blockedEvent, roles[0]])).rows[0].display_name, 'Test Member');
    const secretary = (await db.query("insert into public.photographers(display_name) values ('Studio Secretary') returning id")).rows[0].id;
    await db.exec(migration('supabase-roster-management.sql'));
    assert.equal((await db.query('select is_active from public.photographers where id=$1',[secretary])).rows[0].is_active,false);
    const swap = (person, target) => db.query('select public.swap_event_team_roles($1,$2,$3)', [team,person,target]);
    await runAs(client);
    await assert.rejects(() => swap(roster[0].id, roles[1]), { code: '42501' });
    assert.equal((await db.query("update public.photographers set is_active=false where id=$1 returning id",[first])).rows.length,0);
    await runAs(admin);
    await assert.rejects(() => db.query('update public.photographers set is_active=true where id=$1',[secretary]), { code: '23514' });
    await assert.rejects(() => db.query("insert into public.photographers(display_name) values ('Studio Secretary')"), { code: '23514' });
    await assert.rejects(() => db.query("update public.event_personnel set display_name='Secretary' where id=$1", [roster[0].id]), { code: '23514' });
    await assert.rejects(() => swap(roster[0].id,'secretary'), { code:'22023' });
    const backup = (await db.query("insert into public.photographers (display_name) values('Backup Photographer') returning id")).rows[0].id;
    await db.query("update public.photographers set display_name='Edited Photographer',is_active=false where id=$1",[backup]);
    assert.equal((await options(regularBooking)).some((x) => x.id === backup),false);
    await db.query('update public.photographers set is_active=true where id=$1',[backup]);
    assert.equal((await options(regularBooking)).find((x) => x.id === backup).display_name,'Edited Photographer');
    await swap(roster[0].id,roles[1]);
    const nextEvent = '00000000-0000-4000-8002-000000001002';
    await db.exec('reset role');
    await db.query("update public.services set service_category='large_event', duration_minutes=480 where id=$1",[eventService]);
    await categorizedBooking(nextEvent,eventService,'2028-02-06','08:00','16:00');
    await runAs(admin);
    await confirm(nextEvent);
    await db.exec('reset role');
    const currentMembers = (await db.query('select person_id,role from public.event_team_members where team_id=$1',[team])).rows;
    assert.equal(currentMembers.length,5);
    assert.equal(currentMembers.find((x) => x.person_id === roster[0].id).role,roles[1]);
    assert.equal(currentMembers.find((x) => x.person_id === roster[1].id).role,roles[0]);
    assert.deepEqual((await db.query('select booking_id,role from public.booking_event_member_reservations where person_id=$1 and booking_id=any($2::uuid[]) order by booking_id',
      [roster[0].id,[blockedEvent,nextEvent]])).rows,[{booking_id:blockedEvent,role:roles[0]},{booking_id:nextEvent,role:roles[1]}]);
    await db.exec(migration('supabase-event-team-additional-members.sql'));
    assert.deepEqual((await db.query('select id,name from public.event_teams')).rows, [{ id: team, name: 'Event Team' }]);
    const saveExtra = (personId, name, role) => db.query(
      'select public.save_additional_event_team_member($1,$2,$3,$4)', [team,personId,name,role]);
    await runAs(client);
    await assert.rejects(() => saveExtra(null, 'Additional Member', roles[0]), { code: '42501' });
    await runAs(admin);
    await saveExtra(null, 'Additional Member', roles[0]);
    await assert.rejects(() => saveExtra(null, 'additional member', roles[0]), { code: '23505' });
    await assert.rejects(() => saveExtra(null, 'New Secretary', roles[0]), { code: '22023' });
    const extra = (await db.query(`select p.id from public.event_personnel p join public.event_team_members m
      on m.person_id=p.id where m.team_id=$1 and not m.is_required_position`,[team])).rows[0].id;
    await saveExtra(extra, null, roles[1]);
    await assert.rejects(() => saveExtra(roster[0].id, null, roles[1]), { code: '22023' });
    await swap(roster[0].id,roles[0]);
    await db.exec('reset role');
    const extraEvent = '00000000-0000-4000-8002-000000001003';
    const coreEvent = '00000000-0000-4000-8002-000000001004';
    await categorizedBooking(extraEvent,eventService,'2028-02-07','08:00','16:00');
    await categorizedBooking(coreEvent,eventService,'2028-02-08','08:00','16:00');
    await runAs(admin);
    await confirm(extraEvent);
    await db.query('update public.event_personnel set is_active=false where id=$1', [extra]);
    await confirm(coreEvent);
    await db.exec('reset role');
    const savedRosterCount = async (id) => (await db.query(
      'select count(*)::int as n from public.booking_event_member_reservations where booking_id=$1', [id])).rows[0].n;
    assert.equal(await savedRosterCount(nextEvent), 5);
    assert.equal(await savedRosterCount(extraEvent), 6);
    assert.equal(await savedRosterCount(coreEvent), 5);
    assert.deepEqual((await db.query('select display_name,role from public.booking_event_member_reservations where booking_id=$1 and person_id=$2',
      [extraEvent,extra])).rows, [{ display_name: 'Additional Member', role: roles[1] }]);
    assert.equal((await db.query('select team_name from public.booking_event_assignments where booking_id=$1', [nextEvent])).rows[0].team_name, 'Event Team 1');
    assert.equal((await db.query('select team_name from public.booking_event_assignments where booking_id=$1', [extraEvent])).rows[0].team_name, 'Event Team');
    console.log('PASS: administrators can add extra event members, with preserved snapshots and active-member reservations.');
    console.log('PASS: roster permissions, qualification, activation, role swaps, and preserved booking snapshots.');
    console.log('PASS: single unnamed five-position team, separate regular assignment, complete immutable snapshots, team conflicts, inactive and incomplete fallback, release, and notifications.');
  } finally {
    await db.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
