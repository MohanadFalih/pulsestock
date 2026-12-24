"""Offline tests. Never load real Telegram configuration or send network requests."""
import datetime as dt
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import leila_posting as lp


class TestPosting(unittest.TestCase):
    def setUp(self):
        self.now = dt.datetime.now(lp.BAGHDAD)
        self.day = self.now.date().isoformat()
        self.plan = dict(day=self.day, status="approved", holds={}, items=[
            dict(model="Q-0016", video="قهوائي", price=64000)])
        self.product = dict(sku="Q-0016", unitPrice=64000, supplierStock=dict(
            qty=50, status="available", lastChecked=self.now.isoformat(),
            variants=[dict(color="قهوائي / Kahve", qty=50)]))
        self.live = dict(products=[self.product], ordersDetail=[])
        self.index = dict(models={}, generatedAt=self.now.isoformat())
        self.story = dict(day=self.day, kind="story", model="H-1234 / أسود")
        self.log = []

    def picks(self):
        return lp.shortlist(self.plan, self.log, self.live, self.index, {}, self.now)[0]

    def test_approval(self):
        self.assertEqual([i["model"] for i in self.picks()], ["Q-0016"])
        self.plan["status"] = "review"
        self.assertFalse(self.picks())
        self.plan.update(status="approved", day="2020-01-01")
        self.assertFalse(self.picks())
        self.plan = None
        self.assertFalse(self.picks())

    def test_price_stock_post(self):
        self.product["unitPrice"] = 69000
        self.assertFalse(self.picks())
        self.product["unitPrice"] = 64000
        self.product["supplierStock"]["variants"][0]["qty"] = 0
        self.assertFalse(self.picks())
        self.product["supplierStock"]["variants"][0]["qty"] = 50
        self.index["models"]["Q-0016"] = dict(last=self.day)
        self.assertFalse(self.picks())

    def test_conflicts(self):
        self.plan["holds"]["Q-0016"] = "wait"
        self.assertFalse(self.picks())
        self.plan["holds"].clear()
        self.plan["items"].append(dict(self.plan["items"][0],model=" q-0016 "))
        self.assertFalse(self.picks())

    def test_legacy_and_album(self):
        self.log.append(self.story)
        self.assertTrue(lp.due(self.plan,self.log,self.day))
        self.assertTrue(self.picks())
        self.assertFalse(lp.due(None,self.log,self.day))
        self.log.append(dict(day=self.day, kind="جديد", model="K-1111"))
        self.assertFalse(lp.due(self.plan,self.log,self.day))
        self.assertFalse(self.picks())

    def test_workflow(self):
        old = os.getcwd()
        with tempfile.TemporaryDirectory() as folder:
            os.chdir(folder)
            try:
                Path("scripts").symlink_to(ROOT/"scripts",target_is_directory=True)
                Path("ops").mkdir()
                Path("public/data").mkdir(parents=True)
                def write(name, obj):
                    Path(name).write_text(json.dumps(obj))
                write("ops/telegram.json", {"posting_chat_id":"fake"})
                write("public/data/live.json",self.live)
                write("public/data/posted.json",self.index)
                post = "public/data/posting.json"
                write("public/data/resale.json",dict(items=[dict(code="K-1234 / أسود",state="active",
                      price=10000,full=50000,qty=1,tmpl=2,colourId=3)]))
                def build():
                    subprocess.run(["node","--experimental-strip-types","scripts/posting_run.ts"],
                                   check=True, capture_output=True)
                fake = types.ModuleType("odoo_sync")
                fake.Odoo = lambda _: types.SimpleNamespace(kw=lambda *a,**k:[{"image_1024":"/9j/"}])
                fake.ENV_PATH = ""
                fake.load_env = lambda p: {}
                def send():
                    try:
                        runpy.run_path("scripts/posting_send.py")
                    except SystemExit as exc:
                        self.assertEqual(exc.code,0)
                with patch.dict(sys.modules,odoo_sync=fake), patch.dict(os.environ,TELEGRAM_BOT_TOKEN="dummy"), \
                        patch("urllib.request.urlopen") as http:
                    import io
                    http.side_effect = lambda *a,**k:io.BytesIO(b'{"ok":true,"result":{"date":12345}}')
                    build()
                    self.assertFalse(lp.read(post)["items"])
                    send()
                    self.assertEqual(http.call_count,1)
                    self.assertTrue(http.call_args.args[0].full_url.endswith("/sendPhoto"))
                    write(lp.PLAN,self.plan)
                    build()
                    self.assertEqual(len(lp.read(post)["items"]),1)
                    write(post,dict(lp.read(post),text="unapproved text"))
                    send()
                    self.assertEqual(http.call_count,1)
                    build()
                    send()
                    self.assertEqual(http.call_count,2)
                    self.assertTrue(http.call_args.args[0].full_url.endswith("/sendMessage"))
                    self.assertEqual(len(lp.read(post)["stories"]),1)
                    build()
                    send()
                    self.assertEqual(http.call_count,2)
            finally:
                os.chdir(old)
