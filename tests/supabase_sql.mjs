// runs cloud.SQL on real Postgres with Supabase's roles and default grants, and serves it like PostgREST
import { PGlite } from '@electric-sql/pglite'; import http from 'http'; import fs from 'fs';
const db = new PGlite();
await db.exec(`create role anon nologin; create role authenticated nologin; grant usage on schema public to anon, authenticated;
 alter default privileges in schema public grant all on tables to anon, authenticated; alter default privileges in schema public grant all on functions to anon, authenticated;`);
const sql = fs.readFileSync(process.argv[2], 'utf8'); await db.exec(sql); await db.exec(sql);
console.log('sql ok twice', (await db.query('select version()')).rows[0].version.slice(0, 14));
const as = async q => { await db.exec('set role anon'); try { const r = await db.query(q); return 'ALLOWED ' + JSON.stringify(r.rows).slice(0, 80); } catch (e) { return 'refused: ' + e.message; } finally { await db.exec('reset role'); } };
const id = 'a'.repeat(64);
for (const q of ['select * from rf_items', 'select * from rf_owner', "insert into rf_items(id,data) values ('x','y')", 'delete from rf_items', "select rf_allowed('x')", `select rf_put('wrong','${id}','d')`, `select rf_delete('wrong','${id}')`, `select rf_reset('wrong','${id}')`, `select rf_get('${id}')`, "select rf_get('%')", "select rf_get(null)", "select rf_put(null,null,null)"]) console.log(q.padEnd(52), '->', await as(q));
const A = { get: ['p_id'], put: ['p_token', 'p_id', 'p_data', 'p_minutes'], delete: ['p_token', 'p_id'], reset: ['p_token', 'p_hash'] };
let chain = Promise.resolve();
http.createServer((q, r) => { const c = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'apikey, content-type' };
  if (q.method === 'OPTIONS') { r.writeHead(204, c); return r.end(); } let b = ''; q.on('data', d => b += d); q.on('end', () => { chain = chain.then(async () => {
  const m = /^\/rest\/v1\/rpc\/rf_(\w+)$/.exec(q.url); const d = JSON.parse(b || '{}'); if (!m || !A[m[1]]) { r.writeHead(404, c); return r.end('{}'); }
  const ks = A[m[1]].filter(k => d[k] !== undefined); await db.exec('set role anon');
  try { const x = await db.query(`select rf_${m[1]}(${ks.map((k, i) => `${k} => $${i + 1}`).join(',')}) as v`, ks.map(k => d[k])); const v = x.rows[0].v; if (v === '' || v === undefined) { r.writeHead(204, c); r.end(); } else { r.writeHead(200, { ...c, 'Content-Type': 'application/json' }); r.end(JSON.stringify(v)); } }
  catch (e) { r.writeHead(e.code === '42501' ? 401 : 400, c); r.end(JSON.stringify({ message: e.message })); } finally { await db.exec('reset role'); } }); }); }).listen(54321, '127.0.0.1', () => console.log('listening'));
