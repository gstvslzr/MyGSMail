#!/usr/bin/env python3
# SPDX-License-Identifier: LicenseRef-Proprietary
# MyGSMail v26.01.08 — local-first mail, calendar, tasks, contacts and notes.
# © 2026 Gustavo Salazar. All rights reserved.
#
# Backend: Python 3.10+ standard library only (imaplib, smtplib, sqlite3, http.server).
# Listens on 127.0.0.1 only. Every /api call needs the per-launch session token.
# Network traffic leaves this machine ONLY to the mail/CalDAV servers you configure.
"""MyGSMail server."""
import argparse, base64, concurrent.futures, configparser, contextlib, datetime as dt, email, email.parser, email.policy, email.utils, glob, html, imaplib
import json, mailbox, mimetypes, os, re, secrets, shutil, smtplib, sqlite3, ssl, subprocess, sys, threading
import signal, time, traceback, urllib.parse, urllib.request, uuid
from email.message import EmailMessage
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from zoneinfo import ZoneInfo

APP_NAME, APP_SLUG, VERSION, RELEASED = "MyGSMail", "mygsmail", "26.01.08", "2026-12-05"
HERE = os.path.dirname(os.path.abspath(__file__))
HOME = os.environ.get("MYGSMAIL_HOME") or os.path.join(os.path.expanduser("~"), ".config", "MyGSMail")
DB_PATH = os.path.join(HOME, "mygsmail.db")
TOKEN = ""
POLICY = email.policy.default
LOG_LOCK = threading.Lock()


LOOPBACK = ("127.0.0.1", "localhost", "::1")


def tls_context(host):
    """Verified TLS for remote servers. Loopback servers (e.g. Proton Mail Bridge) may use self-signed certs:
    traffic to them never leaves this computer, so certificate checks are relaxed for those hosts only."""
    ctx = ssl.create_default_context()
    if os.environ.get("MYGSMAIL_INSECURE_TLS") == "1" or (host or "").strip("[]").lower() in LOOPBACK:
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
    return ctx


def log(*a):
    with LOG_LOCK:
        print("[MyGSMail]", time.strftime("%H:%M:%S"), *a, file=sys.stderr, flush=True)


def now():
    return int(time.time())


# ============================================================ database
SCHEMA = """
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY, kind TEXT DEFAULT 'imap', name TEXT, email TEXT, display_name TEXT,
  imap_host TEXT, imap_port INTEGER DEFAULT 993, imap_security TEXT DEFAULT 'ssl', imap_user TEXT,
  smtp_host TEXT, smtp_port INTEGER DEFAULT 465, smtp_security TEXT DEFAULT 'ssl', smtp_user TEXT,
  signature TEXT DEFAULT '', color TEXT DEFAULT '#2d58cc', enabled INTEGER DEFAULT 1, sync_limit INTEGER DEFAULT 500,
  save_sent INTEGER DEFAULT 1, last_sync INTEGER, last_error TEXT, ord INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS folders(id INTEGER PRIMARY KEY, account_id INTEGER, path TEXT, name TEXT, role TEXT DEFAULT 'other',
  delim TEXT DEFAULT '/', uidvalidity INTEGER, noselect INTEGER DEFAULT 0, UNIQUE(account_id, path));
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, account_id INTEGER, folder_id INTEGER, uid INTEGER,
  msgid TEXT, in_reply_to TEXT, refs TEXT, thread TEXT, subject TEXT, from_name TEXT, from_addr TEXT, to_addrs TEXT, cc_addrs TEXT,
  date INTEGER, size INTEGER, seen INTEGER DEFAULT 0, flagged INTEGER DEFAULT 0, answered INTEGER DEFAULT 0, junk INTEGER DEFAULT 0,
  has_att INTEGER DEFAULT 0, tags TEXT DEFAULT '[]', snippet TEXT, have_body INTEGER DEFAULT 0, added INTEGER);
CREATE INDEX IF NOT EXISTS ix_msg_folder ON messages(folder_id, date DESC);
CREATE INDEX IF NOT EXISTS ix_msg_uid ON messages(folder_id, uid);
CREATE INDEX IF NOT EXISTS ix_msg_thread ON messages(thread);
CREATE TABLE IF NOT EXISTS raw(message_id INTEGER PRIMARY KEY, data BLOB);
CREATE VIRTUAL TABLE IF NOT EXISTS msg_fts USING fts5(subject, people, body, tokenize='unicode61 remove_diacritics 2');
CREATE TABLE IF NOT EXISTS drafts(id INTEGER PRIMARY KEY, data TEXT, updated INTEGER);
CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY, account_id INTEGER, data TEXT, error TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS books(id INTEGER PRIMARY KEY, name TEXT, kind TEXT DEFAULT 'local');
CREATE TABLE IF NOT EXISTS contacts(id INTEGER PRIMARY KEY, book_id INTEGER, uid TEXT, name TEXT, first TEXT, last TEXT, email TEXT,
  emails TEXT DEFAULT '', phone TEXT DEFAULT '', org TEXT DEFAULT '', title TEXT DEFAULT '', address TEXT DEFAULT '',
  birthday TEXT DEFAULT '', notes TEXT DEFAULT '', favorite INTEGER DEFAULT 0, updated INTEGER);
CREATE INDEX IF NOT EXISTS ix_contact_email ON contacts(email);
CREATE TABLE IF NOT EXISTS calendars(id INTEGER PRIMARY KEY, name TEXT, color TEXT DEFAULT '#2d58cc', kind TEXT DEFAULT 'local',
  url TEXT, user TEXT, enabled INTEGER DEFAULT 1, last_sync INTEGER, last_error TEXT);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, calendar_id INTEGER, uid TEXT, title TEXT, location TEXT DEFAULT '',
  description TEXT DEFAULT '', start TEXT, end TEXT, allday INTEGER DEFAULT 0, rrule TEXT DEFAULT '', reminder INTEGER DEFAULT -1,
  status TEXT DEFAULT '', href TEXT, etag TEXT, updated INTEGER);
CREATE INDEX IF NOT EXISTS ix_ev_cal ON events(calendar_id, start);
CREATE TABLE IF NOT EXISTS tasklists(id INTEGER PRIMARY KEY, name TEXT, color TEXT DEFAULT '#0c8566');
CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, list_id INTEGER, uid TEXT, title TEXT, notes TEXT DEFAULT '', due TEXT DEFAULT '',
  start TEXT DEFAULT '', priority INTEGER DEFAULT 0, status TEXT DEFAULT 'needs-action', percent INTEGER DEFAULT 0,
  category TEXT DEFAULT '', reminder TEXT DEFAULT '', message_id INTEGER, completed INTEGER, created INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, uid TEXT, title TEXT, body TEXT DEFAULT '', tags TEXT DEFAULT '',
  color TEXT DEFAULT '', pinned INTEGER DEFAULT 0, created INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS filters(id INTEGER PRIMARY KEY, name TEXT, enabled INTEGER DEFAULT 1, match TEXT DEFAULT 'all',
  account_id INTEGER DEFAULT 0, conditions TEXT DEFAULT '[]', actions TEXT DEFAULT '[]', stop INTEGER DEFAULT 0, ord INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS tags(key TEXT PRIMARY KEY, label TEXT, color TEXT, ord INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sender_trust(addr TEXT PRIMARY KEY, remote INTEGER DEFAULT 0);
"""

# Thunderbird's default tag keywords, so both apps show the same tags on the same IMAP account.
DEFAULT_TAGS = [("$label1", "Important", "#d93025", 1), ("$label2", "Work", "#e8710a", 2), ("$label3", "Personal", "#188038", 3),
                ("$label4", "To Do", "#1a73e8", 4), ("$label5", "Later", "#9334e6", 5)]
SYSTEM_KW = {"$junk", "junk", "$notjunk", "notjunk", "nonjunk", "$forwarded", "$mdnsent", "$submitpending", "$submitted", "$phishing", "$important"}
LOCAL_FOLDERS = [("Inbox", "inbox"), ("Drafts", "drafts"), ("Sent", "sent"), ("Archive", "archive"), ("Junk", "junk"),
                 ("Trash", "trash"), ("Outbox", "outbox")]
DEFAULT_SETTINGS = {"sync_minutes": 5, "mark_read_delay": 2, "remote_content": "ask", "body_max_kb": 2048, "threads": 0,
                    "notify": 1, "confirm_delete": 1, "page_size": 100, "week_start": 0, "time24": 0, "compose_html": 1,
                    "reply_quote": 1, "empty_trash_on_exit": 0, "junk_auto": 1,
                    "auto_unsub": "off", "spam_threshold": 5, "unsub_purge": 1}


def db():
    c = sqlite3.connect(DB_PATH, timeout=30, check_same_thread=False)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA busy_timeout=30000")
    c.execute("PRAGMA foreign_keys=OFF")
    return c


def rows(cur):
    return [dict(r) for r in cur.fetchall()]


def migrate(c):
    """Additive schema changes (safe to run on every start)."""
    def cols(t):
        return {r[1] for r in c.execute(f"PRAGMA table_info({t})")}
    mc = cols("messages")
    for col, ty in (("list_id", "TEXT"), ("list_unsub", "TEXT"), ("list_post", "INTEGER DEFAULT 0"), ("spam_hdr", "TEXT")):
        if col not in mc:
            c.execute(f"ALTER TABLE messages ADD COLUMN {col} {ty}")  # NULL = not analysed yet (pre-26.01.07-b rows)
    fc = cols("folders")
    if "ord" not in fc:
        c.execute("ALTER TABLE folders ADD COLUMN ord INTEGER DEFAULT 0")
    for col in ("st_messages", "st_uidnext", "st_unseen", "last_full"):  # last server STATUS seen, to skip unchanged folders
        if col not in fc:
            c.execute(f"ALTER TABLE folders ADD COLUMN {col} INTEGER")
    c.execute("""CREATE TABLE IF NOT EXISTS subscriptions(key TEXT PRIMARY KEY, name TEXT, from_addr TEXT, list_id TEXT, account_id INTEGER,
        unsub TEXT, post INTEGER DEFAULT 0, count INTEGER DEFAULT 0, first_seen INTEGER, last_seen INTEGER,
        status TEXT DEFAULT '', method TEXT DEFAULT '', detail TEXT DEFAULT '', updated INTEGER)""")
    c.execute("""CREATE TABLE IF NOT EXISTS cgroups(id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '',
        color TEXT DEFAULT '#2d58cc', created INTEGER, updated INTEGER)""")
    c.execute("CREATE TABLE IF NOT EXISTS cgroup_members(group_id INTEGER, contact_id INTEGER, PRIMARY KEY(group_id, contact_id))")
    c.execute("CREATE INDEX IF NOT EXISTS ix_cgm_contact ON cgroup_members(contact_id)")
    c.execute("CREATE INDEX IF NOT EXISTS ix_msg_list ON messages(list_id)")
    c.execute("CREATE INDEX IF NOT EXISTS ix_msg_from ON messages(from_addr)")


def init_db():
    os.makedirs(HOME, exist_ok=True)
    os.chmod(HOME, 0o700)
    c = db()
    c.executescript(SCHEMA)
    migrate(c)
    if not c.execute("SELECT 1 FROM accounts WHERE kind='local'").fetchone():
        cur = c.execute("INSERT INTO accounts(kind,name,email,color,ord) VALUES('local','Local Folders','', '#5a6778', 999)")
        aid = cur.lastrowid
        for name, role in LOCAL_FOLDERS:
            c.execute("INSERT INTO folders(account_id,path,name,role) VALUES(?,?,?,?)", (aid, name, name, role))
    if not c.execute("SELECT 1 FROM tags").fetchone():
        c.executemany("INSERT INTO tags VALUES(?,?,?,?)", DEFAULT_TAGS)
    if not c.execute("SELECT 1 FROM books").fetchone():
        c.execute("INSERT INTO books(name,kind) VALUES('Personal Address Book','local')")
        c.execute("INSERT INTO books(name,kind) VALUES('Collected Addresses','collected')")
    if not c.execute("SELECT 1 FROM calendars").fetchone():
        c.execute("INSERT INTO calendars(name,color,kind) VALUES('Personal','#2d58cc','local')")
    if not c.execute("SELECT 1 FROM tasklists").fetchone():
        c.execute("INSERT INTO tasklists(name,color) VALUES('Tasks','#0c8566')")
    for k, v in DEFAULT_SETTINGS.items():
        c.execute("INSERT OR IGNORE INTO settings VALUES(?,?)", (k, json.dumps(v)))
    c.commit()
    c.close()
    try:
        os.chmod(DB_PATH, 0o600)
    except OSError:
        pass


def get_settings(c):
    s = dict(DEFAULT_SETTINGS)
    for r in c.execute("SELECT key,value FROM settings"):
        try:
            s[r["key"]] = json.loads(r["value"])
        except ValueError:
            pass
    return s


def local_account(c):
    return c.execute("SELECT * FROM accounts WHERE kind='local'").fetchone()


def local_folder(c, role):
    la = local_account(c)
    return c.execute("SELECT * FROM folders WHERE account_id=? AND role=?", (la["id"], role)).fetchone()


