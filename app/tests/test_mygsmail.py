#!/usr/bin/env python3
"""MyGSMail unit tests (stdlib only):  python3 -m unittest discover -s app/tests -v"""
import base64, importlib.util, json, os, sys, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
os.environ["MYGSMAIL_HOME"] = tempfile.mkdtemp(prefix="mygsmail-test-")
os.environ["MYGSMAIL_SECRETS"] = "file"
spec = importlib.util.spec_from_file_location("mygsmail", os.path.join(HERE, "..", "mygsmail.py"))
M = importlib.util.module_from_spec(spec); spec.loader.exec_module(M)
M.init_db()


class Parsing(unittest.TestCase):
    def test_mutf7_roundtrip(self):
        for s in ["INBOX", "Facturación", "Entwürfe", "日本語", "A&B"]:
            self.assertEqual(M.decode_mutf7(M.encode_mutf7(s)), s)
        self.assertEqual(M.decode_mutf7("Facturaci&APM-n"), "Facturación")

    def test_addresses(self):
        self.assertEqual(M.get_addrs("Carlos Ruiz <c@x.com>, "), [("Carlos Ruiz", "c@x.com")])
        self.assertEqual(M.get_addrs('"Ruiz, Carlos" <c@x.com>; a@b.org'), [("Ruiz, Carlos", "c@x.com"), ("", "a@b.org")])
        self.assertEqual(M.get_addrs(" , ", None, ""), [])

    def test_parse_message_and_sanitize(self):
        raw = (b"From: Ana <ana@example.com>\r\nTo: g@x.com\r\nSubject: =?utf-8?q?Reuni=C3=B3n?=\r\nMessage-ID: <a@b>\r\n"
               b"MIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p onclick='x()'>Hi</p><script>alert(1)</script><img src='https://t.example/p.gif'>")
        d = M.parse_message(raw)
        self.assertEqual(d["subject"], "Reunión"); self.assertEqual(d["from_addr"], "ana@example.com")
        h = M.sanitize_html(d["html"])
        self.assertNotIn("script", h); self.assertNotIn("onclick", h)
        self.assertTrue(M.REMOTE_RE.search(h))

    def test_search_operators(self):
        w, a = M.build_search('from:ana is:unread has:attachment tag:work "patch window" after:2026-01-01')
        sql = " ".join(w)
        for frag in ("from_addr LIKE", "seen=0", "has_att=1", "tags LIKE", "date >=", "msg_fts MATCH"):
            self.assertIn(frag, sql)


class Calendar(unittest.TestCase):
    ICS = ("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u1\r\nDTSTART;VALUE=DATE:20261224\r\nDTEND;VALUE=DATE:20261226\r\nSUMMARY:Holiday\\, two days\r\n"
           "BEGIN:VALARM\r\nTRIGGER:-PT30M\r\nEND:VALARM\r\nEND:VEVENT\r\nBEGIN:VTODO\r\nUID:t1\r\nSUMMARY:Toner\r\nPRIORITY:1\r\nPERCENT-COMPLETE:50\r\nEND:VTODO\r\nEND:VCALENDAR\r\n")

    def test_vevent_allday_inclusive_end_and_alarm(self):
        e = M.parse_vevents(self.ICS)[0]
        self.assertEqual((e["start"], e["end"], e["allday"], e["title"], e["reminder"]), ("2026-12-24", "2026-12-25", 1, "Holiday, two days", 30))

    def test_roundtrip(self):
        e = M.parse_vevents(self.ICS)[0]
        e2 = M.parse_vevents(M.ics_wrap(M.vevent_ics(e)))[0]
        self.assertEqual((e2["start"], e2["end"], e2["title"], e2["reminder"]), (e["start"], e["end"], e["title"], e["reminder"]))

    def test_vtodo(self):
        t = M.parse_vtodos(self.ICS)[0]
        self.assertEqual((t["title"], t["priority"], t["percent"]), ("Toner", 3, 50))

    def test_fold_utf8(self):
        line = "SUMMARY:" + "ñ" * 80
        for part in M.ics_fold(line).split("\r\n"):
            self.assertLessEqual(len(part.encode()), 76)
        self.assertEqual("".join(p[1:] if i else p for i, p in enumerate(M.ics_fold(line).split("\r\n"))), line)


