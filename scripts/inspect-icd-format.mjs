import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseDoctorReply } from "../apps/backend/src/domain/agents.ts";
import {
  ICD_PROMPT,
  IcdQuestion,
  IcdFinal,
  checkIcdDiagnosis,
  loadIcdCatalogue,
  updateIcdState,
} from "../apps/backend/src/domain/icd-doctor.ts";

// Inspect the saved failing turn against its actual preceding interview state.
// No answer is regenerated and the inspection makes no network or database writes.
export function inspectIcdFormat(db) {
  const rows = db
    .prepare(
      `select r.run_id,r.doctor_model,r.error,c.sequence,c.role,c.response_json,
      s.candidates_json,s.branches_json,x.patient_answer,x.released_image_ids_json
    from llm_runs r join llm_calls c using(run_id)
    left join llm_icd_snapshots s on s.run_id=r.run_id and s.after_answer=c.sequence/2-1
    left join llm_rounds x on x.run_id=r.run_id and x.round_number=c.sequence/2
    where r.doctor_prompt_version=? and r.status='invalid_output'
      and r.error in ('doctor: invalid_structured_output','doctor: icd_status_requires_observed_evidence','doctor: icd_change_on_unknown_answer')
      and c.sequence=(select max(sequence) from llm_calls where run_id=r.run_id)
    order by r.run_id`,
    )
    .all(ICD_PROMPT.version);
  const lookup = loadIcdCatalogue();
  return rows.map((row) => {
    const round = row.sequence / 2;
    const info = {
      run_id: row.run_id,
      doctor_model: row.doctor_model,
      sequence: row.sequence,
      error: row.error,
    };
    if (
      row.role !== "doctor" ||
      !Number.isInteger(round) ||
      round > 3 ||
      (round > 0 && (!row.candidates_json || !row.patient_answer))
    )
      return { ...info, eligible: false };
    const prior = round
      ? {
          after_answer: round - 1,
          candidates: JSON.parse(row.candidates_json),
          branches: JSON.parse(row.branches_json),
        }
      : undefined;
    const answer = row.patient_answer ?? "";
    const hasImage = JSON.parse(row.released_image_ids_json ?? "[]").length > 0;
    const raw = JSON.parse(row.response_json).content;
    try {
      const turn = (round === 3 ? IcdFinal : IcdQuestion).parse(
        parseDoctorReply(raw),
      );
      const state = updateIcdState(
        prior,
        turn.updates,
        answer,
        hasImage,
        lookup,
      );
      if (round === 3) checkIcdDiagnosis(turn.diagnoses[0].diagnosis, state);
      return { ...info, eligible: true };
    } catch {
      return { ...info, eligible: false };
    }
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const db = new DatabaseSync(process.argv[2], { readOnly: true });
  try {
    console.log(JSON.stringify(inspectIcdFormat(db)));
  } finally {
    db.close();
  }
}
