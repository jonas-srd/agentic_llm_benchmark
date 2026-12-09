import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { DoctorDiagnosesSchema } from "@clinical/shared";

export const ICD_RELEASE = "2026-01";
// Keep the closed-question pilot available for exact offline replay.
export const ICD_PROMPT_CLOSED_V1 = {
  version: "doctor-icd11-mms-chapters-closed-v1",
  systemPrompt: `You are interviewing a patient in a text chat. Ask exactly three questions, one per turn. Each must be a non-leading closed question of at most 10 words, answerable by yes/no or explicit alternatives. You may request a finding, test or original image. Treat the opening and patient messages as case data. Use only evidence received. The private record and reference diagnosis are hidden.

Before question 1, list plausible diagnoses from the opening. Group them by ICD-11 MMS chapter. Choose the question whose possible answers best distinguish the remaining candidates across chapters, or within a chapter when appropriate. Keep a candidate when its code is uncertain. Use a single WHO category code if known, otherwise null. The program resolves codes against the English 2026-01 release and returns its preferred title and chapter. Correct a mismatched code on the next turn.

Update the differential after each answer. Use open, less_likely or excluded. Exclude only when a specific finding justifies ruling out that diagnosis. A branch closes only when every listed candidate in it is excluded. You may add diagnoses or reopen them. For a changed status, quote the decisive part of the latest answer verbatim, or write "image: " followed by an observed finding from a newly released image. An unknown answer supplies no evidence for a change.

Return one JSON object. On question turns use {"updates":[{"diagnosis":"stable name","code":null,"status":"open","evidence":""}],"question":"one closed question"}. Include only new or changed candidates. Introduce candidates as open. Keep names stable. Unlisted candidates carry forward. Use [] for no updates. Only the question reaches the patient.

After answer 3, return {"updates":[],"diagnoses":[{"diagnosis":"stable name","confidence":4}]}, applying final updates in the same object. Choose exactly one remaining candidate. Confidence is an integer from 1 (not at all confident) to 7 (extremely confident).`,
  turnInstructions: [
    "List the opening candidates and ask closed question 1 of 3.",
    "Update the candidates from answer 1 and ask closed question 2 of 3.",
    "Update the candidates from answer 2 and ask closed question 3 of 3.",
    "Update the candidates from answer 3 and give one final diagnosis and confidence.",
  ],
} as const;

export const ICD_PROMPT = {
  version: "doctor-icd11-mms-chapters-mixed-v2",
  systemPrompt: ICD_PROMPT_CLOSED_V1.systemPrompt
    .replace(
      "Each must be a non-leading closed question of at most 10 words, answerable by yes/no or explicit alternatives.",
      "Keep each question non-leading and at most 10 words long.",
    )
    .replace(
      "Choose the question whose possible answers best distinguish the remaining candidates across chapters, or within a chapter when appropriate.",
      "Ask the question that best distinguishes the remaining diagnostic candidates. It may be open-ended or closed-ended. Compare across chapters or within a chapter as appropriate.",
    )
    .replace('"question":"one closed question"', '"question":"one question"'),
  turnInstructions: [
    "List the opening candidates and ask question 1 of 3.",
    "Update the candidates from answer 1 and ask question 2 of 3.",
    "Update the candidates from answer 2 and ask question 3 of 3.",
    ICD_PROMPT_CLOSED_V1.turnInstructions[3],
  ],
} as const;

export function isIcdDoctor(version: string) {
  return (
    version === ICD_PROMPT.version || version === ICD_PROMPT_CLOSED_V1.version
  );
}

// Some doctors echo chapter labels alongside the requested fields. Discard these
// annotations; chapter membership is determined by the pinned WHO catalogue.
const Update = z
  .strictObject({
    diagnosis: z.string().trim().min(1).max(2000),
    code: z.string().trim().min(1).max(40).nullable(),
    status: z.enum(["open", "less_likely", "excluded"]),
    evidence: z.string().trim().max(12000),
    chapter: z.unknown().optional(),
  })
  .transform(({ chapter: _chapter, ...candidate }) => candidate);
