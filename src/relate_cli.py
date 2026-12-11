"""Thin wrapper around the `relate` CLI (stdlib only, no Python client needed)."""
import json, os, subprocess
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, "data", "pool.rl")

def query(cypher, db=DB, max_rows=0, timeout=None, **params):
    """Run one statement with $parameters; return rows as dicts. Fails loudly.
    max_rows caps printed rows (0 = all); a capped result ends with a {"rowCap": ...} line."""
    cmd = ["relate", "query", cypher, "--database", db, "--mode", "jsonl", "--max-rows", str(max_rows)]
    if timeout: cmd += ["--timeout", timeout]
    for k, v in params.items():
        cmd += ["--param", f"{k}={json.dumps(v) if isinstance(v, (list, dict)) else v}"]
    p = subprocess.run(cmd, capture_output=True, text=True)
    if p.returncode != 0:
        raise RuntimeError(f"relate failed ({p.returncode}): {p.stdout[-800:]} {p.stderr[-800:]}")
    return [json.loads(l) for l in p.stdout.splitlines() if l.strip()]

def batched(cypher, rows, size=250, db=DB):
    """Run `UNWIND $rows AS r ...` over rows in chunks (keeps argv small)."""
    for i in range(0, len(rows), size):
        query(cypher, db=db, rows=rows[i:i + size])
