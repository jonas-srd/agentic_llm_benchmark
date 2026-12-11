import ast
from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from preprocessing import prepare as p


def case(primary="", secondary=None):
    return {"Patient_Case": {
        "Patient_Factor": {
            "Demographics": "Adult", "History": ["Pain since yesterday"],
            "Symptoms": {"Primary_Symptom": primary, "Secondary_Symptoms": secondary or []},
            "Past_Medical_History": "", "Social_History": "", "Review_of_Systems": "",
        },
        "Physical_Examination": [], "Test_Results": {"Laboratory": [], "Imaging": []},
    }}


class PreprocessingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.raw = self.root / "raw.jsonl"
        self.out = self.root / "structured.jsonl"
        self.rows = [{"id": 8, "facts": ["Adult with joint pain.", "Onset yesterday."],
                      "answer": "REFERENCE_SENTINEL", "options": {"A": "OPTION_SENTINEL"},
                      "explanation": "EXPLANATION_SENTINEL", "Image_URL": "image-metadata"}]
        self.write(self.raw, self.rows)

    def write(self, path, rows):
        path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")

    def args(self, *extra):
        return p.parser().parse_args(["structure", "--input", str(self.raw), "--output", str(self.out), "--dataset", "mediq", *extra])

    def test_original_prompts_preserved_and_notebook_has_no_outputs(self):
        notebook = json.loads((p.ROOT / "upstream/Data_Processing.ipynb").read_text(encoding="utf-8"))
        for index, name, variable in [(3, "structure", "PROMPT"), (9, "repair", "PROMPT_CHECK")]:
            tree = ast.parse("".join(notebook["cells"][index]["source"]))
            value = next(ast.literal_eval(n.value) for n in tree.body if isinstance(n, ast.Assign) and n.targets[0].id == variable)
            self.assertEqual(value, p.prompt(name))
        for cell in notebook["cells"]:
            if cell["cell_type"] == "code":
                self.assertEqual(cell["outputs"], [])
                self.assertIsNone(cell["execution_count"])

    def test_dry_run_does_not_call_model_or_write_files(self):
        with patch.object(p, "urlopen", side_effect=AssertionError("Unexpected network")):
            result = p.run(self.args())
        self.assertEqual(result["model_requests"], 1)
        self.assertEqual(result["mode"], "dry-run")
        self.assertFalse(self.out.exists())
        self.assertFalse(Path(str(self.out) + ".manifest.json").exists())

    def test_structure_preserves_metadata_but_does_not_send_it(self):
        def fake(payload):
            for forbidden in ("REFERENCE_SENTINEL", "OPTION_SENTINEL", "EXPLANATION_SENTINEL", "image-metadata"):
                self.assertNotIn(forbidden, payload["input"])
            self.assertIn("Adult with joint pain. Onset yesterday.", payload["input"])
            self.assertEqual(payload["temperature"], 0.2)
            return "<think>discarded model output</think>\n```json\n" + json.dumps(case("Joint pain")) + "\n```"
        result = p.run(self.args("--execute"), fake)
        output = p.read_rows(self.out)[0]
        self.assertEqual({k: output[k] for k in self.rows[0]}, self.rows[0])
        self.assertEqual(output["Patient_Case"], case("Joint pain")["Patient_Case"])
        self.assertEqual(result["model_calls"], 1)
        manifest = json.loads(Path(str(self.out) + ".manifest.json").read_text())
        self.assertEqual(manifest["status"], "complete")
        self.assertEqual(manifest["output_sha256"], p.sha256(self.out.read_bytes()))
        self.assertNotIn("discarded model output", self.out.read_text())

    def test_invalid_json_retries_without_dropping_cases(self):
        replies = iter(["not JSON", json.dumps(case())])
        result = p.run(self.args("--execute"), lambda _: next(replies))
        self.assertEqual(result["model_calls"], 2)
        self.assertEqual(len(p.read_rows(self.out)), 1)

    def test_failed_conversion_is_marked_and_does_not_publish_partial_cases(self):
        self.write(self.raw, self.rows + [dict(self.rows[0], id=9)])
        replies = iter([json.dumps(case()), "{}", "{}", "{}"])
        with self.assertRaisesRegex(ValueError, "Case 9"):
            p.run(self.args("--execute"), lambda _: next(replies))
        self.assertEqual(self.out.read_text(), "")
        manifest = json.loads(Path(str(self.out) + ".manifest.json").read_text())
        self.assertEqual(manifest["status"], "failed")
        self.assertEqual(manifest["model_calls"], 4)

    def test_duplicate_ids_and_incomplete_facts_rejected_before_requests(self):
        self.write(self.raw, self.rows + [dict(self.rows[0], id="8")])
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            p.run(self.args("--execute"), lambda _: self.fail("model called"))
        self.write(self.raw, [dict(self.rows[0], facts=[])])
        with self.assertRaisesRegex(ValueError, "facts"):
            p.run(self.args("--execute"), lambda _: self.fail("model called"))
        self.assertFalse(self.out.exists())

    def test_existing_output_is_never_overwritten(self):
        self.out.write_text("existing data", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "already exists"):
            p.run(self.args("--execute"), lambda _: self.fail("model called"))
        self.assertEqual(self.out.read_text(), "existing data")

    def test_repair_joins_by_id_and_only_fills_empty_symptoms(self):
        structured = self.root / "before.jsonl"
        before = [{"id": 9, **case("Keep this symptom")}, {"id": 8, **case("Known primary symptom")}]
        self.write(structured, before)
        self.write(self.raw, self.rows + [dict(self.rows[0], id=9, facts=["UNSELECTED_FACT"])])
        generated = case("Should not replace primary", ["Fatigue"])
        generated["Patient_Case"]["Patient_Factor"]["History"] = ["Must not replace history"]
        def fake(payload):
            self.assertNotIn("UNSELECTED_FACT", payload["input"])
            self.assertNotIn("REFERENCE_SENTINEL", payload["input"])
            return json.dumps(generated)
        args = p.parser().parse_args(["repair", "--input", str(structured), "--original", str(self.raw),
                                     "--output", str(self.out), "--dataset", "mediq", "--ids", "8", "--execute"])
        p.run(args, fake)
        expected = deepcopy(before)
        expected[1]["Patient_Case"]["Patient_Factor"]["Symptoms"]["Secondary_Symptoms"] = ["Fatigue"]
        self.assertEqual(p.read_rows(self.out), expected)
        self.assertEqual(p.read_rows(structured), before)

    def test_unknown_repair_id_is_an_error(self):
        self.write(self.raw, [{"id": 8, **case(), "facts": ["Adult"]}])
        args = p.parser().parse_args(["repair", "--input", str(self.raw), "--original", str(self.raw),
                                     "--output", str(self.out), "--dataset", "nejm", "--ids", "99"])
        with self.assertRaisesRegex(ValueError, "IDs missing"):
            p.run(args)

    def test_schema_rejects_missing_fields_and_injected_metadata(self):
        invalid = case()
        del invalid["Patient_Case"]["Test_Results"]["Imaging"]
        with self.assertRaises(ValueError):
            p.parse_response(json.dumps(invalid))
        invalid = dict(case(), id=100, answer="Injected")
        with self.assertRaises(ValueError):
            p.parse_response(json.dumps(invalid))

    def test_index_preserves_content_and_refuses_existing_ids(self):
        raw = [{"facts": ["First"]}, {"facts": ["Second"]}]
        self.write(self.raw, raw)
        args = p.parser().parse_args(["index", "--input", str(self.raw), "--output", str(self.out)])
        p.run(args)
        self.assertEqual(p.read_rows(self.out), [dict(row, id=i) for i, row in enumerate(raw)])
        args.input = self.out
        args.output = self.root / "next.jsonl"
        with self.assertRaisesRegex(ValueError, "existing IDs"):
            p.run(args)

    def test_nejm_uses_numbered_facts_without_dropping_last_clinical_fact(self):
        self.assertEqual(p.source_text(self.rows[0], "nejm"), "1. Adult with joint pain.\n2. Onset yesterday.\n")

    def test_missing_api_key_never_makes_request(self):
        with patch.dict("os.environ", {}, clear=True), patch.object(p, "urlopen", side_effect=AssertionError("Unexpected network")):
            with self.assertRaisesRegex(ValueError, "DEEPINFRA_API_KEY"):
                p.generate({})


if __name__ == "__main__":
    unittest.main()
