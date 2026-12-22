"""Release checks and minification. Operate on a temporary copy only."""
import base64
import hashlib
import io
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

PRIVATE = set("""genre-v2.npz author-model.npz genre-installed.json genre-training.json
oa-genre-database.json community-genre.json author-pack.bin oa-personal-genres.json
genre-learning.json vectors.jsonl references.json profiles.json review.html app-config.json
session.json .session-key release-signing.key library.sqlite3 source-cache.sqlite""".split())


def audit(folder):
    for p in folder.rglob("*"):
        name = p.name.lower()
        if name in PRIVATE or name.startswith(".env") or name.endswith((".key", ".p12", ".p8", ".jsonl", ".sqlite", ".sqlite3", ".map")):
            raise ValueError(f"Private or development file in build: {p}")
        if p.is_symlink() and not p.resolve().is_relative_to(folder.resolve()):
            raise ValueError(f"Link outside build: {p}")
        if p.is_file() and name.endswith((".onnx", ".npz", ".wasm")) and p.stat().st_size < 1024 and (p.stat().st_size == 0 or p.read_bytes().startswith(b"version https://git-lfs.")):
            raise ValueError(f"Missing model or Git LFS data: {p}")


def esbuild():
    path = Path(os.environ.get("OA_ESBUILD", Path.cwd().parent/"tools/bin/esbuild"))
    if not path.is_file():
        import certifi
        url = "https://registry.npmjs.org/@esbuild/darwin-arm64/-/darwin-arm64-0.25.0.tgz"
        with urllib.request.urlopen(url, context=ssl.create_default_context(cafile=certifi.where()), timeout=45) as response:
            raw = response.read()
        if base64.b64encode(hashlib.sha512(raw).digest()).decode() != "mVwdUb5SRkPayVadIOI78K7aAnPamoeFR2bT5nszFUZ9P8UpK4ratOdYbZZXYSqPKMHfS1wdHCJk1P1EZpRdvw==":
            raise ValueError("esbuild integrity check failed")
        path.parent.mkdir(parents=True, exist_ok=True)
        with tarfile.open(fileobj=io.BytesIO(raw)) as archive:
            path.write_bytes(archive.extractfile("package/bin/esbuild").read())
        path.chmod(0o755)
    if subprocess.check_output([path, "--version"], text=True).strip() != "0.25.0":
        raise ValueError("Expected esbuild 0.25.0")
    return path


def pack():
    binary = esbuild()
    with tempfile.TemporaryDirectory(prefix="oa-web-") as tmp:
        web = Path(tmp)/"src"
        shutil.copytree("src", web, ignore=shutil.ignore_patterns("models",".git",".DS_Store","._*",".claude-flow"))
        audit(web)
        files = [p for p in web.rglob("*") if p.suffix in (".css",".js",".mjs") and
                 "vendor" not in p.parts and p.name != "genre-taxonomy.js"]
        subprocess.run([binary,*files,"--outdir="+str(web),"--outbase="+str(web),"--allow-overwrite",
                        "--minify","--charset=utf8","--legal-comments=none","--target=es2022","--log-level=error"],check=True)
        subprocess.run([binary,web/"main.js","--bundle","--format=esm","--target=es2022","--log-level=error"],
                       stdout=subprocess.DEVNULL,check=True)
        subprocess.run([sys.executable,"installer/pack_web.py",web,"webbundle.py"],check=True)