# ============================================================ secrets (GNOME keyring via secret-tool, else 0600 file)
class Secrets:
    """Stores account passwords. Prefers the desktop keyring (libsecret `secret-tool`, the same store Evolution uses)."""
    FILE = property(lambda self: os.path.join(HOME, "secrets.json"))

    @staticmethod
    def backend():
        if os.environ.get("MYGSMAIL_SECRETS") == "file":
            return "file"
        return "keyring" if shutil.which("secret-tool") else "file"

    def _read_file(self):
        try:
            with open(self.FILE) as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    def _write_file(self, d):
        fd = os.open(self.FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(d, f)

    def set(self, key, value):
        if value is None:
            return
        Secrets._cache.pop(key, None)
        if self.backend() == "keyring":
            try:
                p = subprocess.run(["secret-tool", "store", "--label", f"MyGSMail {key}", "application", APP_SLUG, "key", key],
                                   input=value.encode(), capture_output=True, timeout=20)
                if p.returncode == 0:
                    return
                log("secret-tool store failed, using file:", p.stderr.decode()[:200])
            except Exception as e:  # noqa: BLE001
                log("secret-tool error, using file:", e)
        d = self._read_file(); d[key] = value; self._write_file(d)

    _cache = {}

    def get(self, key):
        if key in Secrets._cache:
            return Secrets._cache[key]
        v = self._get(key)
        if v:
            Secrets._cache[key] = v
        return v

    def _get(self, key):
        if self.backend() == "keyring":
            try:
                p = subprocess.run(["secret-tool", "lookup", "application", APP_SLUG, "key", key], capture_output=True, timeout=20)
                if p.returncode == 0 and p.stdout:
                    return p.stdout.decode()
            except Exception:  # noqa: BLE001
                pass
        return self._read_file().get(key)

    def delete(self, key):
        Secrets._cache.pop(key, None)
        if shutil.which("secret-tool"):
            subprocess.run(["secret-tool", "clear", "application", APP_SLUG, "key", key], capture_output=True, timeout=20)
        d = self._read_file()
        if key in d:
            del d[key]; self._write_file(d)


SECRETS = Secrets()


# ============================================================ helpers: mail parsing
def decode_mutf7(s):
    """IMAP modified UTF-7 (RFC 3501 5.1.3) -> str."""
    out, i = [], 0
    while i < len(s):
        if s[i] == "&":
            j = s.find("-", i)
            if j == i + 1:
                out.append("&")
            else:
                b64 = s[i + 1:j].replace(",", "/")
                b64 += "=" * (-len(b64) % 4)
                out.append(base64.b64decode(b64).decode("utf-16-be", "replace"))
            i = j + 1
        else:
            out.append(s[i]); i += 1
    return "".join(out)


def encode_mutf7(s):
    out, buf = [], []

    def flush():
        if buf:
            b = base64.b64encode("".join(buf).encode("utf-16-be")).decode().rstrip("=").replace("/", ",")
            out.append("&" + b + "-"); buf.clear()
    for ch in s:
        if 0x20 <= ord(ch) <= 0x7e:
            flush(); out.append("&-" if ch == "&" else ch)
        else:
            buf.append(ch)
    flush()
    return "".join(out)


def get_addrs(*fields):
    """getaddresses() over non-empty fields (Python 3.13 strict mode rejects empty pieces)."""
    out = []
    for f in fields:
        if not f or not str(f).strip():
            continue
        parts, buf, q, ang = [], "", False, 0
        for ch in str(f):  # split on , or ; outside quotes and <...>
            if ch == '"':
                q = not q
            elif ch == "<" and not q:
                ang += 1
            elif ch == ">" and not q and ang:
                ang -= 1
            if ch in ",;" and not q and not ang:
                parts.append(buf); buf = ""
            else:
                buf += ch
        parts.append(buf)
        for piece in parts:
            if piece.strip():
                n, a = email.utils.parseaddr(piece.strip())
                if a and "@" in a:
                    out.append((n, a))
    return out


def addr_list(v):
    if not v:
        return []
    try:
        return [{"name": n, "email": a} for n, a in get_addrs(v)]
    except Exception:  # noqa: BLE001
        return []


def safe_hdr(msg, name):
    try:
        v = msg.get(name)
        return str(v) if v is not None else ""
    except Exception:  # noqa: BLE001
        raw = msg.get_all(name, failobj=[]) if hasattr(msg, "get_all") else []
        return str(raw[0]) if raw else ""


def parse_date(v):
    if not v:
        return 0
    try:
        d = email.utils.parsedate_to_datetime(str(v))
        if d.tzinfo is None:
            d = d.replace(tzinfo=dt.timezone.utc)
        return int(d.timestamp())
    except Exception:  # noqa: BLE001
        return 0


TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")


def html_to_text(h):
    h = re.sub(r"(?is)<(script|style|head)[^>]*>.*?</\1>", " ", h or "")
    h = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</li>|</tr>|</h\d>", "\n", h)
    t = html.unescape(TAG_RE.sub(" ", h))
    return re.sub(r"[ \t\r\f\v]+", " ", re.sub(r"\n\s*\n+", "\n\n", t)).strip()


def parse_message(raw, headers_only=False):
    """Return dict of header fields + (optionally) bodies and attachments from RFC 5322 bytes."""
    msg = email.message_from_bytes(raw, policy=POLICY)
    frm = addr_list(safe_hdr(msg, "From"))
    refs = " ".join(re.findall(r"<[^>]+>", safe_hdr(msg, "References")))
    irt = (re.findall(r"<[^>]+>", safe_hdr(msg, "In-Reply-To")) or [""])[0]
    mid = (re.findall(r"<[^>]+>", safe_hdr(msg, "Message-ID")) or [""])[0]
    d = {"subject": safe_hdr(msg, "Subject").replace("\r", "").replace("\n", " "), "from_name": frm[0]["name"] if frm else "",
         "from_addr": (frm[0]["email"] if frm else "").lower(), "to": addr_list(safe_hdr(msg, "To")),
         "cc": addr_list(safe_hdr(msg, "Cc")), "date": parse_date(safe_hdr(msg, "Date")), "msgid": mid, "in_reply_to": irt,
         "refs": refs, "reply_to": addr_list(safe_hdr(msg, "Reply-To")), "list_unsubscribe": safe_hdr(msg, "List-Unsubscribe").replace("\r", "").replace("\n", " ")}
    lid = safe_hdr(msg, "List-Id")
    d["list_id"] = ((re.findall(r"<([^>]+)>", lid) or [lid.strip()])[0])[:200].lower()
    d["list_post"] = int("one-click" in safe_hdr(msg, "List-Unsubscribe-Post").lower())
    d["spam_hdr"] = " | ".join(f"{h}: {safe_hdr(msg, h)}" for h in ("X-Spam-Flag", "X-Spam-Status", "X-Spam-Score", "Authentication-Results")
                               if safe_hdr(msg, h))[:2000]
    ct = msg.get_content_type()
    d["has_att"] = 1 if ct in ("multipart/mixed",) else 0
    if headers_only:
        return d
    text, htmlb, atts = "", "", []
    try:
        b = msg.get_body(preferencelist=("plain",))
        if b is not None:
            text = b.get_content()
    except Exception:  # noqa: BLE001
        text = ""
    try:
        b = msg.get_body(preferencelist=("html",))
        if b is not None:
            htmlb = b.get_content()
    except Exception:  # noqa: BLE001
        htmlb = ""
    i = 0
    for part in msg.walk():
        if part.is_multipart():
            continue
        fn = part.get_filename()
        cd = (part.get_content_disposition() or "")
        cid = (part.get("Content-ID") or "").strip("<> ")
        pct = part.get_content_type()
        is_body = (pct in ("text/plain", "text/html") and not fn and cd != "attachment")
        if is_body:
            continue
        try:
            payload = part.get_payload(decode=True) or b""
        except Exception:  # noqa: BLE001
            payload = b""
        atts.append({"i": i, "name": fn or (cid and f"{cid}.{(mimetypes.guess_extension(pct) or '.bin').lstrip('.')}") or f"part{i}",
                     "type": pct, "size": len(payload), "cid": cid, "inline": cd != "attachment" and bool(cid)})
        i += 1
    text = (text or "").replace("\r\n", "\n").replace("\r", "\n")
    if not text and htmlb:
        text = html_to_text(htmlb)
    d.update(text=text or "", html=htmlb or "", attachments=atts)
    d["has_att"] = 1 if any(not a["inline"] for a in atts) else 0
    return d


def get_part(raw, index):
    msg = email.message_from_bytes(raw, policy=POLICY)
    i = 0
    for part in msg.walk():
        if part.is_multipart():
            continue
        fn = part.get_filename(); cd = part.get_content_disposition() or ""
        if part.get_content_type() in ("text/plain", "text/html") and not fn and cd != "attachment":
            continue
        if i == index:
            return part
        i += 1
    return None


def sanitize_html(h):
    h = re.sub(r"(?is)<(script|iframe|object|embed|applet|frame|frameset|meta|link|base|form)[^>]*>.*?</\1\s*>", "", h)
    h = re.sub(r"(?is)<(script|iframe|object|embed|applet|frame|frameset|meta|link|base|form|input|button|textarea)\b[^>]*/?>", "", h)
    h = re.sub(r"(?i)\son[a-z]+\s*=\s*(\"[^\"]*\"|'[^']*'|[^\s>]+)", "", h)
    h = re.sub(r"(?i)(href|src|action|xlink:href)\s*=\s*([\"']?)\s*(javascript|vbscript|data:text/html)[^\"'>\s]*\2", r'\1="#"', h)
    return h


REMOTE_RE = re.compile(r"""(?i)(src|background|srcset)\s*=\s*["']?\s*(https?:)?//|url\(\s*["']?\s*(https?:)?//""")


def thread_key(d):
    refs = d.get("refs") or ""
    first = refs.split()[0] if refs else ""
    return first or d.get("in_reply_to") or d.get("msgid") or ""


def snippet_of(text):
    t = re.sub(r"(?m)^>.*$", "", text or "")
    return WS_RE.sub(" ", t).strip()[:200]


def store_message(c, account_id, folder_id, uid, raw, flags=(), headers_only_raw=None, size=None, dedupe=False):
    """Insert a message row (+raw + FTS). raw may be None when only headers were fetched."""
    if raw is not None:
        d = parse_message(raw)
        body_text = d["text"]
    else:
        d = parse_message(headers_only_raw or b"", headers_only=True)
        body_text = ""
    if dedupe and d["msgid"]:
        if c.execute("SELECT 1 FROM messages WHERE folder_id=? AND msgid=?", (folder_id, d["msgid"])).fetchone():
            return None
    fl = {f.lower() for f in flags}
    cur = c.execute("""INSERT INTO messages(account_id,folder_id,uid,msgid,in_reply_to,refs,thread,subject,from_name,from_addr,
        to_addrs,cc_addrs,date,size,seen,flagged,answered,junk,has_att,tags,snippet,have_body,added)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (account_id, folder_id, uid, d["msgid"], d["in_reply_to"], d["refs"], thread_key(d), d["subject"], d["from_name"],
                     d["from_addr"], json.dumps(d["to"]), json.dumps(d["cc"]), d["date"] or now(),
                     size if size is not None else len(raw or b""), int("\\seen" in fl), int("\\flagged" in fl),
                     int("\\answered" in fl), int("$junk" in fl or "junk" in fl), d["has_att"],
                     json.dumps(sorted(t for t in fl if not t.startswith("\\") and t not in SYSTEM_KW)),
                     snippet_of(body_text), int(raw is not None), now()))
    mid = cur.lastrowid
    c.execute("UPDATE messages SET list_id=?, list_unsub=?, list_post=?, spam_hdr=? WHERE id=?",
              (d["list_id"], d["list_unsubscribe"], d["list_post"], d["spam_hdr"], mid))
    if d["list_unsubscribe"]:
        upsert_subscription(c, account_id, d)
    if raw is not None:
        c.execute("INSERT OR REPLACE INTO raw VALUES(?,?)", (mid, sqlite3.Binary(raw)))
    people = " ".join([d["from_name"], d["from_addr"]] + [f'{x["name"]} {x["email"]}' for x in d["to"] + d["cc"]])
    c.execute("INSERT INTO msg_fts(rowid,subject,people,body) VALUES(?,?,?,?)", (mid, d["subject"], people, body_text[:200000]))
    return mid


def delete_message_rows(c, ids):
    for i in ids:
        c.execute("DELETE FROM messages WHERE id=?", (i,))
        c.execute("DELETE FROM raw WHERE message_id=?", (i,))
        c.execute("DELETE FROM msg_fts WHERE rowid=?", (i,))


def msg_public(r):
    d = dict(r)
    d["to"] = json.loads(d.pop("to_addrs") or "[]")
    d["cc"] = json.loads(d.pop("cc_addrs") or "[]")
    d["tags"] = json.loads(d.get("tags") or "[]")
    return d


# ============================================================ IMAP
ROLE_FLAGS = {"\\sent": "sent", "\\drafts": "drafts", "\\trash": "trash", "\\junk": "junk", "\\archive": "archive", "\\all": "all"}
ROLE_NAMES = {"inbox": "inbox", "sent": "sent", "sent items": "sent", "sent mail": "sent", "enviados": "sent", "drafts": "drafts",
              "borradores": "drafts", "trash": "trash", "deleted items": "trash", "deleted messages": "trash", "papelera": "trash",
              "junk": "junk", "spam": "junk", "junk e-mail": "junk", "bulk mail": "junk", "archive": "archive", "archives": "archive"}
LIST_RE = re.compile(r'\((?P<flags>[^)]*)\)\s+(?P<delim>"[^"]*"|NIL)\s+(?P<name>.+)')


class Imap:
    def __init__(self, acc, timeout=40):
        self.acc = acc
        host, port, sec = acc["imap_host"], int(acc["imap_port"] or 993), acc["imap_security"] or "ssl"
        ctx = tls_context(host)
        if sec == "ssl":
            self.m = imaplib.IMAP4_SSL(host, port, ssl_context=ctx, timeout=timeout)
        else:
            self.m = imaplib.IMAP4(host, port, timeout=timeout)
            if sec == "starttls":
                self.m.starttls(ssl_context=ctx)
        pw = SECRETS.get(f"imap:{acc['id']}") or ""
        self.m.login(acc["imap_user"] or acc["email"], pw)
        caps = list(self.m.capabilities)
        try:  # servers often advertise more after login (imaplib keeps only the pre-login list)
            typ, dat = self.m.capability()
            if typ == "OK" and dat and dat[-1]:
                caps += dat[-1].split()
        except Exception:  # noqa: BLE001
            pass
        self.caps = {c.decode().upper() if isinstance(c, bytes) else str(c).upper() for c in caps}

    def close(self):
        try:
            self.m.logout()
        except Exception:  # noqa: BLE001
            pass

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.close()

    @staticmethod
    def q(path):
        return '"' + encode_mutf7(path).replace("\\", "\\\\").replace('"', '\\"') + '"'

    def folders(self):
        typ, data = self.m.list()
        return self._parse_list(data)

    def _parse_list(self, data):
        out = []
        for line in data or []:
            if not line:
                continue
            if isinstance(line, tuple):
                line = line[0] + b" " + line[1]
            mt = LIST_RE.match(line.decode("utf-8", "replace"))
            if not mt:
                continue
            flags = mt["flags"].lower().split()
            delim = mt["delim"].strip('"') if mt["delim"] != "NIL" else "/"
            name = mt["name"].strip()
            if name.startswith('"'):
                name = name[1:-1].replace('\\"', '"').replace("\\\\", "\\")
            path = decode_mutf7(name)
            role = "inbox" if path.upper() == "INBOX" else next((ROLE_FLAGS[f] for f in flags if f in ROLE_FLAGS), None)
            leaf = path.split(delim)[-1] if delim else path
            role = role or ROLE_NAMES.get(leaf.lower(), "other")
            out.append({"path": path, "name": "Inbox" if role == "inbox" else leaf, "delim": delim, "role": role,
                        "noselect": int("\\noselect" in flags or "\\nonexistent" in flags)})
        return out

    def list_status(self):
        """One round trip: every folder with MESSAGES/UIDNEXT/UIDVALIDITY/UNSEEN (RFC 5819 LIST-STATUS). None if unsupported."""
        if "LIST-STATUS" not in self.caps:
            return None
        self.deselect()
        self.m.untagged_responses.pop("STATUS", None); self.m.untagged_responses.pop("LIST", None)
        typ, dat = self.m._simple_command("LIST", '""', '"*"', "RETURN", "(STATUS (MESSAGES UIDNEXT UIDVALIDITY UNSEEN))")
        if typ != "OK":
            return None
        _, lst = self.m._untagged_response(typ, dat, "LIST")
        _, sts = self.m._untagged_response(typ, [None], "STATUS")
        folders = self._parse_list(lst)
        st = {}
        for line in sts or []:
            if isinstance(line, tuple):
                line = line[0] + b" " + line[1]
            if not line:
                continue
            txt = line.decode("utf-8", "replace")
            mt = re.match(r'\s*("(?:[^"\\]|\\.)*"|\S+)\s+\((.*)\)\s*$', txt)
            if not mt:
                continue
            name = mt.group(1)
            if name.startswith('"'):
                name = name[1:-1].replace('\\"', '"').replace("\\\\", "\\")
            vals = dict(zip(*[iter(mt.group(2).split())] * 2))
            st[decode_mutf7(name)] = {k.upper(): int(v) for k, v in vals.items() if v.isdigit()}
        for f in folders:
            f["status"] = st.get(f["path"])
        return folders

    def deselect(self):
        """A reused connection may still have a mailbox selected; servers report STATUS for the selected
        mailbox from the session's last-seen state, which would make a changed folder look unchanged.
        UNSELECT (RFC 3691) leaves it without expunging; CLOSE is never used because it expunges."""
        if getattr(self.m, "state", "") != "SELECTED":
            return
        if "UNSELECT" in self.caps:
            self.m.unselect()
        else:
            self.m.noop()  # at least bring the session's view up to date

    def status(self, path):
        self.deselect()
        typ, dat = self.m.status(self.q(path), "(MESSAGES UIDNEXT UIDVALIDITY UNSEEN)")
        if typ != "OK" or not dat or not dat[0]:
            return None
        txt = dat[0].decode("utf-8", "replace") if isinstance(dat[0], bytes) else str(dat[0])
        mt = re.search(r"\(([^)]*)\)\s*$", txt)
        vals = dict(zip(*[iter(mt.group(1).split())] * 2)) if mt else {}
        return {k.upper(): int(v) for k, v in vals.items() if v.isdigit()}

    def select(self, path, readonly=False):
        typ, data = self.m.select(self.q(path), readonly=readonly)
        if typ != "OK":
            raise RuntimeError(f"SELECT {path}: {data}")
        uv = self.m.untagged_responses.get("UIDVALIDITY", [b"0"])
        try:
            return int(uv[-1])
        except (ValueError, TypeError):
            return 0

    def uids(self):
        typ, data = self.m.uid("SEARCH", None, "ALL")
        return [int(x) for x in (data[0] or b"").split()] if typ == "OK" else []

    FETCH_HDR = re.compile(rb"UID (\d+)")
    FETCH_FLAGS = re.compile(rb"FLAGS \(([^)]*)\)")
    FETCH_SIZE = re.compile(rb"RFC822\.SIZE (\d+)")

    def fetch(self, uids, what):
        """Yield (uid, flags, size, literal_bytes) for each UID."""
        for k in range(0, len(uids), 50):
            chunk = ",".join(str(u) for u in uids[k:k + 50])
            typ, data = self.m.uid("FETCH", chunk, what)
            if typ != "OK":
                continue
            for item in data or []:
                head, lit = (item[0], item[1]) if isinstance(item, tuple) else (item, None)
                if not isinstance(head, bytes):
                    continue
                mu = self.FETCH_HDR.search(head)
                if not mu:
                    continue
                mf = self.FETCH_FLAGS.search(head)
                ms = self.FETCH_SIZE.search(head)
                flags = mf.group(1).decode().split() if mf else []
                yield int(mu.group(1)), flags, int(ms.group(1)) if ms else None, lit

    def store(self, uid, add, flags):
        self.m.uid("STORE", str(uid), "+FLAGS.SILENT" if add else "-FLAGS.SILENT", "(" + " ".join(flags) + ")")

    def move(self, uid, dest):
        if "MOVE" in self.caps:
            typ, data = self.m.uid("MOVE", str(uid), self.q(dest))
            if typ == "OK":
                return
        typ, data = self.m.uid("COPY", str(uid), self.q(dest))
        if typ != "OK":
            raise RuntimeError(f"COPY failed: {data}")
        self.expunge_uid(uid)

    def expunge_uid(self, uid):
        self.m.uid("STORE", str(uid), "+FLAGS.SILENT", r"(\Deleted)")
        if "UIDPLUS" in self.caps:
            self.m.uid("EXPUNGE", str(uid))
        else:
            self.m.expunge()

    def append(self, path, raw, flags=r"(\Seen)"):
        typ, data = self.m.append(self.q(path), flags, imaplib.Time2Internaldate(time.time()), raw)
        if typ != "OK":
            raise RuntimeError(f"APPEND {path}: {data}")


class ImapPool:
    """Keeps signed-in IMAP connections per account for reuse (sign-in costs ~1 s on many providers).
    Idle connections are checked with NOOP after 45 s, dropped after 4 min, at most 3 kept per account."""
    IDLE_MAX, NOOP_AFTER, KEEP = 240, 45, 3

    def __init__(self):
        self.lock = threading.Lock()
        self.idle = {}

    @staticmethod
    def _sig(acc):
        return (acc["imap_host"], int(acc["imap_port"] or 0), acc["imap_security"], acc["imap_user"] or acc["email"])

    @contextlib.contextmanager
    def get(self, acc):
        key, sig, im = acc["id"], self._sig(acc), None
        with self.lock:
            lst = self.idle.get(key, [])
            while lst and im is None:
                cand, ts, csig = lst.pop()
                if csig == sig and time.time() - ts < self.IDLE_MAX:
                    im = (cand, ts)
                else:
                    threading.Thread(target=cand.close, daemon=True).start()
        if im:
            im, ts = im
            if time.time() - ts > self.NOOP_AFTER:
                try:
                    im.m.noop()
                except Exception:  # noqa: BLE001
                    im = None
        if im is None:
            im = Imap(acc)
        broken = False
        try:
            yield im
        except (imaplib.IMAP4.abort, OSError, EOFError):
            broken = True
            raise
        finally:
            if broken:
                im.close()
            else:  # never send CLOSE here: it would expunge messages other clients marked \\Deleted
                with self.lock:
                    lst = self.idle.setdefault(key, [])
                    if len(lst) < self.KEEP:
                        lst.append((im, time.time(), sig)); im = None
                if im is not None:
                    im.close()

    def drop(self, acc_id):
        with self.lock:
            lst = self.idle.pop(acc_id, [])
        for im, _, _ in lst:
            threading.Thread(target=im.close, daemon=True).start()

    def reap(self):
        with self.lock:
            old = []
            for k, lst in self.idle.items():
                keep = [x for x in lst if time.time() - x[1] < self.IDLE_MAX]
                old += [x for x in lst if x not in keep]
                self.idle[k] = keep
        for im, _, _ in old:
            im.close()


POOL = ImapPool()


# Flag changes from the UI are written locally at once and pushed to the server in the background, in order, per account.
FLAG_Q = {}
FLAG_PENDING = {}  # message id -> number of queued server updates (sync must not overwrite these flags yet)
FLAG_LOCK = threading.Lock()


def _flag_worker(acc_id):
    while True:
        with FLAG_LOCK:
            q = FLAG_Q.get(acc_id)
            if not q:
                FLAG_Q.pop(acc_id, None); return
            job = q.pop(0)
        path, items = job
        c = db()
        try:
            acc = c.execute("SELECT * FROM accounts WHERE id=?", (acc_id,)).fetchone()
            with POOL.get(acc) as im:
                im.select(path)
                for mid, uid, ops in items:
                    for add, fl in ops:
                        try:
                            im.store(uid, add, fl)
                        except imaplib.IMAP4.error as e:
                            log("STORE failed (server may not allow keywords):", e)
        except Exception as e:  # noqa: BLE001
            log("background flag update failed", path, e)
            c.execute("UPDATE accounts SET last_error=? WHERE id=?", (f"Could not save read/star/tag changes to the server: {e}"[:500], acc_id)); c.commit()
        finally:
            c.close()
            with FLAG_LOCK:
                for mid, _, _ in items:
                    FLAG_PENDING[mid] = FLAG_PENDING.get(mid, 1) - 1
                    if FLAG_PENDING[mid] <= 0:
                        FLAG_PENDING.pop(mid, None)


def queue_flags(acc_id, path, items):
    if not items:
        return
    with FLAG_LOCK:
        for mid, _, _ in items:
            FLAG_PENDING[mid] = FLAG_PENDING.get(mid, 0) + 1
        start = acc_id not in FLAG_Q
        FLAG_Q.setdefault(acc_id, []).append((path, items))
    if start:
        threading.Thread(target=_flag_worker, args=(acc_id,), daemon=True).start()


SYNC_LOCK = threading.Lock()
SYNC_STATE = {"running": False, "account": None, "folder": None, "done": 0, "new": 0, "errors": [], "finished": 0,
              "accounts": {}, "outbox": {"total": 0, "sent": 0, "failed": 0, "status": "idle"}, "cancel": False, "started": 0, "full": False}
SYNC_SLOW_FLAGS = 1800  # every 30 min a folder gets a full flag refresh even if its counts did not change


def _acc_state(acc_id, **kw):
    a = SYNC_STATE["accounts"].setdefault(str(acc_id), {})
    a.update(kw)
    return a


def sync_account(acc_id, only_folder=None, full=False):
    """Fast sync: one LIST-STATUS request finds the folders whose counts changed; only those are opened,
    using up to 3 parallel connections. Unchanged folders get a full flag refresh every 30 minutes (or with full=True)."""
    c = db()
    acc = c.execute("SELECT * FROM accounts WHERE id=?", (acc_id,)).fetchone()
    if not acc or acc["kind"] != "imap" or not acc["enabled"]:
        c.close(); return 0
    st = _acc_state(acc_id, name=acc["name"], color=acc["color"], status="connecting", folder="", done=0, total=0, new=0, error="", started=time.time(), finished=0)
    body_max = int(get_settings(c).get("body_max_kb", 2048)) * 1024
    new_total = 0
    SYNC_STATE.update(account=acc["name"], folder=None)
    try:
        with POOL.get(acc) as im:
            remote = im.list_status()
            have_status = remote is not None
            if remote is None:
                remote = im.folders()
            if only_folder is None:
                for f in remote:
                    c.execute("""INSERT INTO folders(account_id,path,name,role,delim,noselect) VALUES(?,?,?,?,?,?)
                        ON CONFLICT(account_id,path) DO UPDATE SET name=excluded.name, role=excluded.role, delim=excluded.delim,
                        noselect=excluded.noselect""", (acc_id, f["path"], f["name"], f["role"], f["delim"], f["noselect"]))
                paths = {f["path"] for f in remote}
                for r in rows(c.execute("SELECT id,path FROM folders WHERE account_id=?", (acc_id,))):
                    if r["path"] not in paths:
                        ids = [x[0] for x in c.execute("SELECT id FROM messages WHERE folder_id=?", (r["id"],))]
                        delete_message_rows(c, ids); c.execute("DELETE FROM folders WHERE id=?", (r["id"],))
                c.commit()
            q = "SELECT * FROM folders WHERE account_id=? AND noselect=0" + (" AND id=?" if only_folder else "")
            folders = rows(c.execute(q, (acc_id, only_folder) if only_folder else (acc_id,)))
            status = {f["path"]: f.get("status") for f in remote}
        work = []
        for f in folders:
            sv = status.get(f["path"]) if have_status else None
            unchanged = bool(sv) and f["uidvalidity"] == sv.get("UIDVALIDITY") and f["st_uidnext"] == sv.get("UIDNEXT") \
                and f["st_messages"] == sv.get("MESSAGES") and f["st_unseen"] == sv.get("UNSEEN")
            stale = not f["last_full"] or time.time() - (f["last_full"] or 0) > SYNC_SLOW_FLAGS
            if only_folder or full or not unchanged or stale:
                work.append((f, sv, bool(full or stale or only_folder)))
        work.sort(key=lambda w: (w[0]["role"] != "inbox", w[0]["path"]))
        st.update(status="syncing", total=len(work), skipped=len(folders) - len(work))
        c.close(); c = None

        def one(item):
            f, sv, deep = item
            if SYNC_STATE.get("cancel"):
                return 0
            cc = db()
            try:
                st["folder"] = f["name"]; SYNC_STATE["folder"] = f["name"]
                with POOL.get(acc) as fim:
                    n = sync_folder(cc, fim, acc, f, body_max, deep=deep)
                if sv:
                    cc.execute("UPDATE folders SET st_messages=?, st_uidnext=?, st_unseen=? WHERE id=?",
                               (sv.get("MESSAGES"), sv.get("UIDNEXT"), sv.get("UNSEEN"), f["id"]))
                if deep:
                    cc.execute("UPDATE folders SET last_full=? WHERE id=?", (now(), f["id"]))
                cc.commit()
                st["new"] = st.get("new", 0) + n
                return n
            except Exception as e:  # noqa: BLE001
                SYNC_STATE["errors"].append(f"{acc['name']}/{f['path']}: {e}")
                st["error"] = f"{f['path']}: {e}"[:300]
                log("folder sync error", f["path"], e)
                return 0
            finally:
                st["done"] = st.get("done", 0) + 1
                cc.close()
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as ex:
            new_total = sum(ex.map(one, work))
        c = db()
        c.execute("UPDATE accounts SET last_sync=?, last_error=NULL WHERE id=?", (now(), acc_id))
        st.update(status="cancelled" if SYNC_STATE.get("cancel") else ("done" if not st.get("error") else "warning"))
    except Exception as e:  # noqa: BLE001
        c = c or db()
        c.execute("UPDATE accounts SET last_error=? WHERE id=?", (str(e)[:500], acc_id))
        SYNC_STATE["errors"].append(f"{acc['name']}: {e}")
        st.update(status="error", error=str(e)[:300])
        log("account sync error", acc["name"], e)
    st["finished"] = time.time()
    c.commit(); c.close()
    return new_total


def sync_folder(c, im, acc, f, body_max, deep=True):
    # Network I/O happens with no write transaction open; each batch of writes is committed at once,
    # so a star/read click in the UI never waits for the mail server (SQLite allows one writer at a time).
    uv = im.select(f["path"], readonly=True)
    if f["uidvalidity"] and uv and f["uidvalidity"] != uv:
        ids = [x[0] for x in c.execute("SELECT id FROM messages WHERE folder_id=?", (f["id"],))]
        delete_message_rows(c, ids)
    if uv != f["uidvalidity"]:
        c.execute("UPDATE folders SET uidvalidity=? WHERE id=?", (uv, f["id"]))
    c.commit()
    server = im.uids()                                          # network
    window = server[-int(acc["sync_limit"] or 500):]
    wset = set(window)
    local = {r["uid"]: (r["id"], r["seen"], r["flagged"], r["answered"], r["tags"] or "[]")
             for r in c.execute("SELECT id,uid,seen,flagged,answered,tags FROM messages WHERE folder_id=? AND uid IS NOT NULL", (f["id"],))}
    gone = [v[0] for uid, v in local.items() if uid not in wset]
    if gone:
        delete_message_rows(c, gone); c.commit()
    known = [u for u in window if u in local]
    if not deep:
        known = known[-150:]  # quick sync: newest 150 messages; the rest is refreshed in the 30-minute full pass
    if known:  # flag refresh: read everything first, then write only the rows that changed
        changes = []
        for uid, flags, _, _ in list(im.fetch(known, "(UID FLAGS)")):  # network
            mid, seen, flagged, answered, tags_old = local[uid]
            if mid in FLAG_PENDING:  # a local change is still on its way to the server
                continue
            fl = {x.lower() for x in flags}
            tags = json.dumps(sorted(t for t in fl if not t.startswith("\\") and t not in SYSTEM_KW))
            row = (int("\\seen" in fl), int("\\flagged" in fl), int("\\answered" in fl), tags)
            if row != (seen, flagged, answered, tags_old):
                changes.append(row + (mid,))
        for i in range(0, len(changes), 200):
            c.executemany("UPDATE messages SET seen=?,flagged=?,answered=?,tags=? WHERE id=?", changes[i:i + 200]); c.commit()
    new = [u for u in window if u not in local]
    new_ids = []
    if new:
        sizes = {uid: sz for uid, _, sz, _ in im.fetch(new, "(UID RFC822.SIZE)")}
        small = [u for u in new if (sizes.get(u) or 0) <= body_max]
        big = [u for u in new if u not in small]
        for i in range(0, len(small), 25):  # download a batch, then store it in one short transaction
            batch = [x for x in im.fetch(small[i:i + 25], "(UID FLAGS RFC822.SIZE BODY.PEEK[])") if x[3] is not None]
            for uid, flags, sz, lit in batch:
                new_ids.append(store_message(c, acc["id"], f["id"], uid, lit, flags, size=sz))
            c.commit()
        for i in range(0, len(big), 100):
            batch = list(im.fetch(big[i:i + 100], "(UID FLAGS RFC822.SIZE BODY.PEEK[HEADER])"))
            for uid, flags, sz, lit in batch:
                new_ids.append(store_message(c, acc["id"], f["id"], uid, None, flags, headers_only_raw=lit or b"", size=sz))
            c.commit()
    c.commit()
    if new_ids and f["role"] == "inbox":
        apply_filters(c, [i for i in new_ids if i], acc["id"])
        if get_settings(c).get("auto_unsub") == "auto":
            auto_unsubscribe(c, [i for i in new_ids if i])
    SYNC_STATE["done"] += 1
    return len(new_ids)


def sync_all(account_id=None, folder_id=None, full=False, send=True):
    if not SYNC_LOCK.acquire(blocking=False):
        return False

    def run():
        try:
            c = db()
            ids = [account_id] if account_id else [r[0] for r in c.execute("SELECT id FROM accounts WHERE kind='imap' AND enabled=1 ORDER BY ord")]
            ob = c.execute("SELECT COUNT(*) FROM outbox").fetchone()[0]
            accs = {str(r["id"]): {"name": r["name"], "color": r["color"], "status": "queued", "folder": "", "done": 0, "total": 0, "new": 0, "error": "", "started": 0, "finished": 0}
                    for r in c.execute(f"SELECT id,name,color FROM accounts WHERE id IN ({','.join('?' * len(ids))})", ids)} if ids else {}
            c.close()
            SYNC_STATE.update(running=True, done=0, new=0, errors=[], accounts=accs, cancel=False, started=time.time(), full=bool(full),
                              outbox={"total": ob if send else 0, "sent": 0, "failed": 0, "status": "waiting" if (send and ob) else "idle"})
            with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(4, len(ids)))) as ex:  # accounts in parallel
                SYNC_STATE["new"] = sum(ex.map(lambda i: sync_account(i, folder_id, full), ids))
            if send and not SYNC_STATE.get("cancel"):
                flush_outbox(progress=True)
        finally:
            SYNC_STATE.update(running=False, finished=time.time(), account=None, folder=None)
            SYNC_LOCK.release()
    threading.Thread(target=run, daemon=True).start()
    return True


def ensure_body(c, mid):
    r = c.execute("SELECT * FROM messages WHERE id=?", (mid,)).fetchone()
    if not r:
        return None
    rr = c.execute("SELECT data FROM raw WHERE message_id=?", (mid,)).fetchone()
    if rr:
        return bytes(rr["data"])
    acc = c.execute("SELECT * FROM accounts WHERE id=?", (r["account_id"],)).fetchone()
    f = c.execute("SELECT * FROM folders WHERE id=?", (r["folder_id"],)).fetchone()
    if acc["kind"] != "imap" or r["uid"] is None:
        return b""
    with POOL.get(acc) as im:
        im.select(f["path"], readonly=True)
        for uid, flags, sz, lit in im.fetch([r["uid"]], "(UID BODY.PEEK[])"):
            if lit:
                d = parse_message(lit)
                c.execute("INSERT OR REPLACE INTO raw VALUES(?,?)", (mid, sqlite3.Binary(lit)))
                c.execute("UPDATE messages SET have_body=1, snippet=?, has_att=? WHERE id=?", (snippet_of(d["text"]), d["has_att"], mid))
                c.execute("UPDATE msg_fts SET body=? WHERE rowid=?", (d["text"][:200000], mid))
                c.commit()
                return lit
    return b""


# ============================================================ message actions (local + IMAP)
def _group_by_folder(c, ids):
    g = {}
    for r in c.execute(f"SELECT * FROM messages WHERE id IN ({','.join('?' * len(ids))})", ids):
        g.setdefault(r["folder_id"], []).append(dict(r))
    return g


def set_flags(c, ids, seen=None, flagged=None, junk=None, add_tags=None, remove_tags=None, answered=None, background=False):
    if not ids:
        return
    for fid, msgs in _group_by_folder(c, ids).items():
        f = c.execute("SELECT * FROM folders WHERE id=?", (fid,)).fetchone()
        acc = c.execute("SELECT * FROM accounts WHERE id=?", (f["account_id"],)).fetchone()
        queued = []
        with (POOL.get(acc) if acc["kind"] == "imap" and not background else contextlib.nullcontext()) as im:
            if im:
                im.select(f["path"])
            for m in msgs:
                tags = set(json.loads(m["tags"] or "[]"))
                ops = []
                if seen is not None:
                    ops.append((bool(seen), ["\\Seen"])); c.execute("UPDATE messages SET seen=? WHERE id=?", (int(bool(seen)), m["id"]))
                if flagged is not None:
                    ops.append((bool(flagged), ["\\Flagged"])); c.execute("UPDATE messages SET flagged=? WHERE id=?", (int(bool(flagged)), m["id"]))
                if answered is not None:
                    ops.append((bool(answered), ["\\Answered"])); c.execute("UPDATE messages SET answered=? WHERE id=?", (int(bool(answered)), m["id"]))
                if junk is not None:
                    ops.append((bool(junk), ["$Junk"])); ops.append((not junk, ["$NotJunk"]))
                    c.execute("UPDATE messages SET junk=? WHERE id=?", (int(bool(junk)), m["id"]))
                if add_tags:  # tag key == IMAP keyword (Thunderbird convention)
                    tags |= set(add_tags); ops.append((True, list(add_tags)))
                if remove_tags:
                    tags -= set(remove_tags); ops.append((False, list(remove_tags)))
                if add_tags or remove_tags:
                    c.execute("UPDATE messages SET tags=? WHERE id=?", (json.dumps(sorted(tags)), m["id"]))
                if acc["kind"] == "imap" and m["uid"] is not None and ops:
                    if im:
                        for add, fl in ops:
                            try:
                                im.store(m["uid"], add, fl)
                            except imaplib.IMAP4.error as e:
                                log("STORE failed (server may not allow keywords):", e)
                    else:
                        queued.append((m["id"], m["uid"], ops))
        c.commit()
        if queued:
            queue_flags(acc["id"], f["path"], queued)
    c.commit()


def move_messages(c, ids, dest_fid, copy=False):
    dest = c.execute("SELECT * FROM folders WHERE id=?", (dest_fid,)).fetchone()
    if not dest:
        raise ValueError("Destination folder not found")
    dacc = c.execute("SELECT * FROM accounts WHERE id=?", (dest["account_id"],)).fetchone()
    moved = 0
    for fid, msgs in _group_by_folder(c, ids).items():
        if fid == dest_fid:
            continue
        f = c.execute("SELECT * FROM folders WHERE id=?", (fid,)).fetchone()
        acc = c.execute("SELECT * FROM accounts WHERE id=?", (f["account_id"],)).fetchone()
        if acc["id"] == dacc["id"] and acc["kind"] == "local":
            for m in msgs:
                if copy:
                    raw = ensure_body(c, m["id"]) or b""
                    store_message(c, dacc["id"], dest_fid, None, raw, _flags_of(m))
                else:
                    c.execute("UPDATE messages SET folder_id=? WHERE id=?", (dest_fid, m["id"]))
                moved += 1
            continue
        if acc["id"] == dacc["id"] and acc["kind"] == "imap":
            with POOL.get(acc) as im:
                im.select(f["path"])
                for m in msgs:
                    if m["uid"] is None:
                        continue
                    if copy:
                        im.m.uid("COPY", str(m["uid"]), im.q(dest["path"]))
                    else:
                        im.move(m["uid"], dest["path"])
                        delete_message_rows(c, [m["id"]])
                    moved += 1
            c.commit()
            continue
        # cross-account: copy raw then delete source
        for m in msgs:
            raw = ensure_body(c, m["id"])
            if not raw:
                continue
            flags = _flags_of(m)
            if dacc["kind"] == "imap":
                with POOL.get(dacc) as dm:
                    dm.append(dest["path"], raw, "(" + " ".join(flags) + ")")
            else:
                store_message(c, dacc["id"], dest_fid, None, raw, flags)
            if not copy:
                _delete_source(c, acc, f, m)
            moved += 1
    c.commit()
    if dacc["kind"] == "imap":
        threading.Thread(target=sync_account, args=(dacc["id"], dest_fid), daemon=True).start()
    return moved


def _flags_of(m):
    fl = []
    if m["seen"]:
        fl.append("\\Seen")
    if m["flagged"]:
        fl.append("\\Flagged")
    if m["answered"]:
        fl.append("\\Answered")
    return fl


def _delete_source(c, acc, f, m):
    if acc["kind"] == "imap" and m["uid"] is not None:
        with POOL.get(acc) as im:
            im.select(f["path"]); im.expunge_uid(m["uid"])
    delete_message_rows(c, [m["id"]])


def role_folder(c, account_id, role):
    r = c.execute("SELECT * FROM folders WHERE account_id=? AND role=?", (account_id, role)).fetchone()
    return r or local_folder(c, role)


def delete_messages(c, ids, permanent=False):
    n = 0
    for fid, msgs in _group_by_folder(c, ids).items():
        f = c.execute("SELECT * FROM folders WHERE id=?", (fid,)).fetchone()
        acc = c.execute("SELECT * FROM accounts WHERE id=?", (f["account_id"],)).fetchone()
        trash = role_folder(c, acc["id"], "trash")
        if permanent or f["role"] == "trash" or not trash:
            for m in msgs:
                _delete_source(c, acc, f, m); n += 1
        else:
            n += move_messages(c, [m["id"] for m in msgs], trash["id"])
    c.commit()
    return n


# ============================================================ filters (Thunderbird-style message rules)
def _field(c, m, field):
    if field == "from":
        return f'{m["from_name"]} <{m["from_addr"]}>'
    if field == "to":
        return " ".join(f'{x["name"]} <{x["email"]}>' for x in json.loads(m["to_addrs"] or "[]") + json.loads(m["cc_addrs"] or "[]"))
    if field == "subject":
        return m["subject"] or ""
    if field == "body":
        r = c.execute("SELECT body FROM msg_fts WHERE rowid=?", (m["id"],)).fetchone()
        return r["body"] if r else ""
    if field == "any":
        return " ".join(_field(c, m, x) for x in ("from", "to", "subject"))
    return ""


def _cond_ok(c, m, cond):
    v = _field(c, m, cond.get("field", "subject")).lower()
    want = str(cond.get("value", "")).lower()
    op = cond.get("op", "contains")
    if op == "contains":
        return want in v
    if op == "not_contains":
        return want not in v
    if op == "is":
        return v.strip() == want.strip()
    if op == "begins":
        return v.startswith(want)
    if op == "ends":
        return v.endswith(want)
    if op == "regex":
        try:
            return re.search(cond.get("value", ""), v, re.I) is not None
        except re.error:
            return False
    return False


def apply_filters(c, ids, account_id=None, only_filter=None):
    q = "SELECT * FROM filters WHERE enabled=1" + (" AND id=?" if only_filter else "") + " ORDER BY ord, id"
    flt = rows(c.execute(q, (only_filter,) if only_filter else ()))
    hits = 0
    for mid in ids:
        for fl in flt:
            m = c.execute("SELECT * FROM messages WHERE id=?", (mid,)).fetchone()
            if not m:
                break
            if fl["account_id"] and account_id and fl["account_id"] != m["account_id"]:
                continue
            conds = json.loads(fl["conditions"] or "[]")
            if not conds:
                continue
            res = [_cond_ok(c, m, x) for x in conds]
            if not (all(res) if fl["match"] == "all" else any(res)):
                continue
            hits += 1
            stop = bool(fl["stop"])
            for a in json.loads(fl["actions"] or "[]"):
                t, v = a.get("type"), a.get("value")
                try:
                    if t == "read":
                        set_flags(c, [mid], seen=True)
                    elif t == "star":
                        set_flags(c, [mid], flagged=True)
                    elif t == "tag" and v:
                        set_flags(c, [mid], add_tags=[v])
                    elif t == "junk":
                        set_flags(c, [mid], junk=True)
                        jf = role_folder(c, m["account_id"], "junk")
                        if jf:
                            move_messages(c, [mid], jf["id"]); stop = True
                    elif t == "move" and v:
                        move_messages(c, [mid], int(v)); stop = True
                    elif t == "copy" and v:
                        move_messages(c, [mid], int(v), copy=True)
                    elif t == "delete":
                        delete_messages(c, [mid]); stop = True
                except Exception as e:  # noqa: BLE001
                    log("filter action failed", fl["name"], t, e)
            if stop:
                break
    c.commit()
    return hits


# ============================================================ sending
def build_message(c, p):
    acc = c.execute("SELECT * FROM accounts WHERE id=?", (int(p["account"]),)).fetchone()
    if not acc or acc["kind"] != "imap":
        raise ValueError("Choose an account with an SMTP server to send from")
    m = EmailMessage()
    m["From"] = email.utils.formataddr((acc["display_name"] or "", acc["email"]))
    for h in ("to", "cc"):
        lst = get_addrs(p.get(h))
        if lst:
            m[h.capitalize()] = ", ".join(email.utils.formataddr(x) for x in lst)
    if p.get("reply_to"):
        m["Reply-To"] = p["reply_to"]
    m["Subject"] = p.get("subject", "")
    m["Date"] = email.utils.formatdate(localtime=True)
    dom = (acc["email"].split("@")[-1] or "localhost")
    m["Message-ID"] = email.utils.make_msgid(domain=dom)
    if p.get("in_reply_to"):
        m["In-Reply-To"] = p["in_reply_to"]
        m["References"] = (p.get("references") or "") + (" " if p.get("references") else "") + p["in_reply_to"]
    m["User-Agent"] = f"{APP_NAME} {VERSION}"
    text = p.get("text") or html_to_text(p.get("html") or "")
    m.set_content(text)
    if p.get("html"):
        m.add_alternative(f"<!DOCTYPE html><html><body>{p['html']}</body></html>", subtype="html")
    if p.get("forward_of") and p.get("forward_atts", True):
        fraw = ensure_body(c, int(p["forward_of"])) or b""
        if fraw:
            fmsg = email.message_from_bytes(fraw, policy=POLICY)
            for part in fmsg.walk():
                if part.is_multipart() or part.get_content_disposition() != "attachment":
                    continue
                pt = part.get_content_type().split("/", 1)
                m.add_attachment(part.get_payload(decode=True) or b"", maintype=pt[0], subtype=pt[1], filename=part.get_filename() or "attachment")
    for a in p.get("attachments") or []:
        data = base64.b64decode(a["data"])
        mt = (a.get("type") or mimetypes.guess_type(a["name"])[0] or "application/octet-stream").split("/", 1)
        m.add_attachment(data, maintype=mt[0], subtype=mt[1] if len(mt) > 1 else "octet-stream", filename=a["name"])
    rcpts = [a for _, a in get_addrs(p.get("to"), p.get("cc"), p.get("bcc"))]
    if not rcpts:
        raise ValueError("Add at least one recipient")
    return acc, m, rcpts


def smtp_send(acc, m, rcpts):
    host, port, sec = acc["smtp_host"], int(acc["smtp_port"] or 465), acc["smtp_security"] or "ssl"
    ctx = tls_context(host)
    s = smtplib.SMTP_SSL(host, port, context=ctx, timeout=60) if sec == "ssl" else smtplib.SMTP(host, port, timeout=60)
    try:
        s.ehlo()
        if sec == "starttls":
            s.starttls(context=ctx); s.ehlo()
        user = acc["smtp_user"] or acc["imap_user"] or acc["email"]
        pw = SECRETS.get(f"smtp:{acc['id']}") or SECRETS.get(f"imap:{acc['id']}")
        if pw and s.has_extn("auth"):
            s.login(user, pw)
        s.send_message(m, from_addr=acc["email"], to_addrs=rcpts)
    finally:
        try:
            s.quit()
        except Exception:  # noqa: BLE001
            pass


def after_send(c, acc, m, p):
    raw = m.as_bytes(policy=email.policy.SMTP)
    sent = c.execute("SELECT * FROM folders WHERE account_id=? AND role='sent'", (acc["id"],)).fetchone()
    stored = False
    if sent and acc["save_sent"]:
        try:
            with POOL.get(acc) as im:
                im.append(sent["path"], raw)
            stored = True
            threading.Thread(target=sync_account, args=(acc["id"], sent["id"]), daemon=True).start()
        except Exception as e:  # noqa: BLE001
            log("APPEND to Sent failed; keeping a local copy:", e)
    if not stored and acc["save_sent"]:
        store_message(c, local_account(c)["id"], local_folder(c, "sent")["id"], None, raw, ["\\Seen"])
    if p.get("reply_of"):
        try:
            set_flags(c, [int(p["reply_of"])], answered=True)
        except Exception:  # noqa: BLE001
            pass
    collect_addresses(c, p)
    if p.get("draft_id"):
        c.execute("DELETE FROM drafts WHERE id=?", (int(p["draft_id"]),))
    c.commit()


def collect_addresses(c, p):
    book = c.execute("SELECT id FROM books WHERE kind='collected'").fetchone()
    if not book:
        return
    for name, addr in get_addrs(p.get("to"), p.get("cc"), p.get("bcc")):
        addr = addr.lower().strip()
        if addr and not c.execute("SELECT 1 FROM contacts WHERE email=? OR (','||emails||',') LIKE ?", (addr, f"%,{addr},%")).fetchone():
            c.execute("INSERT INTO contacts(book_id,uid,name,email,updated) VALUES(?,?,?,?,?)", (book["id"], str(uuid.uuid4()), name or addr, addr, now()))


def send_now(c, p):
    """Send one message. Returns (ok, error, message). Once SMTP has accepted it, it counts as sent even if
    saving the Sent copy fails afterwards — so it is never sent twice."""
    try:
        acc, m, rc = build_message(c, p)
        smtp_send(acc, m, rc)
    except Exception as e:  # noqa: BLE001
        return False, str(e) or e.__class__.__name__, None
    try:
        after_send(c, acc, m, p)
    except Exception as e:  # noqa: BLE001
        log("sent, but post-send bookkeeping failed:", e)
    return True, "", m


def save_failed_draft(c, p, err):
    """Keep a message that could not be sent in Drafts, with the error, so it can be edited or resent."""
    data = {k: v for k, v in p.items() if k not in ("later", "draft_id", "id", "outbox_id")}
    data.update(error=err[:500], failed_at=now())
    if p.get("draft_id") and c.execute("SELECT 1 FROM drafts WHERE id=?", (int(p["draft_id"]),)).fetchone():
        did = int(p["draft_id"])
        c.execute("UPDATE drafts SET data=?, updated=? WHERE id=?", (json.dumps(data), now(), did))
    else:
        did = c.execute("INSERT INTO drafts(data,updated) VALUES(?,?)", (json.dumps(data), now())).lastrowid
    c.commit()
    return did


def flush_outbox(only_id=None, progress=False):
    c = db()
    q, a = ("SELECT * FROM outbox WHERE id=?", (int(only_id),)) if only_id else ("SELECT * FROM outbox ORDER BY id", ())
    items = rows(c.execute(q, a))
    ob = SYNC_STATE["outbox"]
    if progress:
        ob.update(total=len(items), sent=0, failed=0, status="sending" if items else "idle", errors=[])
    for r in items:
        d = json.loads(r["data"])
        if progress:
            ob["current"] = d.get("subject") or ""
        ok, err, _ = send_now(c, d)
        if ok:
            c.execute("DELETE FROM outbox WHERE id=?", (r["id"],))
        else:
            c.execute("UPDATE outbox SET error=? WHERE id=?", (err[:400], r["id"]))
        c.commit()
        if progress:
            ob["sent" if ok else "failed"] += 1
            if not ok:
                ob.setdefault("errors", []).append(f"{d.get('subject') or '(no subject)'}: {err}"[:300])
    if progress:
        ob.update(status=("done" if not ob["failed"] else "warning") if items else "idle", current="")
    c.close()


# ============================================================ iCalendar / vCard
def ics_unfold(text):
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    return re.sub(r"\n[ \t]", "", text).split("\n")


def ics_unescape(v):
    return v.replace("\\n", "\n").replace("\\N", "\n").replace("\\,", ",").replace("\\;", ";").replace("\\\\", "\\")


def ics_escape(v):
    return str(v or "").replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")


def ics_parse_line(line):
    m = re.match(r"([^:;]+)((?:;[^:]*)?):(.*)", line)
    if not m:
        return None, {}, ""
    params = {}
    for p in re.findall(r';([^=;]+)=("[^"]*"|[^;]*)', m.group(2)):
        params[p[0].upper()] = p[1].strip('"')
    return m.group(1).upper(), params, m.group(3)


def ics_time(v, params):
    """-> (iso_local_string, allday). Converts UTC/TZID to the local zone."""
    v = v.strip()
    if params.get("VALUE") == "DATE" or re.fullmatch(r"\d{8}", v):
        return f"{v[0:4]}-{v[4:6]}-{v[6:8]}", True
    m = re.fullmatch(r"(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)", v)
    if not m:
        return v, False
    d = dt.datetime(*map(int, m.groups()[:6]))
    if m.group(7) == "Z":
        d = d.replace(tzinfo=dt.timezone.utc).astimezone()
    elif params.get("TZID"):
        try:
            d = d.replace(tzinfo=ZoneInfo(params["TZID"])).astimezone()
        except Exception:  # noqa: BLE001
            pass
    return d.strftime("%Y-%m-%dT%H:%M"), False


def ics_components(text, kind):
    out, cur, depth = [], None, 0
    for line in ics_unfold(text):
        if line.upper() == f"BEGIN:{kind}":
            cur, depth = [], 1; continue
        if cur is not None:
            if line.upper().startswith("BEGIN:"):
                depth += 1
            if line.upper().startswith("END:"):
                depth -= 1
                if depth == 0:
                    out.append(cur); cur = None; continue
            if depth == 1:
                cur.append(line)
            elif line.upper().startswith("TRIGGER") and depth == 2:
                cur.append("X-ALARM-" + line)
    return out


def _trigger_minutes(v):
    m = re.fullmatch(r"(-?)P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?", v.strip())
    if not m:
        return -1
    w, d_, h, mi = (int(x or 0) for x in m.groups()[1:5])
    return w * 10080 + d_ * 1440 + h * 60 + mi


def parse_vevents(text):
    evs = []
    for comp in ics_components(text, "VEVENT"):
        e = {"uid": "", "title": "", "location": "", "description": "", "start": "", "end": "", "allday": 0, "rrule": "", "reminder": -1, "status": ""}
        for line in comp:
            name, params, val = ics_parse_line(line)
            if name == "UID":
                e["uid"] = val
            elif name == "SUMMARY":
                e["title"] = ics_unescape(val)
            elif name == "LOCATION":
                e["location"] = ics_unescape(val)
            elif name == "DESCRIPTION":
                e["description"] = ics_unescape(val)
            elif name == "DTSTART":
                e["start"], ad = ics_time(val, params); e["allday"] = int(ad)
            elif name == "DTEND":
                e["end"], _ = ics_time(val, params)
            elif name == "DURATION" and not e["end"]:
                e["_dur"] = val
            elif name == "RRULE":
                e["rrule"] = val
            elif name == "STATUS":
                e["status"] = val
            elif name == "X-ALARM-TRIGGER":
                e["reminder"] = _trigger_minutes(val)
        if e.get("_dur") and e["start"]:
            mins = _trigger_minutes(e.pop("_dur"))
            fmt = "%Y-%m-%d" if e["allday"] else "%Y-%m-%dT%H:%M"
            e["end"] = (dt.datetime.strptime(e["start"], fmt) + dt.timedelta(minutes=max(mins, 0))).strftime(fmt)
        e.pop("_dur", None)
        if e["allday"] and e["end"]:  # DTEND for all-day is exclusive in iCalendar; store inclusive
            try:
                e["end"] = (dt.date.fromisoformat(e["end"]) - dt.timedelta(days=1)).isoformat()
            except ValueError:
                pass
        if not e["end"]:
            e["end"] = e["start"]
        e["uid"] = e["uid"] or str(uuid.uuid4())
        if e["start"]:
            evs.append(e)
    return evs


def parse_vtodos(text):
    out = []
    for comp in ics_components(text, "VTODO"):
        t = {"uid": "", "title": "", "notes": "", "due": "", "start": "", "priority": 0, "status": "needs-action", "percent": 0, "category": ""}
        for line in comp:
            name, params, val = ics_parse_line(line)
            if name == "UID":
                t["uid"] = val
            elif name == "SUMMARY":
                t["title"] = ics_unescape(val)
            elif name == "DESCRIPTION":
                t["notes"] = ics_unescape(val)
            elif name == "DUE":
                t["due"] = ics_time(val, params)[0]
            elif name == "DTSTART":
                t["start"] = ics_time(val, params)[0]
            elif name == "PRIORITY":
                p = int(val or 0); t["priority"] = 0 if p == 0 else (3 if p <= 4 else 2 if p == 5 else 1)
            elif name == "STATUS":
                t["status"] = val.lower()
            elif name == "PERCENT-COMPLETE":
                t["percent"] = int(val or 0)
            elif name == "CATEGORIES":
                t["category"] = ics_unescape(val)
        t["uid"] = t["uid"] or str(uuid.uuid4())
        out.append(t)
    return out


def parse_vjournals(text):
    out = []
    for comp in ics_components(text, "VJOURNAL"):
        n = {"uid": "", "title": "", "body": ""}
        for line in comp:
            name, params, val = ics_parse_line(line)
            if name == "UID":
                n["uid"] = val
            elif name == "SUMMARY":
                n["title"] = ics_unescape(val)
            elif name == "DESCRIPTION":
                n["body"] = ics_unescape(val)
        out.append(n)
    return out


def _ics_dt(v, allday, end=False):
    if allday:
        d = dt.date.fromisoformat(v[:10])
        if end:
            d += dt.timedelta(days=1)
        return f";VALUE=DATE:{d.strftime('%Y%m%d')}"
    d = dt.datetime.strptime(v[:16], "%Y-%m-%dT%H:%M").astimezone().astimezone(dt.timezone.utc)
    return ":" + d.strftime("%Y%m%dT%H%M%SZ")


def ics_fold(line):
    out, b = [], line.encode()
    while len(b) > 75:
        cut = 75
        while cut > 0 and (b[cut] & 0xC0) == 0x80:
            cut -= 1
        out.append(b[:cut].decode()); b = b" " + b[cut:]
    out.append(b.decode())
    return "\r\n".join(out)


def vevent_ics(e):
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    L = ["BEGIN:VEVENT", f"UID:{e['uid']}", f"DTSTAMP:{stamp}", "DTSTART" + _ics_dt(e["start"], e["allday"]),
         "DTEND" + _ics_dt(e["end"] or e["start"], e["allday"], end=True), f"SUMMARY:{ics_escape(e['title'])}"]
    if e.get("location"):
        L.append(f"LOCATION:{ics_escape(e['location'])}")
    if e.get("description"):
        L.append(f"DESCRIPTION:{ics_escape(e['description'])}")
    if e.get("rrule"):
        L.append(f"RRULE:{e['rrule']}")
    if int(e.get("reminder", -1)) >= 0:
        L += ["BEGIN:VALARM", "ACTION:DISPLAY", f"DESCRIPTION:{ics_escape(e['title'])}", f"TRIGGER:-PT{int(e['reminder'])}M", "END:VALARM"]
    L.append("END:VEVENT")
    return L


def vtodo_ics(t):
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    pr = {0: 0, 1: 9, 2: 5, 3: 1}.get(int(t.get("priority") or 0), 0)
    L = ["BEGIN:VTODO", f"UID:{t['uid']}", f"DTSTAMP:{stamp}", f"SUMMARY:{ics_escape(t['title'])}", f"STATUS:{(t.get('status') or 'needs-action').upper()}",
         f"PRIORITY:{pr}", f"PERCENT-COMPLETE:{int(t.get('percent') or 0)}"]
    if t.get("due"):
        L.append("DUE" + _ics_dt(t["due"], len(t["due"]) == 10))
    if t.get("notes"):
        L.append(f"DESCRIPTION:{ics_escape(t['notes'])}")
    if t.get("category"):
        L.append(f"CATEGORIES:{ics_escape(t['category'])}")
    L.append("END:VTODO")
    return L


def ics_wrap(lines):
    return "\r\n".join(ics_fold(x) for x in ["BEGIN:VCALENDAR", "VERSION:2.0", f"PRODID:-//Gustavo Salazar//{APP_NAME} {VERSION}//EN", "CALSCALE:GREGORIAN"] + lines + ["END:VCALENDAR"]) + "\r\n"


def parse_vcards(text):
    out = []
    for block in re.findall(r"(?is)BEGIN:VCARD(.*?)END:VCARD", text):
        card = {"uid": "", "name": "", "first": "", "last": "", "emails": [], "phone": [], "org": "", "title": "", "address": "", "birthday": "", "notes": ""}
        for line in ics_unfold(block):
            name, params, val = ics_parse_line(line)
            if not name:
                continue
            name = name.split(".")[-1]
            val = ics_unescape(val)
            if name == "FN":
                card["name"] = val
            elif name == "N":
                parts = (val.split(";") + [""] * 2)
                card["last"], card["first"] = parts[0], parts[1]
            elif name == "EMAIL":
                card["emails"].append(val.strip().lower())
            elif name == "TEL":
                card["phone"].append(val.strip())
            elif name == "ORG":
                card["org"] = val.replace(";", " ").strip()
            elif name == "TITLE":
                card["title"] = val
            elif name == "ADR":
                card["address"] = ", ".join(x for x in val.split(";") if x.strip())
            elif name == "BDAY":
                card["birthday"] = val[:10]
            elif name == "NOTE":
                card["notes"] = val
            elif name == "UID":
                card["uid"] = val
        card["name"] = card["name"] or f'{card["first"]} {card["last"]}'.strip() or (card["emails"][0] if card["emails"] else "")
        card["uid"] = card["uid"] or str(uuid.uuid4())
        if card["name"] or card["emails"]:
            out.append(card)
    return out


def vcard_of(r):
    em = [r["email"]] + [x for x in (r["emails"] or "").split(",") if x and x != r["email"]]
    L = ["BEGIN:VCARD", "VERSION:3.0", f"UID:{r['uid']}", f"FN:{ics_escape(r['name'])}", f"N:{ics_escape(r['last'] or '')};{ics_escape(r['first'] or '')};;;"]
    L += [f"EMAIL;TYPE=INTERNET:{e}" for e in em if e]
    L += [f"TEL:{p.strip()}" for p in (r["phone"] or "").split(",") if p.strip()]
    for k, tag in (("org", "ORG"), ("title", "TITLE"), ("notes", "NOTE"), ("birthday", "BDAY")):
        if r[k]:
            L.append(f"{tag}:{ics_escape(r[k])}")
    if r["address"]:
        L.append(f"ADR:;;{ics_escape(r['address'])};;;;")
    L.append("END:VCARD")
    return "\r\n".join(ics_fold(x) for x in L) + "\r\n"


def save_contact(c, card, book_id, merge=True):
    emails = [e for e in card.get("emails") or [] if e]
    if merge and emails:
        ex = c.execute("SELECT id FROM contacts WHERE email=?", (emails[0],)).fetchone()
        if ex:
            return ex["id"], False
    phone = ",".join(card["phone"]) if isinstance(card.get("phone"), list) else (card.get("phone") or "")
    cur = c.execute("""INSERT INTO contacts(book_id,uid,name,first,last,email,emails,phone,org,title,address,birthday,notes,updated)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (book_id, card.get("uid") or str(uuid.uuid4()), card.get("name", ""), card.get("first", ""),
                                                card.get("last", ""), emails[0] if emails else "", ",".join(emails[1:]), phone, card.get("org", ""),
                                                card.get("title", ""), card.get("address", ""), card.get("birthday", ""), card.get("notes", ""), now()))
    return cur.lastrowid, True


# ============================================================ CalDAV (RFC 4791, basic)
def dav_request(url, method, user, pw, body=None, headers=None):
    h = {"Content-Type": "application/xml; charset=utf-8", "User-Agent": f"{APP_NAME}/{VERSION}"}
    h.update(headers or {})
    if user:
        h["Authorization"] = "Basic " + base64.b64encode(f"{user}:{pw or ''}".encode()).decode()
    req = urllib.request.Request(url, data=body.encode() if isinstance(body, str) else body, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            return r.status, r.read().decode("utf-8", "replace"), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace"), dict(e.headers or {})


def caldav_sync(cal_id):
    c = db()
    cal = c.execute("SELECT * FROM calendars WHERE id=?", (cal_id,)).fetchone()
    try:
        if not cal or cal["kind"] != "caldav":
            return 0
        pw = SECRETS.get(f"caldav:{cal_id}")
        body = """<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
<d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"/></c:comp-filter></c:filter></c:calendar-query>"""
        st, txt, _ = dav_request(cal["url"], "REPORT", cal["user"], pw, body, {"Depth": "1"})
        if st not in (200, 207):
            raise RuntimeError(f"CalDAV REPORT returned HTTP {st}")
        base = urllib.parse.urlsplit(cal["url"])
        seen_uids = set()
        for resp in re.findall(r"(?is)<[a-z0-9]*:?response\b.*?</[a-z0-9]*:?response>", txt):
            href = html.unescape((re.findall(r"(?is)<[a-z0-9]*:?href>(.*?)</", resp) or [""])[0].strip())
            etag = html.unescape((re.findall(r"(?is)<[a-z0-9]*:?getetag>(.*?)</", resp) or [""])[0].strip())
            data = html.unescape((re.findall(r"(?is)<[a-z0-9]*:?calendar-data[^>]*>(.*?)</", resp) or [""])[0])
            if data.startswith("<![CDATA["):
                data = data[9:-3]
            full = urllib.parse.urljoin(f"{base.scheme}://{base.netloc}", href)
            for e in parse_vevents(data):
                seen_uids.add(e["uid"])
                ex = c.execute("SELECT id FROM events WHERE calendar_id=? AND uid=?", (cal_id, e["uid"])).fetchone()
                vals = (e["title"], e["location"], e["description"], e["start"], e["end"], e["allday"], e["rrule"], e["reminder"], e["status"], full, etag, now())
                if ex:
                    c.execute("UPDATE events SET title=?,location=?,description=?,start=?,end=?,allday=?,rrule=?,reminder=?,status=?,href=?,etag=?,updated=? WHERE id=?", vals + (ex["id"],))
                else:
                    c.execute("INSERT INTO events(title,location,description,start,end,allday,rrule,reminder,status,href,etag,updated,calendar_id,uid) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)", vals + (cal_id, e["uid"]))
                break  # one master VEVENT per resource (exceptions/overrides are not split out in this version)
        for r in rows(c.execute("SELECT id,uid FROM events WHERE calendar_id=?", (cal_id,))):
            if r["uid"] not in seen_uids:
                c.execute("DELETE FROM events WHERE id=?", (r["id"],))
        c.execute("UPDATE calendars SET last_sync=?, last_error=NULL WHERE id=?", (now(), cal_id))
        c.commit()
        return len(seen_uids)
    except Exception as e:  # noqa: BLE001
        c.execute("UPDATE calendars SET last_error=? WHERE id=?", (str(e)[:400], cal_id)); c.commit()
        raise
    finally:
        c.close()


def caldav_put(c, ev):
    cal = c.execute("SELECT * FROM calendars WHERE id=?", (ev["calendar_id"],)).fetchone()
    if not cal or cal["kind"] != "caldav":
        return
    href = ev.get("href") or (cal["url"].rstrip("/") + "/" + urllib.parse.quote(ev["uid"]) + ".ics")
    hdr = {"Content-Type": "text/calendar; charset=utf-8"}
    if ev.get("etag"):
        hdr["If-Match"] = ev["etag"]
    st, txt, h = dav_request(href, "PUT", cal["user"], SECRETS.get(f"caldav:{cal['id']}"), ics_wrap(vevent_ics(ev)), hdr)
    if st not in (200, 201, 204):
        raise RuntimeError(f"CalDAV PUT returned HTTP {st} — the event was changed on the server; sync and try again" if st == 412 else f"CalDAV PUT returned HTTP {st}")
    c.execute("UPDATE events SET href=?, etag=? WHERE id=?", (href, h.get("ETag") or h.get("Etag") or "", ev["id"]))


def caldav_delete(c, ev):
    cal = c.execute("SELECT * FROM calendars WHERE id=?", (ev["calendar_id"],)).fetchone()
    if cal and cal["kind"] == "caldav" and ev["href"]:
        st, _, _ = dav_request(ev["href"], "DELETE", cal["user"], SECRETS.get(f"caldav:{cal['id']}"))
        if st not in (200, 204, 404):
            raise RuntimeError(f"CalDAV DELETE returned HTTP {st}")


# ============================================================ Thunderbird / Evolution import
def _home():
    return os.environ.get("MYGSMAIL_IMPORT_HOME") or os.path.expanduser("~")


def thunderbird_profiles():
    H = _home()
    roots = [os.path.join(H, ".thunderbird"), os.path.join(H, "snap", "thunderbird", "common", ".thunderbird"),
             os.path.join(H, ".var", "app", "org.mozilla.Thunderbird", ".thunderbird")]
    out = []
    for r in roots:
        if os.path.isdir(r):
            for p in sorted(os.listdir(r)):
                full = os.path.join(r, p)
                if os.path.isdir(full) and (os.path.exists(os.path.join(full, "prefs.js")) or os.path.isdir(os.path.join(full, "Mail"))):
                    out.append(full)
    return out


def _is_mbox(path):
    try:
        if os.path.getsize(path) == 0:
            return False
        with open(path, "rb") as f:
            return f.read(5) == b"From "
    except OSError:
        return False


def tb_mboxes(profile):
    out = []
    for sub in ("Mail", "ImapMail"):
        base = os.path.join(profile, sub)
        for dp, dn, fn in os.walk(base):
            for f in fn:
                if "." in f and not f.endswith(".sbd"):
                    continue
                p = os.path.join(dp, f)
                if _is_mbox(p):
                    rel = os.path.relpath(p, base).replace(".sbd" + os.sep, "/")
                    out.append({"path": p, "name": f"{sub}/{rel}"})
    return out


def parse_prefs(profile):
    prefs = {}
    try:
        with open(os.path.join(profile, "prefs.js"), encoding="utf-8", errors="replace") as f:
            for m in re.finditer(r'user_pref\("([^"]+)",\s*(.+?)\);', f.read()):
                v = m.group(2).strip()
                prefs[m.group(1)] = json.loads(v) if v.startswith('"') else (int(v) if re.fullmatch(r"-?\d+", v) else v == "true")
    except (OSError, ValueError):
        pass
    return prefs


def tb_accounts(profile):
    p = parse_prefs(profile)
    out = []
    servers = {k.split(".")[2] for k in p if k.startswith("mail.server.server")}
    smtp = {}
    for k in p:
        if k.startswith("mail.smtpserver."):
            sid = k.split(".")[2]
            smtp.setdefault(sid, {})[k.split(".", 3)[3]] = p[k]
    ident = {}
    for k in p:
        if k.startswith("mail.identity."):
            iid = k.split(".")[2]
            ident.setdefault(iid, {})[k.split(".", 3)[3]] = p[k]
    accts = {}
    for k in p:
        if re.match(r"mail\.account\.[^.]+\.(server|identities)$", k):
            a, fld = k.split(".")[2], k.split(".")[3]
            accts.setdefault(a, {})[fld] = p[k]
    for a, v in accts.items():
        sid = v.get("server")
        if not sid or sid not in servers:
            continue
        g = lambda f, d=None: p.get(f"mail.server.{sid}.{f}", d)  # noqa: E731
        if g("type") != "imap":
            continue
        idn = ident.get((v.get("identities") or "").split(",")[0], {})
        sm = smtp.get(idn.get("smtpServer", ""), {}) or (next(iter(smtp.values())) if smtp else {})
        sock = g("socketType", 3)
        out.append({"source": "Thunderbird", "name": g("name") or g("hostname"), "email": idn.get("useremail", ""),
                    "display_name": idn.get("fullName", ""), "imap_host": g("hostname", ""), "imap_port": g("port", 993 if sock == 3 else 143),
                    "imap_security": {3: "ssl", 2: "starttls"}.get(sock, "none"), "imap_user": g("userName", ""),
                    "smtp_host": sm.get("hostname", ""), "smtp_port": sm.get("port", 465 if sm.get("try_ssl") == 3 else 587),
                    "smtp_security": {3: "ssl", 2: "starttls"}.get(sm.get("try_ssl", 2), "none"), "smtp_user": sm.get("username", "")})
    return out


def tb_contacts(profile):
    cards = []
    for db_path in glob.glob(os.path.join(profile, "*.sqlite")):
        if not os.path.basename(db_path).startswith(("abook", "history")):
            continue
        try:
            con = sqlite3.connect(f"file:{db_path}?mode=ro&immutable=1", uri=True)
            props = {}
            for card, name, value in con.execute("SELECT card, name, value FROM properties"):
                props.setdefault(card, {})[name] = value
            con.close()
        except sqlite3.Error:
            continue
        for card, pr in props.items():
            if pr.get("_vCard"):
                cards += parse_vcards(pr["_vCard"]); continue
            emails = [e.lower() for e in (pr.get("PrimaryEmail"), pr.get("SecondEmail")) if e]
            name = pr.get("DisplayName") or f'{pr.get("FirstName", "")} {pr.get("LastName", "")}'.strip()
            cards.append({"uid": card, "name": name or (emails[0] if emails else ""), "first": pr.get("FirstName", ""), "last": pr.get("LastName", ""),
                          "emails": emails, "phone": [x for x in (pr.get("CellularNumber"), pr.get("WorkPhone"), pr.get("HomePhone")) if x],
                          "org": pr.get("Company", ""), "title": pr.get("JobTitle", ""), "address": "", "birthday": "", "notes": pr.get("Notes", "")})
    return cards


def tb_calendar(profile):
    p = os.path.join(profile, "calendar-data", "local.sqlite")
    evs, todos = [], []
    if not os.path.exists(p):
        return evs, todos
    try:
        con = sqlite3.connect(f"file:{p}?mode=ro&immutable=1", uri=True)
        con.row_factory = sqlite3.Row

        def t(us, tz):
            if us is None:
                return ""
            d = dt.datetime.fromtimestamp(us / 1e6, dt.timezone.utc)
            if tz == "floating":
                return d.strftime("%Y-%m-%dT%H:%M")
            return d.astimezone().strftime("%Y-%m-%dT%H:%M")
        for r in con.execute("SELECT * FROM cal_events"):
            r = dict(r)
            allday = (r.get("flags") or 0) & 8 != 0 or r.get("event_start_tz") == "floating" and (r["event_start"] or 0) % 86400000000 == 0
            s, e = t(r["event_start"], r.get("event_start_tz")), t(r["event_end"], r.get("event_end_tz"))
            if allday:
                s = s[:10]; e = (dt.date.fromisoformat(e[:10]) - dt.timedelta(days=1)).isoformat() if e else s
            evs.append({"uid": r["id"], "title": r.get("title") or "", "location": "", "description": "", "start": s, "end": e or s,
                        "allday": int(bool(allday)), "rrule": "", "reminder": -1, "status": ""})
        try:
            for r in con.execute("SELECT * FROM cal_todos"):
                r = dict(r)
                todos.append({"uid": r["id"], "title": r.get("title") or "", "notes": "", "due": t(r.get("todo_due"), r.get("todo_due_tz")),
                              "priority": 0, "status": "completed" if r.get("todo_completed") else "needs-action",
                              "percent": 100 if r.get("todo_completed") else 0, "category": ""})
        except sqlite3.Error:
            pass
        con.close()
    except sqlite3.Error as e:
        log("Thunderbird calendar read failed:", e)
    return evs, todos


def evo_paths():
    H = _home()
    return {"mail": os.path.join(H, ".local", "share", "evolution", "mail", "local"),
            "addressbook": os.path.join(H, ".local", "share", "evolution", "addressbook"),
            "calendar": os.path.join(H, ".local", "share", "evolution", "calendar"),
            "tasks": os.path.join(H, ".local", "share", "evolution", "tasks"),
            "memos": os.path.join(H, ".local", "share", "evolution", "memos"),
            "sources": os.path.join(H, ".config", "evolution", "sources")}


def evo_contacts():
    cards = []
    for p in glob.glob(os.path.join(evo_paths()["addressbook"], "*", "contacts.db")):
        try:
            con = sqlite3.connect(f"file:{p}?mode=ro&immutable=1", uri=True)
            for (tname,) in con.execute("SELECT name FROM sqlite_master WHERE type='table'"):
                cols = [r[1] for r in con.execute(f'PRAGMA table_info("{tname}")')]
                for col in cols:
                    if col.lower() == "vcard":
                        for (v,) in con.execute(f'SELECT "{col}" FROM "{tname}"'):
                            if v and "BEGIN:VCARD" in str(v):
                                cards += parse_vcards(str(v))
            con.close()
        except sqlite3.Error as e:
            log("Evolution contacts read failed:", p, e)
    return cards


def evo_ics(kind):
    texts = []
    for p in glob.glob(os.path.join(evo_paths()[kind], "*", "*.ics")):
        try:
            with open(p, encoding="utf-8", errors="replace") as f:
                texts.append(f.read())
        except OSError:
            pass
    return "\n".join(texts)


def evo_accounts():
    out, src = [], {}
    for p in glob.glob(os.path.join(evo_paths()["sources"], "*.source")):
        cp = configparser.ConfigParser(interpolation=None, strict=False)
        try:
            cp.read(p, encoding="utf-8")
        except configparser.Error:
            continue
        src[os.path.basename(p)[:-7]] = cp
    for uid, cp in src.items():
        if not cp.has_section("Mail Account") or cp.get("Mail Account", "BackendName", fallback="") not in ("imapx", "imap"):
            continue
        sec = cp.get("Security", "Method", fallback="none")
        idn = src.get(cp.get("Mail Account", "IdentityUid", fallback=""))
        tr = src.get(idn.get("Mail Submission", "TransportUid", fallback="")) if idn and idn.has_section("Mail Submission") else None
        tsec = tr.get("Security", "Method", fallback="none") if tr else "none"
        mapsec = lambda s: "ssl" if "ssl" in s else ("starttls" if "starttls" in s else "none")  # noqa: E731
        out.append({"source": "Evolution", "name": cp.get("Data Source", "DisplayName", fallback=uid),
                    "email": idn.get("Mail Identity", "Address", fallback="") if idn else "", "display_name": idn.get("Mail Identity", "Name", fallback="") if idn else "",
                    "imap_host": cp.get("Authentication", "Host", fallback=""), "imap_port": cp.getint("Authentication", "Port", fallback=993),
                    "imap_security": mapsec(sec), "imap_user": cp.get("Authentication", "User", fallback=""),
                    "smtp_host": tr.get("Authentication", "Host", fallback="") if tr else "", "smtp_port": tr.getint("Authentication", "Port", fallback=587) if tr else 587,
                    "smtp_security": mapsec(tsec), "smtp_user": tr.get("Authentication", "User", fallback="") if tr else ""})
    return out


def evo_maildirs():
    base = evo_paths()["mail"]
    out = []
    if os.path.isdir(os.path.join(base, "cur")) or os.path.isdir(os.path.join(base, "new")):
        out.append({"path": base, "name": "Inbox"})
    if os.path.isdir(base):
        for d in sorted(os.listdir(base)):
            full = os.path.join(base, d)
            if d.startswith(".") and os.path.isdir(os.path.join(full, "cur")):
                out.append({"path": full, "name": d[1:].replace(".", "/")})
    return out


def import_scan():
    items = []
    for prof in thunderbird_profiles():
        pn = os.path.basename(prof)
        for mb in tb_mboxes(prof):
            items.append({"id": f"tb-mbox:{mb['path']}", "app": "Thunderbird", "kind": "mail", "label": f"{pn} · {mb['name']}", "size": os.path.getsize(mb["path"])})
        n = len(tb_contacts(prof))
        if n:
            items.append({"id": f"tb-contacts:{prof}", "app": "Thunderbird", "kind": "contacts", "label": f"{pn} · Address books", "count": n})
        ev, td = tb_calendar(prof)
        if ev or td:
            items.append({"id": f"tb-cal:{prof}", "app": "Thunderbird", "kind": "calendar", "label": f"{pn} · Local calendar", "count": len(ev) + len(td)})
        for a in tb_accounts(prof):
            items.append({"id": "acct:" + json.dumps(a), "app": "Thunderbird", "kind": "account", "label": f"{a['name']} ({a['email']})"})
    for md in evo_maildirs():
        items.append({"id": f"evo-maildir:{md['path']}", "app": "Evolution", "kind": "mail", "label": f"On This Computer · {md['name']}"})
    n = len(evo_contacts())
    if n:
        items.append({"id": "evo-contacts:", "app": "Evolution", "kind": "contacts", "label": "Address books", "count": n})
    for kind in ("calendar", "tasks", "memos"):
        t = evo_ics(kind)
        cnt = len(parse_vevents(t)) if kind == "calendar" else len(parse_vtodos(t)) if kind == "tasks" else len(parse_vjournals(t))
        if cnt:
            items.append({"id": f"evo-{kind}:", "app": "Evolution", "kind": kind, "label": kind.capitalize(), "count": cnt})
    for a in evo_accounts():
        items.append({"id": "acct:" + json.dumps(a), "app": "Evolution", "kind": "account", "label": f"{a['name']} ({a['email']})"})
    return items


def import_folder(c, app, name):
    la = local_account(c)
    path = f"Imports/{app}/{name}"
    c.execute("INSERT OR IGNORE INTO folders(account_id,path,name,role) VALUES(?,?,?,'other')", (la["id"], path, name.split("/")[-1]))
    return c.execute("SELECT id FROM folders WHERE account_id=? AND path=?", (la["id"], path)).fetchone()["id"]


def import_mbox(c, path, app, name):
    fid = import_folder(c, app, name)
    la = local_account(c)
    n = 0
    box = mailbox.mbox(path, factory=None, create=False)
    for msg in box:
        st = msg.get("X-Mozilla-Status")
        try:
            stv = int(st, 16) if st else 0
        except ValueError:
            stv = 0
        if stv & 0x0008:  # expunged but not yet compacted
            continue
        flags = (["\\Seen"] if stv & 0x0001 else []) + (["\\Answered"] if stv & 0x0002 else []) + (["\\Flagged"] if stv & 0x0004 else [])
        if not st and "R" in (msg.get("Status") or ""):
            flags.append("\\Seen")
        raw = msg.as_bytes()
        if store_message(c, la["id"], fid, None, raw, flags, dedupe=True):
            n += 1
        if n % 200 == 0:
            c.commit()
    box.close()
    c.commit()
    return n


def import_maildir(c, path, name):
    fid = import_folder(c, "Evolution", name)
    la = local_account(c)
    n = 0
    md = mailbox.Maildir(path, factory=None, create=False)
    for key in md.iterkeys():
        msg = md[key]
        fl = msg.get_flags()
        if "T" in fl:
            continue
        flags = (["\\Seen"] if "S" in fl else []) + (["\\Flagged"] if "F" in fl else []) + (["\\Answered"] if "R" in fl else [])
        if store_message(c, la["id"], fid, None, bytes(msg), flags, dedupe=True):
            n += 1
    c.commit()
    return n


def import_events(c, evs, cal_name):
    cal = c.execute("SELECT id FROM calendars WHERE name=? AND kind='local'", (cal_name,)).fetchone()
    cid = cal["id"] if cal else c.execute("INSERT INTO calendars(name,color) VALUES(?,?)", (cal_name, "#a86d12")).lastrowid
    n = 0
    for e in evs:
        if c.execute("SELECT 1 FROM events WHERE calendar_id=? AND uid=?", (cid, e["uid"])).fetchone():
            continue
        c.execute("INSERT INTO events(calendar_id,uid,title,location,description,start,end,allday,rrule,reminder,status,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                  (cid, e["uid"], e["title"], e["location"], e["description"], e["start"], e["end"], e["allday"], e["rrule"], e["reminder"], e["status"], now()))
        n += 1
    return n


def import_tasks(c, todos, list_name="Tasks"):
    tl = c.execute("SELECT id FROM tasklists WHERE name=?", (list_name,)).fetchone()
    lid = tl["id"] if tl else c.execute("INSERT INTO tasklists(name) VALUES(?)", (list_name,)).lastrowid
    n = 0
    for t in todos:
        if c.execute("SELECT 1 FROM tasks WHERE uid=?", (t["uid"],)).fetchone():
            continue
        c.execute("INSERT INTO tasks(list_id,uid,title,notes,due,start,priority,status,percent,category,completed,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                  (lid, t["uid"], t["title"], t["notes"], t["due"], t.get("start", ""), t["priority"], t["status"], t["percent"], t["category"],
                   now() if t["status"] == "completed" else None, now(), now()))
        n += 1
    return n


def import_notes(c, items):
    n = 0
    for x in items:
        if x.get("uid") and c.execute("SELECT 1 FROM notes WHERE uid=?", (x["uid"],)).fetchone():
            continue
        c.execute("INSERT INTO notes(uid,title,body,created,updated) VALUES(?,?,?,?,?)", (x.get("uid") or str(uuid.uuid4()), x["title"] or "Memo", x["body"], now(), now()))
        n += 1
    return n


def account_from_import(c, a):
    if c.execute("SELECT 1 FROM accounts WHERE email=? AND imap_host=?", (a["email"], a["imap_host"])).fetchone():
        return 0
    c.execute("""INSERT INTO accounts(kind,name,email,display_name,imap_host,imap_port,imap_security,imap_user,smtp_host,smtp_port,smtp_security,smtp_user,enabled)
        VALUES('imap',?,?,?,?,?,?,?,?,?,?,?,0)""", (a["name"], a["email"], a["display_name"], a["imap_host"], a["imap_port"], a["imap_security"],
                                                     a["imap_user"], a["smtp_host"], a["smtp_port"], a["smtp_security"], a["smtp_user"]))
    return 1


def import_run(ids):
    c = db()
    report = []
    book = c.execute("SELECT id FROM books WHERE kind='local' ORDER BY id").fetchone()["id"]
    for item in ids:
        kind, _, arg = item.partition(":")
        try:
            if kind == "tb-mbox":
                prof = next((p for p in thunderbird_profiles() if arg.startswith(p)), "")
                name = os.path.relpath(arg, prof).replace(".sbd" + os.sep, "/") if prof else os.path.basename(arg)
                report.append(f"Thunderbird {name}: {import_mbox(c, arg, 'Thunderbird', name)} messages")
            elif kind == "tb-contacts":
                n = sum(1 for card in tb_contacts(arg) if save_contact(c, card, book)[1])
                report.append(f"Thunderbird contacts: {n} added")
            elif kind == "tb-cal":
                ev, td = tb_calendar(arg)
                report.append(f"Thunderbird calendar: {import_events(c, ev, 'Thunderbird')} events, {import_tasks(c, td)} tasks")
            elif kind == "evo-maildir":
                nm = next((m["name"] for m in evo_maildirs() if m["path"] == arg), os.path.basename(arg))
                report.append(f"Evolution {nm}: {import_maildir(c, arg, nm)} messages")
            elif kind == "evo-contacts":
                n = sum(1 for card in evo_contacts() if save_contact(c, card, book)[1])
                report.append(f"Evolution contacts: {n} added")
            elif kind == "evo-calendar":
                report.append(f"Evolution calendar: {import_events(c, parse_vevents(evo_ics('calendar')), 'Evolution')} events")
            elif kind == "evo-tasks":
                report.append(f"Evolution tasks: {import_tasks(c, parse_vtodos(evo_ics('tasks')))} tasks")
            elif kind == "evo-memos":
                report.append(f"Evolution memos: {import_notes(c, parse_vjournals(evo_ics('memos')))} notes")
            elif kind == "acct":
                a = json.loads(arg)
                report.append(f"Account {a['name']}: " + ("added (disabled until you enter its password)" if account_from_import(c, a) else "already exists"))
        except Exception as e:  # noqa: BLE001
            report.append(f"{item[:80]}: failed — {e}")
        c.commit()
    c.close()
    return report


def import_upload(name, data):
    c = db()
    low = name.lower()
    book = c.execute("SELECT id FROM books WHERE kind='local' ORDER BY id").fetchone()["id"]
    try:
        if low.endswith(".eml"):
            fid = import_folder(c, "Files", "Imported")
            n = 1 if store_message(c, local_account(c)["id"], fid, None, data, ["\\Seen"], dedupe=True) else 0
            msg = f"{n} message"
        elif low.endswith(".vcf"):
            n = sum(1 for card in parse_vcards(data.decode("utf-8", "replace")) if save_contact(c, card, book)[1])
            msg = f"{n} contacts"
        elif low.endswith((".ics", ".ical")):
            t = data.decode("utf-8", "replace")
            msg = f"{import_events(c, parse_vevents(t), 'Imported')} events, {import_tasks(c, parse_vtodos(t))} tasks, {import_notes(c, parse_vjournals(t))} memos"
        else:  # mbox
            p = os.path.join(HOME, f"upload-{secrets.token_hex(4)}.mbox")
            with open(p, "wb") as f:
                f.write(data)
            try:
                if not _is_mbox(p):
                    raise ValueError("Unrecognised file. Use .mbox, .eml, .vcf or .ics")
                msg = f"{import_mbox(c, p, 'Files', os.path.splitext(os.path.basename(name))[0])} messages"
            finally:
                os.remove(p)
        c.commit()
        return msg
    finally:
        c.close()


# ============================================================ subscriptions / unsubscribe (RFC 2369, RFC 8058)
def unsub_targets(header):
    """List-Unsubscribe value -> {'https': url|None, 'http': url|None, 'mailto': uri|None}."""
    out = {"https": None, "http": None, "mailto": None}
    for u in re.findall(r"<\s*([^>]+?)\s*>", header or ""):
        low = u.lower()
        for k in ("https", "http", "mailto"):
            if low.startswith(k + ":") and not out[k]:
                out[k] = u
    return out


def unsub_method(sub):
    t = unsub_targets(sub["unsub"])
    if t["https"] and sub["post"]:
        return "one-click"   # RFC 8058: HTTPS POST, no page visit
    if t["mailto"]:
        return "email"
    if t["https"] or t["http"]:
        return "link"        # needs a browser visit; never automatic
    return "none"


def sub_key(d):
    return ("list:" + d["list_id"]) if d.get("list_id") else ("from:" + (d.get("from_addr") or "").lower())


def upsert_subscription(c, account_id, d):
    t = now()
    c.execute("""INSERT INTO subscriptions(key,name,from_addr,list_id,account_id,unsub,post,count,first_seen,last_seen,updated)
        VALUES(?,?,?,?,?,?,?,1,?,?,?) ON CONFLICT(key) DO UPDATE SET name=excluded.name, from_addr=excluded.from_addr,
        account_id=excluded.account_id, unsub=excluded.unsub, post=excluded.post, count=count+1,
        last_seen=MAX(last_seen, excluded.last_seen)""",
              (sub_key(d), d.get("from_name") or d.get("from_addr"), d.get("from_addr"), d.get("list_id") or "", account_id,
               d["list_unsubscribe"], int(d.get("list_post") or 0), d.get("date") or t, d.get("date") or t, t))


def backfill_lists(c, limit=5000):
    """Analyse List-Unsubscribe / spam headers of messages stored before these columns existed."""
    todo = [r[0] for r in c.execute("SELECT id FROM messages WHERE list_unsub IS NULL LIMIT ?", (limit,))]
    parser = email.parser.BytesHeaderParser(policy=POLICY)
    for mid in todo:
        r = c.execute("SELECT data FROM raw WHERE message_id=?", (mid,)).fetchone()
        if not r:
            c.execute("UPDATE messages SET list_unsub='', list_id='', spam_hdr='' WHERE id=?", (mid,)); continue
        h = parser.parsebytes(bytes(r["data"]))
        lu = safe_hdr(h, "List-Unsubscribe").replace("\r", "").replace("\n", " ")
        lid = safe_hdr(h, "List-Id")
        d = {"list_unsubscribe": lu, "list_id": ((re.findall(r"<([^>]+)>", lid) or [lid.strip()])[0])[:200].lower(),
             "list_post": int("one-click" in safe_hdr(h, "List-Unsubscribe-Post").lower()),
             "spam_hdr": " | ".join(f"{x}: {safe_hdr(h, x)}" for x in ("X-Spam-Flag", "X-Spam-Status", "X-Spam-Score", "Authentication-Results") if safe_hdr(h, x))[:2000]}
        m = c.execute("SELECT * FROM messages WHERE id=?", (mid,)).fetchone()
        c.execute("UPDATE messages SET list_id=?, list_unsub=?, list_post=?, spam_hdr=? WHERE id=?", (d["list_id"], lu, d["list_post"], d["spam_hdr"], mid))
        if lu:
            upsert_subscription(c, m["account_id"], {**d, "from_name": m["from_name"], "from_addr": m["from_addr"], "date": m["date"]})
    c.commit()
    return len(todo)


def do_unsubscribe(c, key, purge=False):
    """Unsubscribe one list. Returns {'status': done|manual|failed, 'method', 'detail', 'url'?}."""
    sub = c.execute("SELECT * FROM subscriptions WHERE key=?", (key,)).fetchone()
    if not sub:
        raise ValueError("Subscription not found")
    meth, tg, res = unsub_method(sub), unsub_targets(sub["unsub"]), {}
    try:
        if meth == "one-click":
            req = urllib.request.Request(tg["https"], data=b"List-Unsubscribe=One-Click", method="POST",
                                         headers={"Content-Type": "application/x-www-form-urlencoded", "User-Agent": f"{APP_NAME}/{VERSION}"})
            with urllib.request.urlopen(req, timeout=25, context=tls_context(urllib.parse.urlsplit(tg["https"]).hostname)) as r:
                res = {"status": "done", "detail": f"HTTPS POST → HTTP {r.status}"}
        elif meth == "email":
            u = urllib.parse.urlsplit(tg["mailto"])
            qs = urllib.parse.parse_qs(u.query)
            acc = c.execute("SELECT * FROM accounts WHERE id=? AND kind='imap'", (sub["account_id"],)).fetchone() or \
                c.execute("SELECT * FROM accounts WHERE kind='imap' AND enabled=1 ORDER BY ord LIMIT 1").fetchone()
            if not acc:
                raise RuntimeError("No mail account to send the unsubscribe e-mail from")
            m = EmailMessage()
            m["From"] = email.utils.formataddr((acc["display_name"] or "", acc["email"]))
            m["To"] = urllib.parse.unquote(u.path)
            m["Subject"] = (qs.get("subject") or ["unsubscribe"])[0]
            m["Date"] = email.utils.formatdate(localtime=True)
            m["Message-ID"] = email.utils.make_msgid(domain=acc["email"].split("@")[-1])
            m.set_content((qs.get("body") or ["unsubscribe"])[0])
            smtp_send(acc, m, [urllib.parse.unquote(u.path)])
            res = {"status": "done", "detail": f"e-mail sent to {urllib.parse.unquote(u.path)} from {acc['email']}"}
        elif meth == "link":
            res = {"status": "manual", "detail": "this sender only offers a web page; open it to finish", "url": tg["https"] or tg["http"]}
        else:
            res = {"status": "failed", "detail": "no usable unsubscribe address"}
    except Exception as e:  # noqa: BLE001
        res = {"status": "failed", "detail": str(e)[:300]}
    res["method"] = meth
    c.execute("UPDATE subscriptions SET status=?, method=?, detail=?, updated=? WHERE key=?", (res["status"], meth, res["detail"], now(), key))
    if purge and res["status"] in ("done", "manual"):
        res.update(purge_similar(c, sub))
    c.commit()
    log("unsubscribe", key, res["status"], res.get("detail"))
    return res


# Shared mailbox providers: deleting "everything from gmail.com" would hit real people, so these stay sender-only.
SHARED_DOMAINS = {"gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "icloud.com",
                  "me.com", "mac.com", "aol.com", "gmx.com", "gmx.net", "gmx.de", "mail.com", "proton.me", "protonmail.com", "pm.me", "zoho.com",
                  "yandex.com", "yandex.ru", "fastmail.com", "tutanota.com", "tuta.io", "hey.com", "comcast.net", "att.net", "verizon.net",
                  "sbcglobal.net", "bellsouth.net", "cox.net", "charter.net", "earthlink.net", "qq.com", "163.com", "naver.com", "web.de",
                  "orange.fr", "hotmail.es", "yahoo.es", "outlook.es", "prodigy.net.mx"}
SECOND_LEVEL = {"co", "com", "net", "org", "gov", "gob", "edu", "ac", "mil"}


def base_domain(addr):
    """Approximate registrable domain (no public-suffix list): news.shop.example -> shop.example, mail.tienda.com.mx -> tienda.com.mx."""
    dom = (addr or "").rsplit("@", 1)[-1].lower().strip(".")
    parts = dom.split(".")
    if len(parts) >= 3 and len(parts[-1]) == 2 and parts[-2] in SECOND_LEVEL:
        return ".".join(parts[-3:])
    return ".".join(parts[-2:]) if len(parts) >= 2 else dom


def purge_scope(c, sub):
    """Which messages 'similar' means for this subscription: the whole sender domain, or only the sender when that is unsafe."""
    addr = (sub["from_addr"] or "").lower()
    dom = base_domain(addr)
    mine = {base_domain(r[0]) for r in c.execute("SELECT email FROM accounts WHERE email<>''")}
    contact_doms = {base_domain(r[0]) for r in c.execute("""SELECT email FROM contacts WHERE email<>''
        AND book_id NOT IN (SELECT id FROM books WHERE kind='collected')""")}
    if not dom or "." not in dom:
        return {"scope": "sender", "domain": "", "why": "no domain"}
    if dom in SHARED_DOMAINS:
        return {"scope": "sender", "domain": dom, "why": f"{dom} is a shared mail provider"}
    if dom in mine:
        return {"scope": "sender", "domain": dom, "why": f"{dom} is your own domain"}
    if dom in contact_doms:
        return {"scope": "sender", "domain": dom, "why": f"you have contacts at {dom}"}
    return {"scope": "domain", "domain": dom, "why": ""}


def purge_similar(c, sub):
    """Move this list's mail and all similar mail (same sender, or same sender domain when safe) to Trash; add a rule for future mail.
    Never touches Sent/Drafts/Outbox/Trash, starred messages, or mail from people in your address books."""
    sc = purge_scope(c, sub)
    addr = (sub["from_addr"] or "").lower()
    where, args = ["m.from_addr=?"], [addr]
    if sub["list_id"]:
        where.append("m.list_id=?"); args.append(sub["list_id"])
    if sc["scope"] == "domain":
        where.append("(m.from_addr LIKE ? OR m.from_addr LIKE ?)"); args += [f"%@{sc['domain']}", f"%.{sc['domain']}"]
    ids = [r[0] for r in c.execute(f"""SELECT m.id FROM messages m JOIN folders f ON f.id=m.folder_id
        WHERE ({' OR '.join(where)}) AND f.role NOT IN ('trash','sent','drafts','outbox') AND m.flagged=0
        AND m.from_addr NOT IN (SELECT email FROM contacts WHERE email<>'' AND book_id NOT IN (SELECT id FROM books WHERE kind='collected'))""", args)]
    moved = delete_messages(c, ids) if ids else 0
    if sc["scope"] == "domain":
        name, cond = f"Unsubscribed: *@{sc['domain']}", {"field": "from", "op": "regex", "value": r"@([a-z0-9-]+\.)*" + re.escape(sc["domain"]) + r">"}
    else:
        name, cond = f"Unsubscribed: {addr}", {"field": "from", "op": "contains", "value": addr}
    if addr and not c.execute("SELECT 1 FROM filters WHERE name=?", (name,)).fetchone():
        c.execute("INSERT INTO filters(name,match,conditions,actions,stop,ord) VALUES(?,?,?,?,1,0)",
                  (name, "all", json.dumps([cond]), json.dumps([{"type": "delete"}])))
    return {"moved_to_trash": moved, "scope": sc["scope"], "domain": sc["domain"], "scope_note": sc["why"]}


def auto_unsubscribe(c, ids):
    """Automatic mode: only RFC 8058 one-click or mailto, never for spam/junk, never for kept lists, once per list."""
    thr = int(get_settings(c).get("spam_threshold", 5))
    ctx = spam_context(c)
    for mid in ids:
        m = c.execute("""SELECT m.*, f.role FROM messages m JOIN folders f ON f.id=m.folder_id WHERE m.id=?""", (mid,)).fetchone()
        if not m or not m["list_unsub"] or m["junk"] or m["role"] != "inbox":
            continue
        sub = c.execute("SELECT * FROM subscriptions WHERE key=?", (sub_key(dict(m)),)).fetchone()
        if not sub or sub["status"] or unsub_method(sub) not in ("one-click", "email"):
            continue
        if spam_score(c, m, ctx)[0] >= thr:  # unsubscribing from spam confirms your address is live
            continue
        do_unsubscribe(c, sub["key"], purge=get_settings(c).get("unsub_purge", 1) == 1)


# ============================================================ spam cleaner (rule-based score, not a trained classifier)
SPAM_WORDS = ["you won", "you have won", "winner", "lottery", "claim your prize", "claim your reward", "bitcoin giveaway", "crypto giveaway",
              "urgent action required", "verify your account", "account suspended", "password expires", "wire transfer", "inheritance",
              "beneficiary", "100% free", "act now", "limited time offer", "risk-free", "viagra", "casino", "work from home", "earn $",
              "gift card", "unclaimed", "final notice", "ganaste", "ganador", "premio", "lotería", "urgente", "verifique su cuenta",
              "herencia", "transferencia bancaria", "gratis", "oferta limitada"]
BAD_EXT = (".exe", ".scr", ".js", ".jse", ".vbs", ".vbe", ".bat", ".cmd", ".com", ".pif", ".msi", ".iso", ".img", ".hta", ".lnk", ".jar", ".ps1")


def spam_context(c):
    junk = {r[0] for r in c.execute("SELECT DISTINCT from_addr FROM messages WHERE junk=1 AND from_addr<>''")}
    for r in c.execute("SELECT conditions, actions FROM filters WHERE enabled=1"):
        if '"junk"' in r["actions"]:
            for cond in json.loads(r["conditions"] or "[]"):
                if cond.get("field") == "from" and "@" in str(cond.get("value", "")):
                    junk.add(cond["value"].lower())
    known = {r[0] for r in c.execute("SELECT email FROM contacts WHERE email<>''")}
    for r in c.execute("SELECT to_addrs FROM messages m JOIN folders f ON f.id=m.folder_id WHERE f.role='sent'"):
        known |= {x["email"].lower() for x in json.loads(r[0] or "[]")}
    mine = {r[0].lower() for r in c.execute("SELECT email FROM accounts WHERE email<>''")}
    return {"junk": junk, "known": known - mine, "mine": mine}


def spam_score(c, m, ctx):
    score, why = 0, []

    def add(n, reason):
        nonlocal score
        score += n; why.append(f"{'+' if n > 0 else ''}{n} {reason}")
    addr = (m["from_addr"] or "").lower()
    hdr = (m["spam_hdr"] or "").lower() if "spam_hdr" in m.keys() else ""
    if addr in ctx["junk"]:
        add(8, "sender previously marked junk")
    if addr in ctx["known"] or addr in ctx["mine"]:
        add(-6, "known contact / you wrote to them")
    if "x-spam-flag: yes" in hdr or re.search(r"x-spam-status: yes", hdr):
        add(6, "server spam filter flagged it")
    for k, n in (("dmarc=fail", 4), ("spf=fail", 2), ("dkim=fail", 2)):
        if k in hdr:
            add(n, k.upper().replace("=", " "))
    subj = m["subject"] or ""
    letters = [ch for ch in subj if ch.isalpha()]
    if len(letters) > 10 and sum(ch.isupper() for ch in letters) / len(letters) > 0.8:
        add(2, "subject in capitals")
    if subj.count("!") >= 3:
        add(1, "many exclamation marks")
    low_s = subj.lower()
    hits = [w for w in SPAM_WORDS if w in low_s]
    if hits:
        add(min(6, 3 * len(hits)), "subject: " + ", ".join(hits[:3]))
    body = (c.execute("SELECT body FROM msg_fts WHERE rowid=?", (m["id"],)).fetchone() or {"body": ""})["body"] or ""
    bh = [w for w in SPAM_WORDS if w in body[:20000].lower()]
    if bh:
        add(min(4, 2 * len(bh)), "body: " + ", ".join(bh[:3]))
    name = (m["from_name"] or "").lower()
    em = re.search(r"[\w.+-]+@([\w-]+\.[\w.-]+)", name)
    if em and addr and not addr.endswith(em.group(1)):
        add(2, "display name shows a different address")
    if m["has_att"]:
        r = c.execute("SELECT data FROM raw WHERE message_id=?", (m["id"],)).fetchone()
        if r:
            for part in email.message_from_bytes(bytes(r["data"]), policy=POLICY).walk():
                fn = (part.get_filename() or "").lower()
                if fn.endswith(BAD_EXT) or re.search(r"\.(pdf|doc|xls|jpg)\.[a-z0-9]{2,4}$", fn):
                    add(6, f"risky attachment {fn}"); break
    return score, why


def spam_scan(c, folder_ids, threshold):
    backfill_lists(c)
    ctx = spam_context(c)
    out = []
    q = ",".join("?" * len(folder_ids))
    for m in c.execute(f"SELECT * FROM messages WHERE folder_id IN ({q}) AND junk=0 ORDER BY date DESC LIMIT 20000", folder_ids).fetchall():
        sc, why = spam_score(c, m, ctx)
        if sc >= threshold:
            out.append({"id": m["id"], "folder_id": m["folder_id"], "account_id": m["account_id"], "subject": m["subject"], "from_name": m["from_name"],
                        "from_addr": m["from_addr"], "date": m["date"], "score": sc, "reasons": why})
    out.sort(key=lambda x: -x["score"])
    return out


# ============================================================ search
def build_search(q):
    """Parse 'from:x to:y subject:z is:unread is:starred has:attachment tag:work before:2026-01-01 after:...' + free text."""
    where, args, fts = [], [], []
    for tok in re.findall(r'(\w+:"[^"]*"|\w+:\S+|"[^"]*"|\S+)', q or ""):
        k, _, v = tok.partition(":")
        v = v.strip('"')
        k = k.lower() if v else ""
        if k == "from":
            where.append("(m.from_addr LIKE ? OR m.from_name LIKE ?)"); args += [f"%{v}%"] * 2
        elif k == "to":
            where.append("(m.to_addrs LIKE ? OR m.cc_addrs LIKE ?)"); args += [f"%{v}%"] * 2
        elif k == "subject":
            where.append("m.subject LIKE ?"); args.append(f"%{v}%")
        elif k == "is":
            where.append({"unread": "m.seen=0", "read": "m.seen=1", "starred": "m.flagged=1", "flagged": "m.flagged=1", "answered": "m.answered=1"}.get(v.lower(), "1=1"))
        elif k == "has" and v.lower().startswith("att"):
            where.append("m.has_att=1")
        elif k == "tag":
            where.append("m.tags LIKE ?"); args.append(f'%"{v.lower()}"%')
        elif k in ("before", "after"):
            try:
                ts = int(dt.datetime.fromisoformat(v).timestamp())
                where.append("m.date < ?" if k == "before" else "m.date >= ?"); args.append(ts)
            except ValueError:
                pass
        else:
            word = tok.strip('"').replace('"', "")
            if word:
                fts.append('"' + word + '"*')
    if fts:
        where.append("m.id IN (SELECT rowid FROM msg_fts WHERE msg_fts MATCH ?)"); args.append(" ".join(fts))
    return where, args


# ============================================================ HTTP API
def jbody(handler):
    n = int(handler.headers.get("Content-Length") or 0)
    if n > 60 * 1024 * 1024:
        raise ValueError("Request too large (60 MB limit)")
    return json.loads(handler.rfile.read(n) or b"{}") if n else {}


class Api:
    """Each method receives (c, params) and returns JSON-able data."""

    # ---------- state
    def get_state(self, c, p):
        accs = rows(c.execute("SELECT * FROM accounts ORDER BY ord, id"))
        for a in accs:
            a["has_password"] = bool(SECRETS.get(f"imap:{a['id']}")) if a["kind"] == "imap" else False
        folders = rows(c.execute("""SELECT f.*, (SELECT COUNT(*) FROM messages m WHERE m.folder_id=f.id AND m.seen=0) unread,
            (SELECT COUNT(*) FROM messages m WHERE m.folder_id=f.id) total FROM folders f ORDER BY f.account_id, f.path"""))
        return {"app": APP_NAME, "version": VERSION, "released": RELEASED, "accounts": accs, "folders": folders,
                "tags": rows(c.execute("SELECT * FROM tags ORDER BY ord")), "settings": get_settings(c),
                "books": rows(c.execute("SELECT b.*, (SELECT COUNT(*) FROM contacts x WHERE x.book_id=b.id) n FROM books b")),
                "calendars": rows(c.execute("SELECT * FROM calendars ORDER BY id")), "tasklists": rows(c.execute("SELECT * FROM tasklists")),
                "drafts": c.execute("SELECT COUNT(*) FROM drafts").fetchone()[0], "outbox": rows(c.execute("SELECT id,error,created FROM outbox")),
                "sync": SYNC_STATE, "secret_backend": SECRETS.backend(), "home": HOME,
                "db_size": os.path.getsize(DB_PATH) if os.path.exists(DB_PATH) else 0}

    def post_settings(self, c, p):
        for k, v in (p or {}).items():
            if k in DEFAULT_SETTINGS:
                c.execute("INSERT OR REPLACE INTO settings VALUES(?,?)", (k, json.dumps(v)))
        c.commit()
        return get_settings(c)

    # ---------- accounts
    def post_account_save(self, c, p):
        fields = ["name", "email", "display_name", "imap_host", "imap_port", "imap_security", "imap_user", "smtp_host", "smtp_port",
                  "smtp_security", "smtp_user", "signature", "color", "enabled", "sync_limit", "save_sent"]
        vals = [p.get(f) for f in fields]
        if p.get("id"):
            aid = int(p["id"])
            c.execute(f"UPDATE accounts SET {','.join(f + '=?' for f in fields)} WHERE id=? AND kind='imap'", vals + [aid])
        else:
            aid = c.execute(f"INSERT INTO accounts(kind,{','.join(fields)}) VALUES('imap',{','.join('?' * len(fields))})", vals).lastrowid
        POOL.drop(aid)
        if p.get("password"):
            SECRETS.set(f"imap:{aid}", p["password"])
        if p.get("smtp_password"):
            SECRETS.set(f"smtp:{aid}", p["smtp_password"])
        c.commit()
        return {"id": aid}

    def post_account_test(self, c, p):
        acc = dict(p)
        acc.setdefault("id", 0)
        out = {}
        try:
            if p.get("password"):
                SECRETS.set("imap:test", p["password"]); acc["id"] = "test"
            elif p.get("id"):
                acc["id"] = p["id"]
            im = Imap(acc, timeout=20)
            out["imap"] = f"OK — {len(im.folders())} folders"
            im.close()
        except Exception as e:  # noqa: BLE001
            out["imap"] = f"Failed: {e}"
        try:
            ctx = tls_context(p.get("smtp_host"))
            port, sec = int(p.get("smtp_port") or 465), p.get("smtp_security") or "ssl"
            s = smtplib.SMTP_SSL(p["smtp_host"], port, context=ctx, timeout=20) if sec == "ssl" else smtplib.SMTP(p["smtp_host"], port, timeout=20)
            s.ehlo()
            if sec == "starttls":
                s.starttls(context=ctx); s.ehlo()
            pw = p.get("smtp_password") or p.get("password") or SECRETS.get(f"smtp:{p.get('id')}") or SECRETS.get(f"imap:{p.get('id')}")
            if pw and s.has_extn("auth"):
                s.login(p.get("smtp_user") or p.get("imap_user") or p.get("email"), pw)
            out["smtp"] = "OK"
            s.quit()
        except Exception as e:  # noqa: BLE001
            out["smtp"] = f"Failed: {e}"
        SECRETS.delete("imap:test")
        return out

    def post_account_delete(self, c, p):
        aid = int(p["id"])
        if c.execute("SELECT kind FROM accounts WHERE id=?", (aid,)).fetchone()["kind"] == "local":
            raise ValueError("Local Folders cannot be removed")
        ids = [r[0] for r in c.execute("SELECT id FROM messages WHERE account_id=?", (aid,))]
        delete_message_rows(c, ids)
        c.execute("DELETE FROM folders WHERE account_id=?", (aid,))
        c.execute("DELETE FROM accounts WHERE id=?", (aid,))
        SECRETS.delete(f"imap:{aid}"); SECRETS.delete(f"smtp:{aid}")
        c.commit()
        return {"ok": True}

    def post_sync(self, c, p):
        return {"started": sync_all(p.get("account"), p.get("folder"), full=bool(p.get("full")), send=p.get("send", True)), "sync": SYNC_STATE}

    def post_sync_cancel(self, c, p):
        SYNC_STATE["cancel"] = True
        return SYNC_STATE

    def get_sync(self, c, p):
        return SYNC_STATE

    # ---------- folders
    def post_folder_create(self, c, p):
        acc = c.execute("SELECT * FROM accounts WHERE id=?", (int(p["account"]),)).fetchone()
        parent = c.execute("SELECT * FROM folders WHERE id=?", (int(p["parent"]),)).fetchone() if p.get("parent") else None
        name = p["name"].strip()
        if not name or "/" in name:
            raise ValueError("Folder name cannot be empty or contain /")
        if acc["kind"] == "imap":
            with POOL.get(acc) as im:
                delim = parent["delim"] if parent else (c.execute("SELECT delim FROM folders WHERE account_id=? LIMIT 1", (acc["id"],)).fetchone() or {"delim": "/"})["delim"]
                path = (parent["path"] + delim + name) if parent else name
                typ, data = im.m.create(im.q(path))
                if typ != "OK":
                    raise RuntimeError(f"CREATE failed: {data}")
                im.m.subscribe(im.q(path))
            c.execute("INSERT OR IGNORE INTO folders(account_id,path,name,delim) VALUES(?,?,?,?)", (acc["id"], path, name, delim))
        else:
            path = (parent["path"] + "/" + name) if parent else name
            c.execute("INSERT OR IGNORE INTO folders(account_id,path,name) VALUES(?,?,?)", (acc["id"], path, name))
        c.commit()
        return {"ok": True}

    def post_folder_rename(self, c, p):
        f = c.execute("SELECT * FROM folders WHERE id=?", (int(p["id"]),)).fetchone()
        acc = c.execute("SELECT * FROM accounts WHERE id=?", (f["account_id"],)).fetchone()
        if f["role"] not in ("other", "archive"):
            raise ValueError("Special folders cannot be renamed")
        parts = f["path"].split(f["delim"] or "/")
        parts[-1] = p["name"].strip()
        newp = (f["delim"] or "/").join(parts)
        if acc["kind"] == "imap":
            with POOL.get(acc) as im:
                typ, data = im.m.rename(im.q(f["path"]), im.q(newp))
                if typ != "OK":
                    raise RuntimeError(f"RENAME failed: {data}")
        c.execute("UPDATE folders SET path=?, name=? WHERE id=?", (newp, parts[-1], f["id"]))
        c.commit()
        return {"ok": True}

    def post_folder_delete(self, c, p):
        f = c.execute("SELECT * FROM folders WHERE id=?", (int(p["id"]),)).fetchone()
        acc = c.execute("SELECT * FROM accounts WHERE id=?", (f["account_id"],)).fetchone()
        if f["role"] not in ("other",):
            raise ValueError("Special folders cannot be deleted")
        if acc["kind"] == "imap":
            with POOL.get(acc) as im:
                typ, data = im.m.delete(im.q(f["path"]))
                if typ != "OK":
                    raise RuntimeError(f"DELETE failed: {data}")
        delete_message_rows(c, [r[0] for r in c.execute("SELECT id FROM messages WHERE folder_id=?", (f["id"],))])
        c.execute("DELETE FROM folders WHERE id=?", (f["id"],))
        c.commit()
        return {"ok": True}

    def post_folders_order(self, c, p):
        for i, fid in enumerate(p.get("ids", [])):
            c.execute("UPDATE folders SET ord=? WHERE id=?", (i + 1, int(fid)))
        c.commit()
        return {"ok": True}

    def post_accounts_order(self, c, p):
        for i, aid in enumerate(p.get("ids", [])):
            c.execute("UPDATE accounts SET ord=? WHERE id=?", (i, int(aid)))
        c.commit()
        return {"ok": True}

    def post_spam_scan(self, c, p):
        if p.get("folder"):
            ids = [int(p["folder"])]
        else:
            ids = [r[0] for r in c.execute("SELECT id FROM folders WHERE role NOT IN ('junk','trash','sent','drafts','outbox') AND noselect=0")]
        thr = int(p.get("threshold") or get_settings(c).get("spam_threshold", 5))
        return {"threshold": thr, "folders": len(ids), "items": spam_scan(c, ids, thr)}

    def post_spam_clean(self, c, p):
        ids = [int(x) for x in p.get("ids", [])]
        if not ids:
            return {"n": 0}
        return self.post_junk(c, {"ids": ids, "junk": True, "no_rule": not p.get("block", True)})

    def get_subscriptions(self, c, p):
        backfill_lists(c)
        out = rows(c.execute("SELECT * FROM subscriptions ORDER BY (status<>''), last_seen DESC"))
        for s_ in out:
            s_["method_avail"] = unsub_method(s_)
            s_.update(purge_scope(c, s_))
            col, val = ("list_id", s_["list_id"]) if s_["list_id"] else ("from_addr", s_["from_addr"])
            s_["in_mailbox"] = c.execute(f"SELECT COUNT(*) FROM messages m JOIN folders f ON f.id=m.folder_id WHERE m.{col}=? AND f.role NOT IN ('trash','junk')", (val,)).fetchone()[0]
        return out

    def post_unsubscribe(self, c, p):
        keys = list(p.get("keys") or [])
        if p.get("message"):
            m = c.execute("SELECT * FROM messages WHERE id=?", (int(p["message"]),)).fetchone()
            if m is None or not m["list_unsub"]:
                raise ValueError("This message has no List-Unsubscribe header")
            if not c.execute("SELECT 1 FROM subscriptions WHERE key=?", (sub_key(dict(m)),)).fetchone():
                upsert_subscription(c, m["account_id"], {**dict(m), "list_unsubscribe": m["list_unsub"], "list_post": m["list_post"]})
            keys.append(sub_key(dict(m)))
        return {k: do_unsubscribe(c, k, purge=bool(p.get("purge", True))) for k in keys}

    def post_subscription_keep(self, c, p):
        c.execute("UPDATE subscriptions SET status=?, updated=? WHERE key=?", ("keep" if p.get("keep", True) else "", now(), p["key"]))
        c.commit()
        return {"ok": True}

    def post_folder_markread(self, c, p):
        ids = [r[0] for r in c.execute("SELECT id FROM messages WHERE folder_id=? AND seen=0", (int(p["id"]),))]
        set_flags(c, ids, seen=True)
        return {"n": len(ids)}

    def post_folder_empty(self, c, p):
        f = c.execute("SELECT * FROM folders WHERE id=?", (int(p["id"]),)).fetchone()
        if f["role"] not in ("trash", "junk"):
            raise ValueError("Only Trash and Junk can be emptied")
        ids = [r[0] for r in c.execute("SELECT id FROM messages WHERE folder_id=?", (f["id"],))]
        delete_messages(c, ids, permanent=True)
        return {"n": len(ids)}

    # ---------- messages
    def get_messages(self, c, p):
        where, args = [], []
        f = p.get("folder", "")
        if f.startswith("unified:"):
            role = f.split(":", 1)[1]
            where.append("m.folder_id IN (SELECT id FROM folders WHERE role=?)"); args.append(role)
        elif f == "starred":
            where.append("m.flagged=1")
        elif f == "unread":
            where.append("m.seen=0 AND m.folder_id IN (SELECT id FROM folders WHERE role NOT IN ('trash','junk','sent','drafts'))")
        elif f.startswith("tag:"):
            where.append("m.tags LIKE ?"); args.append(f'%"{f[4:]}"%')
        elif f:
            where.append("m.folder_id=?"); args.append(int(f))
        qf = p.get("quick", "")
        if qf == "unread":
            where.append("m.seen=0")
        elif qf == "starred":
            where.append("m.flagged=1")
        elif qf == "att":
            where.append("m.has_att=1")
        elif qf == "contact":
            where.append("m.from_addr IN (SELECT email FROM contacts)")
        w2, a2 = build_search(p.get("q", ""))
        where += w2; args += a2
        sql = " WHERE " + " AND ".join(where) if where else ""
        total = c.execute(f"SELECT COUNT(*) FROM messages m{sql}", args).fetchone()[0]
        sort = {"date": "m.date DESC", "date_asc": "m.date ASC", "from": "m.from_name COLLATE NOCASE, m.date DESC",
                "subject": "m.subject COLLATE NOCASE, m.date DESC", "size": "m.size DESC", "unread": "m.seen ASC, m.date DESC",
                "starred": "m.flagged DESC, m.date DESC"}.get(p.get("sort", "date"), "m.date DESC")
        lim, off = min(int(p.get("limit", 100)), 1000), int(p.get("offset", 0))
        res = rows(c.execute(f"""SELECT m.id,m.account_id,m.folder_id,m.subject,m.from_name,m.from_addr,m.to_addrs,m.cc_addrs,m.date,m.size,m.seen,
            m.flagged,m.answered,m.junk,m.has_att,m.tags,m.snippet,m.thread,
            (SELECT COUNT(*) FROM messages t WHERE t.thread=m.thread AND t.thread<>'') thread_n FROM messages m{sql} ORDER BY {sort} LIMIT ? OFFSET ?""", args + [lim, off]))
        return {"total": total, "items": [msg_public(r) for r in res]}

    def get_message(self, c, p):
        mid = int(p["id"])
        return self._message(c, mid)

    def _message(self, c, mid):
        r = c.execute("SELECT * FROM messages WHERE id=?", (mid,)).fetchone()
        if not r:
            raise ValueError("Message not found")
        raw = ensure_body(c, mid) or b""
        d = parse_message(raw) if raw else {"text": "(message body not available offline)", "html": "", "attachments": [], "reply_to": [], "list_unsubscribe": ""}
        h = d.get("html") or ""
        if h:
            h = sanitize_html(h)
            msg = email.message_from_bytes(raw, policy=POLICY)
            for part in msg.walk():
                cid = (part.get("Content-ID") or "").strip("<> ")
                if cid and part.get_content_maintype() == "image":
                    data = part.get_payload(decode=True) or b""
                    if len(data) <= 3 * 1024 * 1024:
                        h = h.replace(f"cid:{cid}", f"data:{part.get_content_type()};base64,{base64.b64encode(data).decode()}")
        out = msg_public(r)
        trust = c.execute("SELECT remote FROM sender_trust WHERE addr=?", (r["from_addr"],)).fetchone()
        out.update(text=d.get("text", ""), html=h, attachments=d.get("attachments", []), reply_to=d.get("reply_to", []),
                   list_unsubscribe=d.get("list_unsubscribe", ""), has_remote=bool(REMOTE_RE.search(h)), trust_remote=bool(trust and trust["remote"]))
        folder = c.execute("SELECT * FROM folders WHERE id=?", (r["folder_id"],)).fetchone()
        out["folder_role"], out["folder_name"] = folder["role"], folder["name"]
        sub = c.execute("SELECT key,status,method,post,unsub FROM subscriptions WHERE key=?", (sub_key(dict(r)),)).fetchone() if r["list_unsub"] else None
        full = c.execute("SELECT * FROM subscriptions WHERE key=?", (sub["key"],)).fetchone() if sub else None
        out["subscription"] = {"key": sub["key"], "status": sub["status"], "method": unsub_method(sub), **purge_scope(c, full)} if sub else None
        out["thread_items"] = [msg_public(x) for x in c.execute("""SELECT id,account_id,folder_id,subject,from_name,from_addr,to_addrs,cc_addrs,date,size,seen,flagged,answered,junk,has_att,tags,snippet,thread
            FROM messages WHERE thread=? AND thread<>'' ORDER BY date""", (r["thread"],))] if r["thread"] else []
        addrs = {(x["email"] or "").lower() for x in out["to"] + out["cc"] + out.get("reply_to", [])} | {r["from_addr"]}
        known = {}
        for a in addrs:
            if not a:
                continue
            k = c.execute("""SELECT x.id, b.kind FROM contacts x JOIN books b ON b.id=x.book_id
                WHERE x.email=? OR (','||x.emails||',') LIKE ? ORDER BY b.kind='collected' LIMIT 1""", (a, f"%,{a},%")).fetchone()
            if k:
                known[a] = {"id": k["id"], "collected": k["kind"] == "collected"}
        out["known"] = known
        out["mine"] = [x[0].lower() for x in c.execute("SELECT email FROM accounts WHERE email<>''")]
        out["contact"] = (c.execute("SELECT id,name FROM contacts WHERE email=?", (r["from_addr"],)).fetchone() or None)
        if out["contact"]:
            out["contact"] = dict(out["contact"])
        return out

    def post_trust(self, c, p):
        c.execute("INSERT OR REPLACE INTO sender_trust VALUES(?,?)", (p["addr"].lower(), 1)); c.commit()
        return {"ok": True}

    def post_flags(self, c, p):
        set_flags(c, [int(x) for x in p["ids"]], seen=p.get("seen"), flagged=p.get("flagged"), junk=p.get("junk"),
                  add_tags=p.get("add_tags"), remove_tags=p.get("remove_tags"), background=True)
        return {"ok": True}

    def post_move(self, c, p):
        return {"n": move_messages(c, [int(x) for x in p["ids"]], int(p["folder"]), copy=bool(p.get("copy")))}

    def post_delete(self, c, p):
        return {"n": delete_messages(c, [int(x) for x in p["ids"]], permanent=bool(p.get("permanent")))}

    def post_archive(self, c, p):
        n = 0
        for fid, msgs in _group_by_folder(c, [int(x) for x in p["ids"]]).items():
            f = c.execute("SELECT account_id FROM folders WHERE id=?", (fid,)).fetchone()
            arch = role_folder(c, f["account_id"], "archive")
            n += move_messages(c, [m["id"] for m in msgs], arch["id"])
        return {"n": n}

    def post_junk(self, c, p):
        ids = [int(x) for x in p["ids"]]
        junk = bool(p.get("junk", True))
        set_flags(c, ids, junk=junk, seen=True if junk else None)
        n = 0
        for fid, msgs in _group_by_folder(c, ids).items():
            f = c.execute("SELECT * FROM folders WHERE id=?", (fid,)).fetchone()
            target = role_folder(c, f["account_id"], "junk" if junk else "inbox")
            if target and target["id"] != fid:
                n += move_messages(c, [m["id"] for m in msgs], target["id"])
            if junk:
                for m in msgs:
                    if m["from_addr"] and not p.get("no_rule"):
                        _ensure_junk_rule(c, m["from_addr"])
        return {"n": n}

    def post_filters_run(self, c, p):
        ids = [r[0] for r in c.execute("SELECT id FROM messages WHERE folder_id=?", (int(p["folder"]),))]
        return {"hits": apply_filters(c, ids, None, int(p["id"]) if p.get("id") else None)}

    # ---------- compose
    def post_send(self, c, p):
        if p.get("later"):
            c.execute("INSERT INTO outbox(account_id,data,created) VALUES(?,?,?)", (int(p["account"]), json.dumps(p), now()))
            if p.get("draft_id"):
                c.execute("DELETE FROM drafts WHERE id=?", (int(p["draft_id"]),))
            c.commit()
            return {"queued": True}
        ok, err, m = send_now(c, p)
        if ok:
            return {"sent": True, "message_id": m["Message-ID"]}
        did = save_failed_draft(c, p, err)
        log("send failed, kept in Drafts:", did, err)
        return {"sent": False, "error": err, "draft_id": did}

    def post_draft_resend(self, c, p):
        """Resend failed drafts: {id} for one, {all: true} for every draft that has a send error."""
        ids = [int(p["id"])] if p.get("id") else [r["id"] for r in rows(c.execute("SELECT id, data FROM drafts")) if json.loads(r["data"]).get("error")]
        res = {}
        for did in ids:
            r = c.execute("SELECT data FROM drafts WHERE id=?", (did,)).fetchone()
            if not r:
                continue
            d = json.loads(r["data"]); d["draft_id"] = did
            ok, err, _ = send_now(c, d)  # after_send deletes the draft on success
            if not ok:
                save_failed_draft(c, d, err)
            res[did] = {"sent": ok, "error": err}
        return res

    def post_outbox_send(self, c, p):
        flush_outbox(p.get("id"))
        return {"left": c.execute("SELECT COUNT(*) FROM outbox").fetchone()[0],
                "error": (c.execute("SELECT error FROM outbox WHERE id=?", (int(p["id"]),)).fetchone() or {"error": ""})["error"] if p.get("id") else ""}

    def post_outbox_delete(self, c, p):
        c.execute("DELETE FROM outbox WHERE id=?", (int(p["id"]),)); c.commit()
        return {"ok": True}

    def get_search(self, c, p):
        """Search everything at once: mail, contacts, groups, events, tasks, notes."""
        q = (p.get("q") or "").strip()
        if len(q) < 2:
            return {}
        like = f"%{q}%"
        mail = self.get_messages(c, {"folder": "", "q": q, "limit": 8})
        for m in mail["items"]:
            f = c.execute("SELECT name FROM folders WHERE id=?", (m["folder_id"],)).fetchone()
            m["folder_name"] = f["name"] if f else ""
        return {"mail": mail["items"], "mail_total": mail["total"],
                "contacts": rows(c.execute("""SELECT id,name,email,org FROM contacts WHERE name LIKE ? OR email LIKE ? OR emails LIKE ? OR org LIKE ? OR phone LIKE ?
                    ORDER BY favorite DESC, name COLLATE NOCASE LIMIT 6""", (like,) * 5)),
                "groups": rows(c.execute("SELECT id,name,color FROM cgroups WHERE name LIKE ? OR description LIKE ? ORDER BY name LIMIT 4", (like, like))),
                "events": rows(c.execute("""SELECT e.*, k.color FROM events e JOIN calendars k ON k.id=e.calendar_id
                    WHERE e.title LIKE ? OR e.location LIKE ? OR e.description LIKE ? ORDER BY e.start DESC LIMIT 6""", (like,) * 3)),
                "tasks": rows(c.execute("SELECT * FROM tasks WHERE title LIKE ? OR notes LIKE ? OR category LIKE ? ORDER BY (status='completed'), due LIMIT 6", (like,) * 3)),
                "notes": rows(c.execute("SELECT * FROM notes WHERE title LIKE ? OR body LIKE ? OR tags LIKE ? ORDER BY pinned DESC, updated DESC LIMIT 6", (like,) * 3))}

    def get_drafts(self, c, p):
        out = []
        full = p.get("id") or p.get("outbox_id")
        for r in rows(c.execute("SELECT * FROM drafts ORDER BY updated DESC")):
            if full and str(r["id"]) != str(p.get("id")):
                continue
            d = json.loads(r["data"]); d["id"] = r["id"]; d["updated"] = r["updated"]; out.append(d)
        for r in rows(c.execute("SELECT * FROM outbox ORDER BY id DESC")):
            if full and str(r["id"]) != str(p.get("outbox_id")):
                continue
            d = json.loads(r["data"]); d["outbox_id"] = r["id"]; d["error"] = d.get("error") or r["error"]; d["updated"] = r["created"]; out.append(d)
        if not full:  # list view: attachment names/sizes only (the data can be many MB); the editor loads one draft in full
            for d in out:
                d["attachments"] = [{"name": a.get("name"), "type": a.get("type"), "size": a.get("size") or len(a.get("data") or "") * 3 // 4}
                                    for a in d.get("attachments") or []]
                d["partial"] = True
        return out

    def post_draft_save(self, c, p):
        data = json.dumps({k: v for k, v in p.items() if k != "id"})
        if p.get("id"):
            c.execute("UPDATE drafts SET data=?, updated=? WHERE id=?", (data, now(), int(p["id"])))
            did = int(p["id"])
        else:
            did = c.execute("INSERT INTO drafts(data,updated) VALUES(?,?)", (data, now())).lastrowid
        c.commit()
        return {"id": did}

    def post_draft_delete(self, c, p):
        c.execute("DELETE FROM drafts WHERE id=?", (int(p["id"]),)); c.commit()
        return {"ok": True}

    def get_suggest(self, c, p):
        q = f"%{p.get('q', '').lower()}%"
        groups = []
        for g in c.execute("SELECT * FROM cgroups WHERE lower(name) LIKE ? ORDER BY name LIMIT 4", (q,)):
            mem = [dict(r) for r in c.execute("""SELECT x.name, x.email FROM contacts x JOIN cgroup_members m ON m.contact_id=x.id
                WHERE m.group_id=? AND x.email<>'' ORDER BY x.name""", (g["id"],))]
            if mem:
                groups.append({"group": g["name"], "name": g["name"], "email": f"{len(mem)}", "members": mem})
        res = groups + rows(c.execute("SELECT name, email FROM contacts WHERE email<>'' AND (lower(name) LIKE ? OR email LIKE ?) ORDER BY favorite DESC, name LIMIT 8", (q, q)))
        if len(res) < 8:
            seen = {r["email"] for r in res}
            for r in c.execute("SELECT from_name name, from_addr email, COUNT(*) n FROM messages WHERE from_addr LIKE ? OR lower(from_name) LIKE ? GROUP BY from_addr ORDER BY n DESC LIMIT 8", (q, q)):
                if r["email"] not in seen:
                    res.append({"name": r["name"], "email": r["email"]}); seen.add(r["email"])
        return res[:8 + len(groups)]

    # ---------- contacts
    def get_contacts(self, c, p):
        where, args = [], []
        if p.get("book"):
            where.append("book_id=?"); args.append(int(p["book"]))
        if p.get("group"):
            where.append("id IN (SELECT contact_id FROM cgroup_members WHERE group_id=?)"); args.append(int(p["group"]))
        if p.get("q"):
            where.append("(name LIKE ? OR email LIKE ? OR emails LIKE ? OR org LIKE ? OR phone LIKE ?)"); args += [f"%{p['q']}%"] * 5
        sql = " WHERE " + " AND ".join(where) if where else ""
        out = rows(c.execute(f"SELECT * FROM contacts{sql} ORDER BY favorite DESC, name COLLATE NOCASE LIMIT 5000", args))
        gm = {}
        for r in c.execute("SELECT contact_id, group_id FROM cgroup_members"):
            gm.setdefault(r[0], []).append(r[1])
        for x in out:
            x["groups"] = gm.get(x["id"], [])
        return out

    def post_contact_save(self, c, p):
        fields = ["book_id", "name", "first", "last", "email", "emails", "phone", "org", "title", "address", "birthday", "notes", "favorite"]
        p["email"] = (p.get("email") or "").strip().lower()
        p["name"] = p.get("name") or f"{p.get('first', '')} {p.get('last', '')}".strip() or p["email"]
        vals = [p.get(f, "") if f not in ("book_id", "favorite") else int(p.get(f) or (1 if f == "book_id" else 0)) for f in fields]
        if p.get("id"):
            c.execute(f"UPDATE contacts SET {','.join(f + '=?' for f in fields)}, updated=? WHERE id=?", vals + [now(), int(p["id"])])
            cid = int(p["id"])
        else:
            cid = c.execute(f"INSERT INTO contacts({','.join(fields)},uid,updated) VALUES({','.join('?' * len(fields))},?,?)", vals + [str(uuid.uuid4()), now()]).lastrowid
            if p["email"]:  # promoted from "Collected Addresses" (Thunderbird keeps both; we drop the auto-collected copy)
                c.execute("DELETE FROM contacts WHERE email=? AND id<>? AND book_id IN (SELECT id FROM books WHERE kind='collected')", (p["email"], cid))
        c.commit()
        return {"id": cid}

    def post_contact_delete(self, c, p):
        c.executemany("DELETE FROM contacts WHERE id=?", [(int(x),) for x in p["ids"]])
        c.executemany("DELETE FROM cgroup_members WHERE contact_id=?", [(int(x),) for x in p["ids"]]); c.commit()
        return {"ok": True}

    # ---------- contact groups (Thunderbird mailing lists / Evolution contact lists)
    def get_groups(self, c, p):
        out = rows(c.execute("""SELECT g.*, (SELECT COUNT(*) FROM cgroup_members m JOIN contacts x ON x.id=m.contact_id WHERE m.group_id=g.id) n
            FROM cgroups g ORDER BY g.name COLLATE NOCASE"""))
        for g in out:
            g["members"] = [r[0] for r in c.execute("SELECT contact_id FROM cgroup_members WHERE group_id=?", (g["id"],))]
        return out

    def post_group_save(self, c, p):
        name = (p.get("name") or "").strip()
        if not name:
            raise ValueError("Group name is required")
        if c.execute("SELECT 1 FROM cgroups WHERE lower(name)=lower(?) AND id<>?", (name, int(p.get("id") or 0))).fetchone():
            raise ValueError(f"A group named “{name}” already exists")
        if p.get("id"):
            gid = int(p["id"])
            c.execute("UPDATE cgroups SET name=?, description=?, color=?, updated=? WHERE id=?", (name, p.get("description", ""), p.get("color") or "#2d58cc", now(), gid))
        else:
            gid = c.execute("INSERT INTO cgroups(name,description,color,created,updated) VALUES(?,?,?,?,?)",
                            (name, p.get("description", ""), p.get("color") or "#2d58cc", now(), now())).lastrowid
        if "members" in p:  # full replacement of the member list
            c.execute("DELETE FROM cgroup_members WHERE group_id=?", (gid,))
            c.executemany("INSERT OR IGNORE INTO cgroup_members VALUES(?,?)", [(gid, int(x)) for x in p["members"]])
        c.commit()
        return {"id": gid}

    def post_group_delete(self, c, p):
        gid = int(p["id"])
        c.execute("DELETE FROM cgroup_members WHERE group_id=?", (gid,)); c.execute("DELETE FROM cgroups WHERE id=?", (gid,)); c.commit()
        return {"ok": True}

    def post_group_members(self, c, p):
        """Add or remove contacts from one group: {group_id, contact_ids, add: true|false}."""
        gid, ids = int(p["group_id"]), [int(x) for x in p.get("contact_ids", [])]
        if p.get("add", True):
            c.executemany("INSERT OR IGNORE INTO cgroup_members VALUES(?,?)", [(gid, i) for i in ids])
        else:
            c.executemany("DELETE FROM cgroup_members WHERE group_id=? AND contact_id=?", [(gid, i) for i in ids])
        c.execute("UPDATE cgroups SET updated=? WHERE id=?", (now(), gid)); c.commit()
        return {"ok": True}

    def post_book_save(self, c, p):
        if p.get("id"):
            c.execute("UPDATE books SET name=? WHERE id=?", (p["name"], int(p["id"])))
        else:
            c.execute("INSERT INTO books(name) VALUES(?)", (p["name"],))
        c.commit()
        return {"ok": True}

    def post_book_delete(self, c, p):
        b = c.execute("SELECT * FROM books WHERE id=?", (int(p["id"]),)).fetchone()
        if b["kind"] == "collected" or c.execute("SELECT MIN(id) FROM books").fetchone()[0] == b["id"]:
            raise ValueError("This address book cannot be deleted")
        c.execute("DELETE FROM contacts WHERE book_id=?", (b["id"],)); c.execute("DELETE FROM books WHERE id=?", (b["id"],)); c.commit()
        return {"ok": True}

    # ---------- calendar
    def get_events(self, c, p):
        frm, to = p.get("from", "0000"), p.get("to", "9999")
        return rows(c.execute("""SELECT e.*, k.color, k.name calendar FROM events e JOIN calendars k ON k.id=e.calendar_id
            WHERE k.enabled=1 AND ((e.start <= ? AND e.end >= ?) OR e.rrule<>'') ORDER BY e.start""", (to + "T99", frm)))

    def post_event_save(self, c, p):
        fields = ["calendar_id", "title", "location", "description", "start", "end", "allday", "rrule", "reminder"]
        if not p.get("title") or not p.get("start"):
            raise ValueError("Title and start are required")
        p["end"] = p.get("end") or p["start"]
        if p["end"] < p["start"]:
            raise ValueError("End must be after start")
        vals = [p.get(f) for f in fields]
        if p.get("id"):
            c.execute(f"UPDATE events SET {','.join(f + '=?' for f in fields)}, updated=? WHERE id=?", vals + [now(), int(p["id"])])
            eid = int(p["id"])
        else:
            eid = c.execute(f"INSERT INTO events({','.join(fields)},uid,updated) VALUES({','.join('?' * len(fields))},?,?)", vals + [str(uuid.uuid4()) + "@mygsmail", now()]).lastrowid
        ev = dict(c.execute("SELECT * FROM events WHERE id=?", (eid,)).fetchone())
        caldav_put(c, ev)
        c.commit()
        return {"id": eid}

    def post_event_delete(self, c, p):
        ev = c.execute("SELECT * FROM events WHERE id=?", (int(p["id"]),)).fetchone()
        if ev:
            caldav_delete(c, dict(ev))
            c.execute("DELETE FROM events WHERE id=?", (ev["id"],)); c.commit()
        return {"ok": True}

    def post_calendar_save(self, c, p):
        fields = ["name", "color", "kind", "url", "user", "enabled"]
        vals = [p.get(f) for f in fields]
        if p.get("id"):
            c.execute(f"UPDATE calendars SET {','.join(f + '=?' for f in fields)} WHERE id=?", vals + [int(p["id"])])
            cid = int(p["id"])
        else:
            cid = c.execute(f"INSERT INTO calendars({','.join(fields)}) VALUES({','.join('?' * len(fields))})", vals).lastrowid
        if p.get("password"):
            SECRETS.set(f"caldav:{cid}", p["password"])
        c.commit()
        n = caldav_sync(cid) if p.get("kind") == "caldav" and not p.get("nosync") else 0
        return {"id": cid, "synced": n}

    def post_calendar_delete(self, c, p):
        if c.execute("SELECT COUNT(*) FROM calendars").fetchone()[0] <= 1:
            raise ValueError("Keep at least one calendar")
        c.execute("DELETE FROM events WHERE calendar_id=?", (int(p["id"]),)); c.execute("DELETE FROM calendars WHERE id=?", (int(p["id"]),))
        SECRETS.delete(f"caldav:{p['id']}"); c.commit()
        return {"ok": True}

    def post_calendar_sync(self, c, p):
        ids = [int(p["id"])] if p.get("id") else [r[0] for r in c.execute("SELECT id FROM calendars WHERE kind='caldav' AND enabled=1")]
        res = {}
        for i in ids:
            try:
                res[i] = caldav_sync(i)
            except Exception as e:  # noqa: BLE001
                res[i] = f"error: {e}"
        return res

    def post_ics_import(self, c, p):
        t = p["text"]
        cal = int(p.get("calendar") or c.execute("SELECT MIN(id) FROM calendars").fetchone()[0])
        name = c.execute("SELECT name FROM calendars WHERE id=?", (cal,)).fetchone()["name"]
        n = import_events(c, parse_vevents(t), name); m = import_tasks(c, parse_vtodos(t)); c.commit()
        return {"events": n, "tasks": m}

    # ---------- tasks
    def get_tasks(self, c, p):
        return rows(c.execute("SELECT t.*, l.name list, l.color FROM tasks t JOIN tasklists l ON l.id=t.list_id ORDER BY (t.status='completed'), CASE WHEN t.due='' THEN 1 ELSE 0 END, t.due, t.priority DESC, t.id DESC"))

    def post_task_save(self, c, p):
        fields = ["list_id", "title", "notes", "due", "start", "priority", "status", "percent", "category", "reminder", "message_id"]
        if not (p.get("title") or "").strip():
            raise ValueError("Title is required")
        if p.get("status") == "completed":
            p["percent"] = 100
        vals = [p.get(f) if p.get(f) is not None else ("" if f not in ("list_id", "priority", "percent", "message_id") else (1 if f == "list_id" else 0 if f != "message_id" else None)) for f in fields]
        if p.get("id"):
            c.execute(f"UPDATE tasks SET {','.join(f + '=?' for f in fields)}, completed=?, updated=? WHERE id=?",
                      vals + [now() if p.get("status") == "completed" else None, now(), int(p["id"])])
            tid = int(p["id"])
        else:
            tid = c.execute(f"INSERT INTO tasks({','.join(fields)},uid,completed,created,updated) VALUES({','.join('?' * len(fields))},?,?,?,?)",
                            vals + [str(uuid.uuid4()), now() if p.get("status") == "completed" else None, now(), now()]).lastrowid
        c.commit()
        return {"id": tid}

    def post_task_delete(self, c, p):
        c.executemany("DELETE FROM tasks WHERE id=?", [(int(x),) for x in p["ids"]]); c.commit()
        return {"ok": True}

    def post_tasklist_save(self, c, p):
        if p.get("id"):
            c.execute("UPDATE tasklists SET name=?, color=? WHERE id=?", (p["name"], p.get("color", "#0c8566"), int(p["id"])))
        else:
            c.execute("INSERT INTO tasklists(name,color) VALUES(?,?)", (p["name"], p.get("color", "#0c8566")))
        c.commit()
        return {"ok": True}

    # ---------- notes (memos)
    def get_notes(self, c, p):
        q = p.get("q", "")
        if q:
            return rows(c.execute("SELECT * FROM notes WHERE title LIKE ? OR body LIKE ? OR tags LIKE ? ORDER BY pinned DESC, updated DESC", (f"%{q}%",) * 3))
        return rows(c.execute("SELECT * FROM notes ORDER BY pinned DESC, updated DESC"))

    def post_note_save(self, c, p):
        fields = ["title", "body", "tags", "color", "pinned"]
        vals = [p.get(f, "" if f != "pinned" else 0) for f in fields]
        if p.get("id"):
            c.execute(f"UPDATE notes SET {','.join(f + '=?' for f in fields)}, updated=? WHERE id=?", vals + [now(), int(p["id"])])
            nid = int(p["id"])
        else:
            nid = c.execute(f"INSERT INTO notes({','.join(fields)},uid,created,updated) VALUES(?,?,?,?,?,?,?,?)", vals + [str(uuid.uuid4()), now(), now()]).lastrowid
        c.commit()
        return {"id": nid}

    def post_note_delete(self, c, p):
        c.execute("DELETE FROM notes WHERE id=?", (int(p["id"]),)); c.commit()
        return {"ok": True}

    # ---------- filters + tags
    def get_filters(self, c, p):
        out = rows(c.execute("SELECT * FROM filters ORDER BY ord, id"))
        for f in out:
            f["conditions"] = json.loads(f["conditions"]); f["actions"] = json.loads(f["actions"])
        return out

    def post_filter_save(self, c, p):
        vals = (p["name"], int(p.get("enabled", 1)), p.get("match", "all"), int(p.get("account_id") or 0), json.dumps(p.get("conditions", [])),
                json.dumps(p.get("actions", [])), int(p.get("stop", 0)), int(p.get("ord", 0)))
        if p.get("id"):
            c.execute("UPDATE filters SET name=?,enabled=?,match=?,account_id=?,conditions=?,actions=?,stop=?,ord=? WHERE id=?", vals + (int(p["id"]),))
        else:
            c.execute("INSERT INTO filters(name,enabled,match,account_id,conditions,actions,stop,ord) VALUES(?,?,?,?,?,?,?,?)", vals)
        c.commit()
        return {"ok": True}

    def post_filter_delete(self, c, p):
        c.execute("DELETE FROM filters WHERE id=?", (int(p["id"]),)); c.commit()
        return {"ok": True}

    def post_tags_save(self, c, p):
        c.execute("DELETE FROM tags")
        for i, t in enumerate(p["tags"]):
            key = re.sub(r"[^a-z0-9_$-]", "", (t.get("key") or t["label"]).lower().replace(" ", "_")) or f"tag{i}"
            c.execute("INSERT OR REPLACE INTO tags VALUES(?,?,?,?)", (key, t["label"], t.get("color", "#888888"), i))
        c.commit()
        return rows(c.execute("SELECT * FROM tags ORDER BY ord"))

    # ---------- import / backup / dashboard
    def get_import_scan(self, c, p):
        return import_scan()

    def post_import_run(self, c, p):
        return {"report": import_run(p.get("items", []))}

    def post_import_upload(self, c, p):
        return {"report": import_upload(p["name"], base64.b64decode(p["data"]))}

    def get_backup(self, c, p):
        data = {"app": APP_SLUG, "version": VERSION, "exported": now()}
        for t in ("settings", "tags", "books", "contacts", "cgroups", "cgroup_members", "calendars", "events", "tasklists", "tasks", "notes", "filters", "drafts"):
            data[t] = rows(c.execute(f"SELECT * FROM {t}"))
        data["accounts"] = rows(c.execute("SELECT * FROM accounts WHERE kind='imap'"))
        return data

    def post_restore(self, c, p):
        if p.get("app") != APP_SLUG:
            raise ValueError("This file is not a MyGSMail backup")
        n = 0
        for t in ("tags", "books", "contacts", "cgroups", "cgroup_members", "calendars", "events", "tasklists", "tasks", "notes", "filters", "drafts", "accounts"):
            for r in p.get(t, []):
                if t == "accounts":
                    r = {k: v for k, v in r.items() if k not in ("last_sync", "last_error")}
                    r["enabled"] = 0
                cols = list(r.keys())
                c.execute(f"INSERT OR REPLACE INTO {t}({','.join(cols)}) VALUES({','.join('?' * len(cols))})", [r[k] for k in cols])
                n += 1
        for r in p.get("settings", []):
            c.execute("INSERT OR REPLACE INTO settings VALUES(?,?)", (r["key"], r["value"]))
        c.commit()
        return {"rows": n}

    def get_dashboard(self, c, p):
        today = dt.date.today().isoformat()
        week = (dt.date.today() + dt.timedelta(days=7)).isoformat()
        accs = rows(c.execute("""SELECT a.id,a.name,a.color,a.last_sync,a.last_error,a.kind,
            (SELECT COUNT(*) FROM messages m JOIN folders f ON f.id=m.folder_id WHERE m.account_id=a.id AND m.seen=0 AND f.role='inbox') unread,
            (SELECT COUNT(*) FROM messages m WHERE m.account_id=a.id) total FROM accounts a ORDER BY a.ord, a.id"""))
        return {"accounts": accs,
                "recent": [msg_public(r) for r in c.execute("""SELECT m.id,m.account_id,m.folder_id,m.subject,m.from_name,m.from_addr,m.to_addrs,m.cc_addrs,m.date,m.seen,m.flagged,m.has_att,m.tags,m.snippet,m.thread,m.size,m.answered,m.junk
                    FROM messages m JOIN folders f ON f.id=m.folder_id WHERE f.role='inbox' AND m.seen=0 ORDER BY m.date DESC LIMIT 8""")],
                "starred": c.execute("SELECT COUNT(*) FROM messages WHERE flagged=1").fetchone()[0],
                "events": self.get_events(c, {"from": today, "to": week}),
                "tasks": rows(c.execute("SELECT t.*, l.color FROM tasks t JOIN tasklists l ON l.id=t.list_id WHERE status NOT IN ('completed','cancelled') ORDER BY CASE WHEN due='' THEN 1 ELSE 0 END, due, priority DESC LIMIT 10")),
                "overdue": c.execute("SELECT COUNT(*) FROM tasks WHERE status NOT IN ('completed','cancelled') AND due<>'' AND substr(due,1,10) < ?", (today,)).fetchone()[0],
                "notes": rows(c.execute("SELECT id,title,substr(body,1,160) body,color,pinned,updated FROM notes ORDER BY pinned DESC, updated DESC LIMIT 6")),
                "contacts": c.execute("SELECT COUNT(*) FROM contacts").fetchone()[0],
                "outbox": c.execute("SELECT COUNT(*) FROM outbox").fetchone()[0], "sync": SYNC_STATE}


def _ensure_junk_rule(c, addr):
    name = f"Junk: {addr}"
    if not c.execute("SELECT 1 FROM filters WHERE name=?", (name,)).fetchone():
        c.execute("INSERT INTO filters(name,match,conditions,actions,stop,ord) VALUES(?,?,?,?,1,0)",
                  (name, "all", json.dumps([{"field": "from", "op": "contains", "value": addr}]), json.dumps([{"type": "junk"}])))
        c.commit()


API = Api()


class Handler(BaseHTTPRequestHandler):
    server_version = f"{APP_NAME}/{VERSION}"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *a):
        if os.environ.get("MYGSMAIL_DEBUG"):
            log(self.address_string(), fmt % a)

    def _send(self, code, body, ctype="application/json; charset=utf-8", extra=None):
        b = body if isinstance(body, bytes) else body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(b)

    def _host_ok(self):
        host = (self.headers.get("Host") or "").split(":")[0]
        return host in ("127.0.0.1", "localhost", "[::1]")

    def _auth(self, qs):
        tok = self.headers.get("X-MyGSMail-Token") or (qs.get("t") or [""])[0]
        return secrets.compare_digest(tok or "", TOKEN)

    def do_GET(self):
        self._route("GET")

    def do_POST(self):
        self._route("POST")

    def _route(self, method):
        if not self._host_ok():
            return self._send(403, '{"error":"bad host"}')
        u = urllib.parse.urlsplit(self.path)
        qs = urllib.parse.parse_qs(u.query)
        if method == "GET" and u.path in ("/", "/index.html"):
            with open(os.path.join(HERE, "web", "index.html"), "rb") as f:
                return self._send(200, f.read(), "text/html; charset=utf-8")
        if method == "GET" and u.path == "/icon.svg":
            with open(os.path.join(HERE, "web", "icon.svg"), "rb") as f:
                return self._send(200, f.read(), "image/svg+xml")
        if not u.path.startswith("/api/"):
            return self._send(404, '{"error":"not found"}')
        if not self._auth(qs):
            return self._send(401, '{"error":"session token missing or wrong — open MyGSMail from its launcher"}')
        if method == "POST" and self.headers.get("Origin") and urllib.parse.urlsplit(self.headers["Origin"]).hostname not in ("127.0.0.1", "localhost"):
            return self._send(403, '{"error":"cross-origin request refused"}')
        name = u.path[5:].replace("/", "_")
        c = db()
        try:
            if method == "GET" and name in ("att", "raw", "ics", "vcf", "tasks_ics", "contacts_vcf", "body"):
                return self._download(c, name, {k: v[0] for k, v in qs.items()})
            fn = getattr(API, ("get_" if method == "GET" else "post_") + name, None)
            if not fn:
                return self._send(404, json.dumps({"error": f"no endpoint {method} {u.path}"}))
            params = {k: v[0] for k, v in qs.items()} if method == "GET" else jbody(self)
            res = fn(c, params)
            self._send(200, json.dumps(res, default=str))
        except Exception as e:  # noqa: BLE001
            if os.environ.get("MYGSMAIL_DEBUG"):
                traceback.print_exc()
            self._send(400, json.dumps({"error": str(e) or e.__class__.__name__}))
        finally:
            c.close()

    def _download(self, c, name, p):
        def att_hdr(fn, ctype):
            safe = re.sub(r'[\r\n"]', "_", fn)
            return {"Content-Disposition": f"attachment; filename=\"{safe}\"; filename*=UTF-8''{urllib.parse.quote(fn)}"}
        if name == "att":
            raw = ensure_body(c, int(p["id"])) or b""
            part = get_part(raw, int(p["i"]))
            if not part:
                return self._send(404, '{"error":"attachment not found"}')
            data = part.get_payload(decode=True) or b""
            fn = part.get_filename() or f"attachment-{p['i']}"
            return self._send(200, data, "application/octet-stream", att_hdr(fn, part.get_content_type()))
        if name == "body":
            d = API._message(c, int(p["id"]))
            remote = p.get("remote") == "1"
            dark = p.get("theme") == "dark"
            if d["html"]:
                inner = d["html"]
                css = "body{margin:12px 14px;font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,Ubuntu,Arial,sans-serif;color:#15202c;background:#fff;word-wrap:break-word}img{max-width:100%;height:auto}blockquote{border-left:3px solid #ccd;margin:0 0 0 4px;padding-left:10px;color:#556}"
            else:
                t = html.escape(d["text"] or "")
                t = re.sub(r"(https?://[^\s<>&]+)", r'<a href="\1">\1</a>', t)
                t = re.sub(r"(?m)^(&gt;.*)$", r'<span class="q">\1</span>', t)
                inner = f"<pre>{t}</pre>"
                fg, bg, q = ("#e3e8ee", "#151c25", "#8e9aab") if dark else ("#15202c", "#ffffff", "#5a6778")
                css = f"body{{margin:12px 14px;background:{bg};color:{fg}}}pre{{white-space:pre-wrap;word-wrap:break-word;font:13.5px/1.55 ui-monospace,'Cascadia Mono',Consolas,'Liberation Mono',monospace;margin:0}}a{{color:#7095ff}}.q{{color:{q}}}"
            img = "data: https: http:" if remote else "data:"
            csp = f"default-src 'none'; img-src {img}; style-src 'unsafe-inline'; font-src data:; script-src 'none'; form-action 'none'; base-uri 'none'"
            doc = f'<!DOCTYPE html><html><head><meta charset="utf-8"><base target="_blank"><style>{css}</style></head><body>{inner}</body></html>'
            return self._send(200, doc, "text/html; charset=utf-8", {"Content-Security-Policy": csp, "X-Frame-Options": "SAMEORIGIN"})
        if name == "raw":
            raw = ensure_body(c, int(p["id"])) or b""
            return self._send(200, raw, "message/rfc822", att_hdr(f"message-{p['id']}.eml", ""))
        if name == "ics":
            where = "WHERE calendar_id=?" if p.get("cal") else ""
            evs = rows(c.execute(f"SELECT * FROM events {where}", (int(p["cal"]),) if p.get("cal") else ()))
            body = ics_wrap([x for e in evs for x in vevent_ics(e)])
            return self._send(200, body, "text/calendar; charset=utf-8", att_hdr("MyGSMail-calendar.ics", ""))
        if name == "tasks_ics":
            body = ics_wrap([x for t in rows(c.execute("SELECT * FROM tasks")) for x in vtodo_ics(t)])
            return self._send(200, body, "text/calendar; charset=utf-8", att_hdr("MyGSMail-tasks.ics", ""))
        if name in ("vcf", "contacts_vcf"):
            where = "WHERE book_id=?" if p.get("book") else ""
            body = "".join(vcard_of(r) for r in c.execute(f"SELECT * FROM contacts {where}", (int(p["book"]),) if p.get("book") else ()))
            return self._send(200, body, "text/vcard; charset=utf-8", att_hdr("MyGSMail-contacts.vcf", ""))
        return self._send(404, "{}")


def _reaper():
    while True:
        time.sleep(60)
        try:
            POOL.reap()
        except Exception:  # noqa: BLE001
            pass


def background_sync():
    threading.Thread(target=_reaper, daemon=True).start()
    while True:
        try:
            c = db(); mins = int(get_settings(c).get("sync_minutes", 5)); c.close()
        except Exception:  # noqa: BLE001
            mins = 5
        time.sleep(max(1, mins) * 60 if mins > 0 else 300)
        if mins > 0:
            sync_all()
            try:
                c = db()
                for (cid,) in c.execute("SELECT id FROM calendars WHERE kind='caldav' AND enabled=1").fetchall():
                    try:
                        caldav_sync(cid)
                    except Exception as e:  # noqa: BLE001
                        log("CalDAV sync failed", cid, e)
                c.close()
            except Exception:  # noqa: BLE001
                pass


def main():
    global TOKEN, HOME, DB_PATH
    ap = argparse.ArgumentParser(description=f"{APP_NAME} {VERSION} server")
    ap.add_argument("--port", type=int, default=int(os.environ.get("MYGSMAIL_PORT", 8765)))
    ap.add_argument("--home", default=None, help="data folder (default ~/.config/MyGSMail)")
    ap.add_argument("--no-sync", action="store_true", help="disable the background sync timer")
    ap.add_argument("--version", action="version", version=f"{APP_NAME} {VERSION}")
    a = ap.parse_args()
    if a.home:
        HOME = a.home; DB_PATH = os.path.join(HOME, "mygsmail.db")
    init_db()
    TOKEN = secrets.token_urlsafe(24)
    tok_path = os.path.join(HOME, "session.json")
    fd = os.open(tok_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump({"port": a.port, "token": TOKEN, "pid": os.getpid()}, f)
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    srv.daemon_threads = True
    log(f"{APP_NAME} {VERSION} on http://127.0.0.1:{a.port}/  data={HOME}  secrets={SECRETS.backend()}")
    if not a.no_sync:
        threading.Thread(target=background_sync, daemon=True).start()
        threading.Timer(3, sync_all).start()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # clean exit: removes session.json
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        try:
            os.remove(tok_path)
        except OSError:
            pass


if __name__ == "__main__":
    main()
