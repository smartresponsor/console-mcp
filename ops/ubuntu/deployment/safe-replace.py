#!/usr/bin/python3
"""Retired atomic-replacement prototype. No runtime mutation authority."""
import json
import sys


def replace(request):
    # Directory relocation after validation is still exploitable in the
    # historical prototype. No environment variable can enable this operator.
    raise RuntimeError("Atomic replacement prototype is disabled until filesystem confinement is independently proven")


if __name__ == "__main__":
    print(json.dumps({"ok":False,"error":"Atomic replacement prototype is disabled until filesystem confinement is independently proven"}))
    sys.exit(1)
