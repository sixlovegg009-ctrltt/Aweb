import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import mysql from 'mysql2/promise';

const derive = promisify(scrypt);
if (!process.env.DATABASE_URL) throw new Error('Missing DATABASE_URL');
const db = mysql.createPool(process.env.DATABASE_URL);
const page = await readFile(new URL('./index.html', import.meta.url));
const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
const limit = 4 * 1024 * 1024;
const hash = value => createHash('sha256').update(value).digest('hex');
await db.query(`CREATE TABLE IF NOT EXISTS users (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin UNIQUE NOT NULL,
  password_hash VARCHAR(161) NOT NULL,
  study JSON,
  revision INT UNSIGNED NOT NULL DEFAULT 0
)`);
await db.query(`CREATE TABLE IF NOT EXISTS sessions (
  token CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  expires TIMESTAMP NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
)`);
function reply(res, code, data) {
  res.writeHead(code, {'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(data));
}
async function body(req) {
  if (req.headers['content-type'] !== 'application/json') throw Object.assign(new Error('请求格式不正确。'),{status:415});
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('存档总量超过 4 MB。'),{status:413});
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks)); }
  catch { throw Object.assign(new Error('请求格式不正确。'),{status:400}); }
}
async function handle(req,res) {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const path = req.url.split('?')[0];
  const method = req.method;
  if (path==='/' && method==='GET') {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    return res.end(page);
  }
  if (!path.startsWith('/api/')) return reply(res,404,{error:'页面不存在。'});
  if (method!=='GET' && ['cross-site','same-site'].includes(req.headers['sec-fetch-site'])) return reply(res,403,{error:'仅允许站内操作。'});
  const raw = /(?:^|; *)aweb=([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie||'')?.[1];
  if (method==='POST' && ['/api/register','/api/login'].includes(path)) {
    const {username,password} = (await body(req)) || {};
    if (typeof username!=='string'||!/^[a-zA-Z0-9_]{3,32}$/.test(username)||typeof password!=='string'||password.length<12||password.length>128) return reply(res,400,{error:'用户名为 3–32 位字母、数字或下划线，密码为 12–128 个字符。'});
    const login = username.toLowerCase();
    const [rows] = await db.execute('SELECT id,password_hash FROM users WHERE username=?',[login]);
    let user = rows[0]?.id;
    if (path==='/api/register') {
      if (user) return reply(res,409,{error:'用户名已被使用。'});
      const salt = randomBytes(16).toString('hex');
      const key = await derive(password,salt,64);
      try {
        const [result] = await db.execute('INSERT INTO users (username,password_hash) VALUES (?,?)',[login,salt+':'+key.toString('hex')]);
        user = result.insertId;
      } catch(error) {
        if (error.code==='ER_DUP_ENTRY') return reply(res,409,{error:'用户名已被使用。'});
        throw error;
      }
    } else {
      const [salt,key] = (rows[0]?.password_hash||'').split(':');
      const actual = await derive(password,salt||'00000000000000000000000000000000',64);
      if (!key||!timingSafeEqual(actual,Buffer.from(key,'hex'))) return reply(res,401,{error:'用户名或密码错误。'});
    }
    const token = randomBytes(32).toString('hex');
    if (raw) await db.execute('DELETE FROM sessions WHERE token=?',[hash(raw)]);
    await db.execute('INSERT INTO sessions (token,user_id,expires) VALUES (?,?,NOW()+INTERVAL 7 DAY)',[hash(token),user]);
    res.setHeader('Set-Cookie','aweb='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800'+secure);
    return reply(res,200,{username:login});
  }
  const [rows] = raw ? await db.execute('SELECT u.id,u.username FROM sessions s JOIN users u ON u.id=s.user_id WHERE token=? AND expires>NOW()',[hash(raw)]) : [[]];
  const user = rows[0];
  if (!user) return reply(res,401,{error:'请先登录。'});
  if (path==='/api/logout' && method==='POST') {
    await db.execute('DELETE FROM sessions WHERE token=?',[hash(raw)]);
    res.setHeader('Set-Cookie','aweb=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'+secure);
    return reply(res,200,{});
  }
  if (path==='/api/study' && method==='GET') {
    const [[row]] = await db.execute('SELECT study,revision FROM users WHERE id=?',[user.id]);
    return reply(res,200,{username:user.username,state:row.study,revision:row.revision});
  }
  if (path==='/api/study' && method==='PUT') {
    const {state,revision} = (await body(req)) || {};
    if (!state||!Number.isSafeInteger(revision)||!Number.isSafeInteger(state.round)||!['topics','tasks','notes','history'].every(k=>Array.isArray(state[k]))) return reply(res,400,{error:'存档格式不正确。'});
    const [result] = await db.execute('UPDATE users SET study=?,revision=revision+1 WHERE id=? AND revision=?',[JSON.stringify(state),user.id,revision]);
    if (!result.affectedRows) return reply(res,409,{error:'学习记录已在其他窗口更新，请刷新后重试。'});
    return reply(res,200,{revision:revision+1});
  }
  return reply(res,404,{error:'接口不存在。'});
}
createServer((req,res)=>handle(req,res).catch(error=>{
  if (!error.status) console.error(error.code||error.name);
  if (!res.headersSent) reply(res,error.status||500,{error:error.status?error.message:'服务暂时不可用。'});
})).listen(Number(process.env.PORT||3000),process.env.HOST||'127.0.0.1');