class Contacts(unittest.TestCase):
    def test_vcard_roundtrip(self):
        cards = M.parse_vcards("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:María López\r\nN:López;María;;;\r\nEMAIL:M@Example.org\r\nTEL:555\r\nORG:UES;IT\r\nEND:VCARD\r\n")
        c = cards[0]; self.assertEqual((c["name"], c["emails"], c["org"]), ("María López", ["m@example.org"], "UES IT"))
        db = M.db(); cid, new = M.save_contact(db, c, 1); db.commit()
        r = db.execute("SELECT * FROM contacts WHERE id=?", (cid,)).fetchone()
        again = M.parse_vcards(M.vcard_of(r))[0]
        self.assertEqual((again["name"], again["emails"][0]), ("María López", "m@example.org"))
        self.assertFalse(M.save_contact(db, c, 1)[1], "duplicate e-mail must not be added twice")


class Api(unittest.TestCase):
    def test_local_folders_and_upload_import(self):
        mbox = (b"From a@b Thu Jan  1 00:00:00 2026\nX-Mozilla-Status: 0001\nFrom: A <a@b.c>\nSubject: kept\nMessage-ID: <k@x>\n\nbody\n\n"
                b"From a@b Thu Jan  1 00:00:00 2026\nX-Mozilla-Status: 0009\nFrom: A <a@b.c>\nSubject: expunged\nMessage-ID: <e@x>\n\nbody\n")
        res = M.API.post_import_upload(M.db(), {"name": "Inbox.mbox", "data": base64.b64encode(mbox).decode()})
        self.assertEqual(res["report"], "1 messages")
        st = M.API.get_state(M.db(), {})
        self.assertTrue(any(f["path"] == "Imports/Files/Inbox" and f["total"] == 1 for f in st["folders"]))
        r = M.API.get_messages(M.db(), {"folder": "", "q": "kept"})
        self.assertEqual(r["total"], 1); self.assertEqual(r["items"][0]["seen"], 1)

    def test_filters_move_local(self):
        c = M.db()
        inbox = M.local_folder(c, "inbox"); arch = M.local_folder(c, "archive")
        mid = M.store_message(c, M.local_account(c)["id"], inbox["id"], None, b"From: Boss <boss@corp.example>\r\nSubject: Q4 report\r\n\r\nnumbers", [])
        c.commit()
        M.API.post_filter_save(c, {"name": "Boss", "conditions": [{"field": "from", "op": "contains", "value": "boss@"}],
                                   "actions": [{"type": "tag", "value": "$label2"}, {"type": "move", "value": arch["id"]}]})
        self.assertEqual(M.apply_filters(c, [mid]), 1)
        row = c.execute("SELECT folder_id, tags FROM messages WHERE id=?", (mid,)).fetchone()
        self.assertEqual(row["folder_id"], arch["id"]); self.assertIn("$label2", json.loads(row["tags"]))


class SendFailure(unittest.TestCase):
    def test_failed_send_goes_to_drafts_and_resend_keeps_it_on_error(self):
        c = M.db()
        aid = M.API.post_account_save(c, {"name": "Down", "email": "me@down.example", "imap_host": "127.0.0.1", "imap_port": 1, "imap_security": "none",
                                          "smtp_host": "127.0.0.1", "smtp_port": 1, "smtp_security": "none", "enabled": 0, "save_sent": 0})["id"]
        r = M.API.post_send(c, {"account": aid, "to": "a@b.example", "subject": "will fail", "html": "<p>x</p>", "text": "x"})
        self.assertFalse(r["sent"]); self.assertTrue(r["error"])
        d = [x for x in M.API.get_drafts(c, {}) if x.get("id") == r["draft_id"]][0]
        self.assertEqual((d["subject"], d["to"]), ("will fail", "a@b.example")); self.assertTrue(d["error"])
        res = M.API.post_draft_resend(c, {"id": r["draft_id"]})
        self.assertFalse(res[r["draft_id"]]["sent"])
        self.assertTrue([x for x in M.API.get_drafts(c, {}) if x.get("id") == r["draft_id"]], "still in Drafts after a failed resend")
        c.close()

    def test_global_search(self):
        c = M.db()
        M.API.post_note_save(c, {"title": "Zebra plan", "body": "stripes"})
        M.API.post_task_save(c, {"title": "Feed the zebra", "list_id": 1})
        r = M.API.get_search(c, {"q": "zebra"})
        self.assertEqual(([n["title"] for n in r["notes"]], [k["title"] for k in r["tasks"]]), (["Zebra plan"], ["Feed the zebra"]))
        self.assertEqual(M.API.get_search(c, {"q": "z"}), {})
        c.close()


