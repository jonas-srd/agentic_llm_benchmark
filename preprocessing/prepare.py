"""Structure source facts with DeepSeek, repair missing symptoms, or assign IDs.

Run from the repository root: python -m preprocessing.prepare --help
Only Python's standard library is needed. See README.md and upstream/LICENSE.
"""

import argparse
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sys
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

VERSION = "medclarify-preprocessing-port-v1"
MODEL = "deepseek-ai/DeepSeek-R1-0528"
ENDPOINT = f"https://api.deepinfra.com/v1/inference/{MODEL}"
ROOT = Path(__file__).parent


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def read_rows(path, require_ids=True):
    rows = [json.loads(line) for line in Path(path).read_text(encoding="utf-8-sig").splitlines() if line.strip()]
    if not rows or any(not isinstance(row, dict) for row in rows):
        raise ValueError("Input must contain JSON objects, one per line")
    if require_ids:
        ids = []
        for row in rows:
            value = row.get("id")
            if isinstance(value, bool) or not isinstance(value, (str, int)) or not str(value).strip():
                raise ValueError("Every case requires a nonempty string or integer id")
            ids.append(str(value))
        if len(set(ids)) != len(ids):
            raise ValueError("Duplicate case IDs")
    return rows


def source_text(row, dataset):
    # Explicit allowlist: never send answer, options, or explanation to the model.
    facts = row.get("facts")
    if not isinstance(facts, list) or not facts or any(not isinstance(f, str) or not f.strip() for f in facts):
        raise ValueError(f"Case {row.get('id')}: facts must be a nonempty list of strings")
    if dataset == "nejm":
        return "".join(f"{i}. {fact}\n" for i, fact in enumerate(facts, 1))
    return " ".join(facts)


def prompt(name):
    return (ROOT / "prompts" / f"{name}.txt").read_text(encoding="utf-8")


def request_payload(system, user):
    # Exact str-output template and generation parameters from upstream utils.py.
    prefix = "You must use <think> tags.\nBUT: Keep your thinking under 50 words.\nFormat:\n<think>[Brief thinking here, max 50 words]</think>\n[JSON or TEXT answer here]"
    suffix = "\nRemember to STRICTLY keep your thinking short under 50 words."
    return {
        "input": f"<｜begin▁of▁sentence｜>{prefix}{system}<｜User｜>{user}{suffix}<｜Assistant｜>",
        "temperature": 0.2,
        "max_new_tokens": 2500,
    }


def generate(payload):
    key = os.environ.get("DEEPINFRA_API_KEY")
    if not key:
        raise ValueError("DEEPINFRA_API_KEY is required with --execute")
    request = Request(ENDPOINT, data=json.dumps(payload).encode("utf-8"), headers={
        "Authorization": f"Bearer {key}", "Content-Type": "application/json",
    }, method="POST")
    try:
        with urlopen(request, timeout=180) as response:
            result = json.load(response)
    except HTTPError as exc:
        # Do not log request/response bodies or credentials.
        raise RuntimeError(f"DeepInfra HTTP {exc.code}; no automatic network retry") from None
    except (URLError, TimeoutError):
        raise RuntimeError("DeepInfra connection failed; no automatic network retry") from None
    try:
        text = result["results"][0]["generated_text"]
        if not isinstance(text, str):
            raise TypeError
        return text
    except (KeyError, IndexError, TypeError):
        raise RuntimeError("DeepInfra returned an unexpected response format") from None


def validate_case(value):
    def obj(parent, key):
        child = parent.get(key)
        if not isinstance(child, dict):
            raise ValueError(f"Missing or invalid object: {key}")
        return child

    def field(parent, key, kind):
        value = parent.get(key)
        if not isinstance(value, kind) or (kind is list and any(not isinstance(v, str) for v in value)):
            raise ValueError(f"Missing or invalid field: {key}")

    if not isinstance(value, dict):
        raise ValueError("Model result must be a JSON object")
    case = obj(value, "Patient_Case")
    factor = obj(case, "Patient_Factor")
    for key in ("Demographics", "Past_Medical_History", "Social_History", "Review_of_Systems"):
        field(factor, key, str)
    field(factor, "History", list)
    symptoms = obj(factor, "Symptoms")
    field(symptoms, "Primary_Symptom", str)
    field(symptoms, "Secondary_Symptoms", list)
    field(case, "Physical_Examination", list)
    tests = obj(case, "Test_Results")
    for key in ("Laboratory", "Imaging"):
        field(tests, key, list)
    # Return only schema fields; reject additions instead of silently losing facts.
    expected = ((case, {"Patient_Factor", "Physical_Examination", "Test_Results"}),
                (factor, {"Demographics", "History", "Symptoms", "Past_Medical_History", "Social_History", "Review_of_Systems"}),
                (symptoms, {"Primary_Symptom", "Secondary_Symptoms"}),
                (tests, {"Laboratory", "Imaging"}))
    if any(set(data) != keys for data, keys in expected):
        raise ValueError("Unexpected Patient_Case fields; review model output")
    return case


def parse_response(text):
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()
    match = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", text, flags=re.DOTALL)
    value = json.loads(match.group(1) if match else text)
    if not isinstance(value, dict) or set(value) != {"Patient_Case"}:
        raise ValueError("Expected only Patient_Case in model output")
    return validate_case(value)


