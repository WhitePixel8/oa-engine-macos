from pathlib import Path
import json, re
cfg=json.loads(Path('payment/app-config.json').read_text())
assert cfg['enforce'] is True and re.fullmatch(r'https://[a-zA-Z0-9.-]+',cfg['server_url'])
Path('payment/shipped.py').write_text(f"ENFORCE = True\nSERVER_URL = {cfg['server_url']!r}\nOFFLINE_GRACE_DAYS = {int(cfg.get('offline_grace_days',7))}\n")