class Groups(unittest.TestCase):
    def test_group_crud_and_suggest(self):
        c = M.db()
        a = M.API.post_contact_save(c, {"name": "Ana G", "email": "ana.g@x.example", "book_id": 1})["id"]
        b = M.API.post_contact_save(c, {"name": "Bob G", "email": "bob.g@x.example", "book_id": 1})["id"]
        gid = M.API.post_group_save(c, {"name": "Drill Team", "color": "#ff0000", "members": [a, b]})["id"]
        with self.assertRaises(ValueError):
            M.API.post_group_save(c, {"name": "drill team"})  # duplicate name, case-insensitive
        self.assertEqual({x["id"] for x in M.API.get_contacts(c, {"group": gid})}, {a, b})
        sug = M.API.get_suggest(c, {"q": "drill"})
        self.assertEqual([m["email"] for m in sug[0]["members"]], ["ana.g@x.example", "bob.g@x.example"])
        M.API.post_group_save(c, {"id": gid, "name": "Drill Team B", "members": [a]})
        self.assertEqual([g["n"] for g in M.API.get_groups(c, {}) if g["id"] == gid], [1])
        M.API.post_group_members(c, {"group_id": gid, "contact_ids": [b], "add": True})
        M.API.post_contact_delete(c, {"ids": [b]})
        self.assertEqual([g["members"] for g in M.API.get_groups(c, {}) if g["id"] == gid], [[a]])
        M.API.post_group_delete(c, {"id": gid})
        self.assertFalse([g for g in M.API.get_groups(c, {}) if g["id"] == gid])
        self.assertTrue(c.execute("SELECT 1 FROM contacts WHERE id=?", (a,)).fetchone(), "deleting a group keeps its contacts")
        c.close()