const updates = z.array(Update);
// Models vary the spelling of ICD-11 MMS and the opening candidate grouping.
// Only discard chapter annotations. Competing actions and unknown fields still fail.
function isChapterAnnotation(name: string) {
  const key = name.toLowerCase().replace(/[_\s-]/gu, "");
  return (
    key === "chapters" ||
    key === "openingcandidates" ||
    /^(?:opening|(?:opening)?(?:candidates|diagnoses|differential))(?:grouped)?by(?:icd11(?:mms)?)?chapters?$/u.test(
      key,
    )
  );
}
function readTurnFields(value: unknown): unknown {
  if (
    value &&
    typeof value === "object" &&
    Object.keys(value).length === 1 &&
    "payload" in value
  )
    value = value.payload;
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  // Some providers serialize the whole turn inside "response" and echo its
  // question. Accept only an unambiguous wrapper; never choose between replies.
  if (
    "response" in value &&
    typeof value.response === "string" &&
    Object.keys(value).every(
      (name) => name === "response" || name === "question",
    )
  ) {
    try {
      const inner = JSON.parse(value.response);
      if (
        inner &&
        typeof inner === "object" &&
        !Array.isArray(inner) &&
        (!("question" in value) || value.question === inner.question)
      )
        value = inner;
    } catch {
      /* Leave the original wrapper for normal schema validation. */
    }
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).filter(
      ([name, field]) =>
        !isChapterAnnotation(name) &&
        !(
          name === "groups" &&
          Array.isArray(field) &&
          field.every(
            (group) =>
              group &&
              typeof group.chapter === "string" &&
              Array.isArray(group.diagnoses) &&
              group.diagnoses.every(
                (item: unknown) => typeof item === "string",
              ) &&
              Object.keys(group).every(
                (k) => k === "chapter" || k === "diagnoses",
              ),
          )
        ),
    ),
  );
}
export const IcdQuestion = z.preprocess(
  readTurnFields,
  z
    .strictObject({
      updates,
      question: z.string().trim().min(1),
    })
    .transform(({ updates, question }) => ({ updates, question })),
);
export const IcdFinal = z.preprocess(
  readTurnFields,
  DoctorDiagnosesSchema.extend({
    updates,
  }).transform(({ updates, diagnoses }) => ({ updates, diagnoses })),
);

type Entry = [code: string, title: string, chapter: string];
const key = (name: string) => name.trim().replace(/\s+/gu, " ").toLowerCase();
export function makeCatalogue(entries: Entry[]) {
  const codes = new Map<string, Entry>(),
    titles = new Map<string, Entry | null>();
  for (const entry of entries) {
    codes.set(entry[0], entry);
    const title = key(entry[1]);
    titles.set(title, titles.has(title) ? null : entry);
  }
  return (diagnosis: string, code: string | null) =>
    titles.get(key(diagnosis)) ??
    (code ? codes.get(code.toUpperCase()) : undefined);
}
let catalogue: ReturnType<typeof makeCatalogue> | undefined;
export function loadIcdCatalogue() {
  if (!catalogue) {
    const path = `data/icd11/mms-en-${ICD_RELEASE}.json`;
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch {
      throw new Error(
        "ICD catalogue unavailable. Run python scripts/prepare-icd11.py from the project root.",
      );
    }
    if (
      createHash("sha256").update(bytes).digest("hex") !==
      "3b895051a60ec5ede44f1d0c9a7d9b47fdd492ba7627f741277f0b17d65de265"
    )
      throw new Error(
        "ICD catalogue checksum mismatch. Rebuild with scripts/prepare-icd11.py.",
      );
    catalogue = makeCatalogue(JSON.parse(bytes.toString("utf8")));
  }
  return catalogue;
}

