"""Imported before `server` by the tests that start the program's server: the account settings of the real project folder (payment/app-config.json,
the owner's own "enforce" switch) must never decide whether an unrelated endpoint test gets 402, so the tests get an empty folder of their own."""
import atexit
import os
import shutil
import tempfile

if not os.environ.get("OA_PAYMENT_DIR"):
    _folder = tempfile.mkdtemp(prefix="oa-tests-payment-")
    os.environ["OA_PAYMENT_DIR"] = _folder
    os.environ.pop("OA_ACCOUNT_ENFORCE", None)
    atexit.register(shutil.rmtree, _folder, True)

# The real defaults are strict (no sign-in code on the screen, no free test payment). These tests walk the whole flow and read the code from the reply,
# so they switch the sandbox on for this process; the strict defaults have their own test (test_payment.StrictDefaultsTests).
from payment import config as _payment_config  # noqa: E402

_payment_config.DEFAULTS["dev_show_code"] = True
os.environ.setdefault("OA_ALLOW_TESTPAY", "1")