class Tools(unittest.TestCase):
    def test_unsub_methods(self):
        t = M.unsub_targets("<mailto:u@x.com?subject=bye>, <https://x.com/u?a=1>")
        self.assertEqual((t["mailto"], t["https"]), ("mailto:u@x.com?subject=bye", "https://x.com/u?a=1"))
        self.assertEqual(M.unsub_method({"unsub": "<https://x.com/u>", "post": 1}), "one-click")
        self.assertEqual(M.unsub_method({"unsub": "<https://x.com/u>", "post": 0}), "link")
        self.assertEqual(M.unsub_method({"unsub": "<http://x.com/u>, <mailto:a@b.c>", "post": 1}), "email")  # one-click needs HTTPS

    def test_auto_unsub_skips_kept_link_and_spam(self):
        c = M.db(); inbox = M.local_folder(c, "inbox"); acc = M.local_account(c)["id"]
        raw = lambda frm, subj, extra: (f"From: {frm}\r\nSubject: {subj}\r\nList-Unsubscribe: {extra}\r\n\r\nhi").encode()
        a = M.store_message(c, acc, inbox["id"], None, raw("Kept <k@k.example>", "news", "<mailto:k@k.example>"), [])
        b = M.store_message(c, acc, inbox["id"], None, raw("Page <p@p.example>", "news", "<https://p.example/u>"), [])
        d = M.store_message(c, acc, inbox["id"], None, raw("Scam <s@s.example>", "YOU WON THE LOTTERY!!! CLAIM YOUR PRIZE", "<mailto:s@s.example>"), [])
        c.execute("UPDATE subscriptions SET status='keep' WHERE key='from:k@k.example'"); c.commit()
        called = []
        orig = M.do_unsubscribe; M.do_unsubscribe = lambda c_, key, purge=False: called.append(key)
        try:
            M.auto_unsubscribe(c, [a, b, d])
        finally:
            M.do_unsubscribe = orig
        self.assertEqual(called, [])

    def test_purge_similar_domain_and_guards(self):
        c = M.db(); inbox = M.local_folder(c, "inbox"); trash = M.local_folder(c, "trash")["id"]; acc = M.local_account(c)["id"]
        put = lambda frm, star=False, lu="": M.store_message(c, acc, inbox["id"], None, (f"From: {frm}\r\nSubject: s\r\n" + (f"List-Unsubscribe: {lu}\r\n" if lu else "") + "\r\nx").encode(), ["\\Flagged"] if star else [])
        a = put("D <d@news.deals.example>", lu="<mailto:u@deals.example>"); b = put("O <o@deals.example>"); s_ = put("S <s@deals.example>", star=True)
        g = put("N <n@gmail.com>", lu="<mailto:u@gmail.com>"); f = put("F <f@gmail.com>"); c.commit()
        r = M.purge_similar(c, c.execute("SELECT * FROM subscriptions WHERE key='from:d@news.deals.example'").fetchone())
        self.assertEqual((r["scope"], r["domain"]), ("domain", "deals.example"))
        loc = lambda i: c.execute("SELECT folder_id FROM messages WHERE id=?", (i,)).fetchone()[0]
        self.assertEqual([loc(a) == trash, loc(b) == trash, loc(s_) == trash], [True, True, False])
        r = M.purge_similar(c, c.execute("SELECT * FROM subscriptions WHERE key='from:n@gmail.com'").fetchone())
        self.assertEqual(r["scope"], "sender"); self.assertTrue(loc(g) == trash); self.assertFalse(loc(f) == trash); c.commit(); c.close()

    def test_spam_score(self):
        c = M.db(); inbox = M.local_folder(c, "inbox"); acc = M.local_account(c)["id"]
        bad = M.store_message(c, acc, inbox["id"], None, b"From: X <x@scam.example>\r\nSubject: YOU WON THE LOTTERY!!!\r\nX-Spam-Flag: YES\r\n\r\nwire transfer", [])
        ok = M.store_message(c, acc, inbox["id"], None, b"From: Boss <boss@corp.example>\r\nSubject: Agenda\r\n\r\nsee you", [])
        c.commit()
        ids = [r["id"] for r in M.spam_scan(c, [inbox["id"]], 5)]
        self.assertIn(bad, ids); self.assertNotIn(ok, ids)

    def test_mutf7_roundtrip(self):
        for raw, txt in [("Facturaci&APM-n", "Facturación"), ("&AOk-t&AOk-", "été"), ("&ZeVnLIqe-", "日本語"), ("A&-B", "A&B")]:
            self.assertEqual(M.decode_mutf7(raw), txt); self.assertEqual(M.encode_mutf7(txt), raw)

    def test_list_status_parse(self):
        class FakeIMAP:
            untagged_responses = {}
            def _simple_command(self, *a):
                self.untagged_responses = {
                    "LIST": [b'(\\HasNoChildren) "/" INBOX', b'(\\HasNoChildren \\Sent) "/" "Sent Items"', b'(\\HasNoChildren) "/" Facturaci&APM-n'],
                    "STATUS": [b'INBOX (MESSAGES 12 UIDNEXT 40 UIDVALIDITY 7 UNSEEN 3)', b'"Sent Items" (MESSAGES 5 UIDNEXT 6 UIDVALIDITY 7 UNSEEN 0)',
                               b'Facturaci&APM-n (MESSAGES 1 UIDNEXT 2 UIDVALIDITY 9 UNSEEN 1)']}
                return "OK", [b"done"]
            def _untagged_response(self, typ, dat, name):
                return typ, self.untagged_responses.pop(name, [None])
        im = M.Imap.__new__(M.Imap); im.m = FakeIMAP(); im.caps = {"IMAP4REV1", "LIST-STATUS"}
        fs = {f["path"]: f for f in im.list_status()}
        self.assertEqual(fs["INBOX"]["status"]["UNSEEN"], 3); self.assertEqual(fs["Sent Items"]["role"], "sent")
        self.assertEqual(fs["Facturación"]["status"]["UIDVALIDITY"], 9)
        im.caps = {"IMAP4REV1"}; self.assertIsNone(im.list_status())


if __name__ == "__main__":
    unittest.main(verbosity=2)
