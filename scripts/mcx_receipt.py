#!/usr/bin/env python3
"""Validate and write the MCX per-slot receipt ledger."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import tempfile
from pathlib import Path
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")
SCHEMA = "za-mcx-receipts/1"
MAX_SLOTS = 200
SLOT_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$")


def validate_slot(slot: str, mode: str) -> str | None:
    if mode not in {"live", "test"}:
        raise ValueError("mode must be 'live' or 'test'")
    if mode == "test" and not slot:
        return None
    if not slot:
        raise ValueError("live runs require the intended slot input")
    if not SLOT_RE.fullmatch(slot):
        raise ValueError("slot must be YYYY-MM-DDTHH:MM in IST")
    try:
        parsed = dt.datetime.strptime(slot, "%Y-%m-%dT%H:%M")
    except ValueError as exc:
        raise ValueError("slot is not a valid calendar date and time") from exc
    if parsed.strftime("%Y-%m-%dT%H:%M") != slot:
        raise ValueError("slot is not canonical YYYY-MM-DDTHH:MM")
    return slot


def write_receipt(path: str | Path, slot: str, run_id: str, note: str,
                  now: dt.datetime | None = None, keep: int = MAX_SLOTS) -> dict:
    validate_slot(slot, "live")
    if not run_id:
        raise ValueError("run_id is required")
    if note not in {"wrote mcx.json", "no change"}:
        raise ValueError("note must be 'wrote mcx.json' or 'no change'")
    timestamp = now or dt.datetime.now(IST)
    if timestamp.tzinfo is None:
        raise ValueError("write timestamp must be timezone-aware")
    timestamp = timestamp.astimezone(IST).replace(microsecond=0)

    target = Path(path)
    if target.exists():
        with target.open(encoding="utf-8") as handle:
            doc = json.load(handle)
        if doc.get("schema") != SCHEMA or not isinstance(doc.get("slots"), dict):
            raise ValueError("existing receipt ledger has an unsupported schema")
    else:
        doc = {"schema": SCHEMA, "slots": {}}
    doc["slots"][slot] = {
        "run_id": str(run_id),
        "written_at": timestamp.isoformat(timespec="seconds"),
        "note": note,
    }
    ordered = sorted(doc["slots"])
    doc["slots"] = {key: doc["slots"][key] for key in ordered[-keep:]}

    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=f".{target.name}.", dir=target.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(doc, handle, indent=2, ensure_ascii=False)
            handle.write("\n")
        os.replace(temp_name, target)
    except Exception:
        try:
            os.unlink(temp_name)
        except FileNotFoundError:
            pass
        raise
    return doc["slots"][slot]


def main() -> int:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    check = sub.add_parser("validate")
    check.add_argument("--mode", required=True)
    check.add_argument("--slot", default="")
    write = sub.add_parser("write")
    write.add_argument("--path", required=True)
    write.add_argument("--slot", required=True)
    write.add_argument("--run-id", required=True)
    write.add_argument("--note", required=True, choices=("wrote mcx.json", "no change"))
    args = parser.parse_args()
    try:
        if args.command == "validate":
            validate_slot(args.slot, args.mode)
            print("slot valid" if args.slot else "test mode without slot, no receipt")
        else:
            entry = write_receipt(args.path, args.slot, args.run_id, args.note)
            print(json.dumps(entry, sort_keys=True))
    except (ValueError, json.JSONDecodeError, OSError) as exc:
        print(f"MCX receipt error: {exc}", file=os.sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
