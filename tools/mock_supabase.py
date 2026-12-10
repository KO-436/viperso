"""Tiny stand-in for the Supabase endpoints ViperSo uses, with the same access rules as schema.sql.
In-memory only. For local testing."""
import json, uuid, secrets, re, sys
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, unquote

users = {}      # access_token -> user_id
refresh = {}    # refresh_token -> user_id
spaces = {}     # id -> dict
members = []    # dicts
items = {}      # id -> dict
LOG = []

def now():
    return datetime.now(timezone.utc).isoformat(timespec='microseconds')  # 2026-..+00:00

def reorder(v):
    # mimic jsonb: keys come back in a different order than sent
    if isinstance(v, dict):
        return {k: reorder(v[k]) for k in sorted(v, key=lambda k: (len(k), k))}
    if isinstance(v, list):
        return [reorder(x) for x in v]
    return v

def can_access(uid, sid):
    if any(m['space_id'] == sid and m['user_id'] == uid for m in members):
        return True
    sp = spaces.get(sid)
    return bool(sp and sp['parent'] and any(m['space_id'] == sp['parent'] and m['user_id'] == uid for m in members))

def new_session():
    uid = str(uuid.uuid4())
    return issue(uid)

def issue(uid):
    at, rt = 'at-' + secrets.token_hex(8), 'rt-' + secrets.token_hex(8)
    users[at] = uid; refresh[rt] = uid
    return {'access_token': at, 'refresh_token': rt, 'expires_in': 3600, 'token_type': 'bearer', 'user': {'id': uid, 'is_anonymous': True}}

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'apikey, authorization, content-type, prefer')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS')

    def reply(self, code, obj=None):
        body = b'' if obj is None else json.dumps(obj).encode()
        self.send_response(code); self.cors()
        self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(body)))
        self.end_headers(); self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204); self.cors(); self.end_headers()

    def body(self):
        n = int(self.headers.get('Content-Length') or 0)
        return json.loads(self.rfile.read(n) or b'null')

    def uid(self):
        a = self.headers.get('Authorization', '')
        return users.get(a[7:]) if a.startswith('Bearer ') else None

    def do_GET(self):
        u = urlparse(self.path); q = parse_qs(u.query)
        uid = self.uid()
        if not uid: return self.reply(401, {'message': 'JWT expired'})
        LOG.append(('GET', u.path, uid[:6]))
        if u.path == '/rest/v1/items':
            rows = [r for r in items.values() if can_access(uid, r['space_id'])]
            if 'updated_at' in q:
                since = unquote(q['updated_at'][0][3:])
                since_dt = datetime.fromisoformat(since.replace('Z', '+00:00'))
                rows = [r for r in rows if datetime.fromisoformat(r['updated_at']) > since_dt]
            rows.sort(key=lambda r: (r['updated_at'], r['id']))
            off = int(q.get('offset', ['0'])[0]); lim = int(q.get('limit', ['1000'])[0])
            return self.reply(200, rows[off:off + lim])
        if u.path == '/rest/v1/spaces':
            return self.reply(200, [s for s in spaces.values() if can_access(uid, s['id'])])
        if u.path == '/rest/v1/members':
            sid = q['space_id'][0][3:]
            return self.reply(200, [{'name': m['name']} for m in members if m['space_id'] == sid and can_access(uid, sid)])
        self.reply(404, {'message': 'not found'})

    def do_POST(self):
        u = urlparse(self.path); q = parse_qs(u.query); b = self.body()
        if u.path == '/auth/v1/signup': return self.reply(200, new_session())
        if u.path == '/auth/v1/token':
            uid = refresh.pop(b['refresh_token'], None)
            return self.reply(200, issue(uid)) if uid else self.reply(400, {'error_description': 'Invalid Refresh Token'})
        uid = self.uid()
        if not uid: return self.reply(401, {'message': 'JWT expired'})
        LOG.append(('POST', u.path, uid[:6], len(b) if isinstance(b, list) else ''))
        if u.path == '/rest/v1/items':
            out = []
            for r in b:
                old = items.get(r['id'])
                if old and not can_access(uid, old['space_id']): return self.reply(403, {'message': 'new row violates row-level security policy'})
                if not can_access(uid, r['space_id']): return self.reply(403, {'message': 'new row violates row-level security policy'})
                row = {'id': r['id'], 'space_id': r['space_id'], 'kind': r['kind'], 'data': reorder(r['data']), 'deleted': r['deleted'], 'updated_at': now(), 'updated_by': uid}
                items[r['id']] = row; out.append(row)
            return self.reply(201, out)
        m = re.match(r'/rest/v1/rpc/(\w+)', u.path)
        if m:
            fn = m.group(1)
            if fn == 'create_space':
                if b['p_parent'] and not can_access(uid, b['p_parent']): return self.reply(400, {'message': 'no access'})
                s = {'id': str(uuid.uuid4()), 'kind': b['p_kind'], 'name': b['p_name'] or '', 'parent': b['p_parent'], 'invite_code': uuid.uuid4().hex, 'created_by': uid}
                spaces[s['id']] = s; members.append({'space_id': s['id'], 'user_id': uid, 'name': b['p_member_name'] or ''})
                return self.reply(200, s)
            if fn == 'space_preview':
                return self.reply(200, [{'kind': s['kind'], 'name': s['name']} for s in spaces.values() if s['invite_code'] == b['p_code']])
            if fn == 'join_space':
                s = next((s for s in spaces.values() if s['invite_code'] == b['p_code']), None)
                if not s: return self.reply(400, {'message': 'invalid invite'})
                mm = next((x for x in members if x['space_id'] == s['id'] and x['user_id'] == uid), None)
                if mm: mm['name'] = b['p_name']
                else: members.append({'space_id': s['id'], 'user_id': uid, 'name': b['p_name']})
                return self.reply(200, s)
            if fn == 'leave_space':
                members[:] = [x for x in members if not (x['space_id'] == b['p_space'] and x['user_id'] == uid)]
                return self.reply(204)
        self.reply(404, {'message': 'not found'})

if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8643
    print('mock supabase on', port, flush=True)
    ThreadingHTTPServer(('127.0.0.1', port), H).serve_forever()