def repaired_case(original, generated):
    """Apply only empty symptom fields; all other source content is immutable."""
    result = deepcopy(original)
    before = result["Patient_Factor"]["Symptoms"]
    after = generated["Patient_Factor"]["Symptoms"]
    for field in ("Primary_Symptom", "Secondary_Symptoms"):
        if not before[field]:
            before[field] = after[field]
    return result


def parser():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("operation", choices=("structure", "repair", "index", "validate"))
    cli.add_argument("--input", type=Path, required=True)
    cli.add_argument("--output", type=Path, help="New JSONL path; never overwritten")
    cli.add_argument("--dataset", choices=("nejm", "mediq", "medqa"))
    cli.add_argument("--original", type=Path, help="Raw facts JSONL for repair; joined by id")
    cli.add_argument("--ids", nargs="+", help="Explicit case IDs to repair")
    cli.add_argument("--execute", action="store_true", help="Allow paid model requests; default is offline validation")
    cli.add_argument("--attempts", type=int, default=3, choices=(1, 2, 3), help="Maximum attempts per invalid model JSON (default: 3)")
    return cli


def run(args, generator=generate):
    rows = read_rows(args.input, require_ids=args.operation != "index")
    if args.operation == "validate":
        for row in rows:
            validate_case(row)
        return {"validated_cases": len(rows)}
    if args.output is None:
        raise ValueError("--output is required")
    manifest_path = Path(str(args.output) + ".manifest.json")
    if args.output.exists() or manifest_path.exists():
        raise ValueError("Output or manifest already exists; choose a new path")
    jobs = []
    original_rows = None
    if args.operation in ("structure", "repair"):
        if not args.dataset:
            raise ValueError("--dataset is required for model preprocessing")
        system = prompt("structure" if args.operation == "structure" else "repair")
        selected = {str(row["id"]) for row in rows}
        if args.operation == "repair":
            if not args.original or not args.ids:
                raise ValueError("repair requires --original and explicit --ids")
            selected = set(args.ids)
            original_rows = {str(row["id"]): row for row in read_rows(args.original)}
            if not selected <= {str(row["id"]) for row in rows} or not selected <= original_rows.keys():
                raise ValueError("Repair IDs missing from input or original cases")
            for row in rows:
                validate_case(row)
        for i, row in enumerate(rows):
            if str(row["id"]) not in selected:
                continue
            original = original_rows[str(row["id"])] if original_rows is not None else row
            user = source_text(original, args.dataset)
            if args.operation == "repair":
                user = f'<report>: {json.dumps({"Patient_Case": row["Patient_Case"]}, ensure_ascii=False)}\n\n <original_case>: {user}'
            jobs.append((i, request_payload(system, user)))
        if not args.execute:
            return {"mode": "dry-run", "cases": len(rows), "model_requests": len(jobs),
                    "maximum_requests_including_invalid_json_retries": len(jobs) * args.attempts,
                    "model": MODEL, "output_written": False}
    elif any("id" in row for row in rows):
        raise ValueError("index only accepts rows without IDs; existing IDs must be preserved")

    # Reserve both paths before any paid request; interrupted jobs cannot look complete.
    args.output.parent.mkdir(parents=True, exist_ok=True)
    manifest = {
        "pipeline": VERSION, "operation": args.operation, "dataset": args.dataset,
        "started_at": datetime.now(timezone.utc).isoformat(), "status": "running",
        "input_sha256": sha256(args.input.read_bytes()), "cases": len(rows),
        "code_sha256": sha256(Path(__file__).read_bytes()),
        "upstream": json.loads((ROOT / "upstream" / "provenance.json").read_text(encoding="utf-8")),
    }
    if original_rows is not None:
        manifest["original_sha256"] = sha256(args.original.read_bytes())
    if jobs:
        manifest.update(model=MODEL, endpoint=ENDPOINT, temperature=0.2, max_new_tokens=2500,
                        prompt_sha256=sha256(system.encode("utf-8")), attempts_limit=args.attempts,
                        requests=[{"id": rows[i]["id"], "payload_sha256": sha256(json.dumps(payload).encode("utf-8"))} for i, payload in jobs])
    with manifest_path.open("x", encoding="utf-8") as handle:
        handle.write(json.dumps(manifest, indent=2) + "\n")
    attempts = 0
    try:
        with args.output.open("x", encoding="utf-8", newline="\n") as output:
            result = deepcopy(rows)
            if args.operation == "index":
                result = [dict(row, id=i) for i, row in enumerate(rows)]
            for i, payload in jobs:
                for attempt in range(args.attempts):
                    attempts += 1
                    text = generator(payload)
                    try:
                        case = parse_response(text)
                        break
                    except (ValueError, TypeError):
                        if attempt + 1 == args.attempts:
                            raise ValueError(f"Case {rows[i]['id']}: invalid model JSON after {args.attempts} attempts") from None
                if args.operation == "repair":
                    case = repaired_case(rows[i]["Patient_Case"], case)
                result[i]["Patient_Case"] = case
            # Keep metadata locally, never accept model-supplied IDs/reference answers.
            for row in result:
                output.write(json.dumps(row, ensure_ascii=False) + "\n")
        manifest.update(status="complete", output_sha256=sha256(args.output.read_bytes()), model_calls=attempts)
    except BaseException:
        manifest.update(status="failed", model_calls=attempts)
        raise
    finally:
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return {"status": "complete", "cases": len(rows), "model_calls": attempts, "output": str(args.output)}


def main():
    args = parser().parse_args()
    try:
        print(json.dumps(run(args), indent=2))
    except (ValueError, RuntimeError, OSError) as exc:
        print(f"Preprocessing failed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