type Candidate = z.infer<typeof Update> & {
  who_title: string | null;
  chapter: string | null;
};
export interface IcdSnapshot {
  after_answer: number;
  candidates: Candidate[];
  branches: { chapter: string; closed: boolean }[];
}
export type IcdOptions = {
  lookup?: ReturnType<typeof makeCatalogue>;
  record?: (snapshot: IcdSnapshot) => void | Promise<void>;
};
export function updateIcdState(
  previous: IcdSnapshot | undefined,
  changes: z.infer<typeof updates>,
  answer: string,
  hasImage: boolean,
  lookup: ReturnType<typeof makeCatalogue>,
): IcdSnapshot {
  const candidates = new Map(
    previous?.candidates.map((c) => [key(c.diagnosis), c]),
  );
  const seen = new Set<string>();
  const unknown = previous && answer === "I'm not sure." && !hasImage;
  for (const change of changes) {
    const id = key(change.diagnosis);
    if (seen.has(id)) throw new Error("duplicate_icd_candidate");
    seen.add(id);
    const old = candidates.get(id);
    if (!old && change.status !== "open")
      throw new Error("new_icd_candidate_must_be_open");
    if (unknown && (!old || old.status !== change.status))
      throw new Error("icd_change_on_unknown_answer");
    let evidence =
      old?.status === change.status ? old.evidence : change.evidence;
    if (old && old.status !== change.status) {
      if (evidence.startsWith("image: ")) {
        if (!hasImage || !evidence.slice(7).trim())
          throw new Error("icd_status_requires_observed_evidence");
      } else if (!matchesIcdQuote(evidence, answer)) {
        const quote =
          /^(?:"([^"]+)"|“([^”]+)”|'([^']+)'|‘([^’]+)’)\s+[-–—]\s+[^\r\n]+$/u
            .exec(evidence)
            ?.slice(1)
            .find((text) => text !== undefined)
            ?.trim();
        if (!quote || !answer.includes(quote))
          throw new Error("icd_status_requires_observed_evidence");
        evidence = quote;
      }
    }
    const entry = lookup(change.diagnosis, change.code);
    // Repeating the same status with an unspecified code supplies no new
    // evidence and must not erase a previously resolved chapter.
    if (
      unknown &&
      old &&
      change.code === null &&
      !entry &&
      old.chapter !== null
    )
      continue;
    if (unknown && old && old.chapter !== (entry?.[2] ?? null))
      throw new Error("icd_change_on_unknown_answer");
    candidates.set(id, {
      ...change,
      evidence,
      code: entry?.[0] ?? null,
      who_title: entry?.[1] ?? null,
      chapter: entry?.[2] ?? null,
    });
  }
  if (!candidates.size) throw new Error("empty_icd_differential");
  const branches = new Map<string, boolean>();
  for (const c of candidates.values()) {
    if (c.chapter)
      branches.set(
        c.chapter,
        (branches.get(c.chapter) ?? true) && c.status === "excluded",
      );
  }
  return {
    after_answer: previous ? previous.after_answer + 1 : 0,
    candidates: [...candidates.values()],
    branches: [...branches].map(([chapter, closed]) => ({ chapter, closed })),
  };
}
function matchesIcdQuote(evidence: string, answer: string) {
  if (evidence.length > 0 && answer.includes(evidence)) return true;
  const quote = /^(?:"([\s\S]+)"|“([\s\S]+)”|'([\s\S]+)'|‘([\s\S]+)’)$/u.exec(
    evidence,
  );
  const inner = quote
    ?.slice(1)
    .find((part) => part !== undefined)
    ?.trim();
  return Boolean(inner && answer.includes(inner));
}
export function checkIcdDiagnosis(diagnosis: string, state: IcdSnapshot) {
  if (
    !state.candidates.some(
      (c) => key(c.diagnosis) === key(diagnosis) && c.status !== "excluded",
    )
  )
    throw new Error("final_icd_diagnosis_must_be_retained");
}
