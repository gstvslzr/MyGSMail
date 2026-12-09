#!/usr/bin/env python3
"""Build MyGSMail web UI: src/shell.html + src/NN-*.js  ->  web/index.html (single self-contained file)."""
import glob, os
ROOT = os.path.dirname(os.path.abspath(__file__))
shell = open(os.path.join(ROOT, "src", "shell.html"), encoding="utf-8").read()
js = "\n".join(open(f, encoding="utf-8").read() for f in sorted(glob.glob(os.path.join(ROOT, "src", "[0-9][0-9]-*.js"))))
js = "(() => {\n" + js + "\n})();"
os.makedirs(os.path.join(ROOT, "web"), exist_ok=True)
out = os.path.join(ROOT, "web", "index.html")
open(out, "w", encoding="utf-8").write(shell.replace("/*SCRIPT*/", js))
print("wrote", out, os.path.getsize(out), "bytes")
