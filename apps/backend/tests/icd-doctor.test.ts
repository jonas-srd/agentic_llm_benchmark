import test from "node:test";
import assert from "node:assert/strict";
import { CaseSchema } from "@clinical/shared";
import { runSimulation } from "../src/domain/agents.js";
import {
  checkIcdDiagnosis,
  ICD_PROMPT,
  IcdFinal,
  IcdQuestion,
  makeCatalogue,
  updateIcdState,
  type IcdSnapshot,
} from "../src/domain/icd-doctor.js";
import type { Provider } from "../src/lib/openrouter.js";

const lookup = makeCatalogue([
  ["BC63.2", "Complete atrioventricular block", "11"],
  ["BC63.1", "Atrioventricular block, second degree", "11"],
]);
const first = {
  diagnosis: "Complete atrioventricular block",
  code: null,
  status: "open" as const,
  evidence: "",
};
const second = { ...first, diagnosis: "Partial block", code: "BC63.1" };
const exclude = {
  ...first,
  status: "excluded" as const,
  evidence: "recorded finding",
};

test("chapter groupings are annotations, while the required turn fields stay strict", () => {
  const question = { updates: [first], question: "What else did you notice?" };
  const final = {
    updates: [],
    diagnoses: [{ diagnosis: first.diagnosis, confidence: 4 }],
  };
  for (const name of [
    "opening_candidates_by_icd11_chapter",
    "opening_by_chapter",
    "opening_candidates_by_icd_11_chapter",
    "opening_candidates_by_icd11_mms_chapter",
    "opening_differential_by_icd11_mms_chapter",
  ]) {
    const annotation = { [name]: { "Chapter 11": [first.diagnosis] } };
    assert.deepEqual(
      IcdQuestion.parse({ ...annotation, ...question }),
      question,
    );
    assert.deepEqual(
      IcdFinal.parse({ payload: { ...annotation, ...final } }),
      final,
    );
    assert.equal(
      IcdQuestion.safeParse({ ...annotation, question: question.question })
        .success,
      false,
    );
  }
  assert.equal(
    IcdQuestion.safeParse({ ...question, question_by_chapter: {} }).success,
    false,
  );
  assert.equal(
    IcdFinal.safeParse({ ...final, question: question.question }).success,
    false,
  );
});

test("chapter annotations and quote delimiters preserve the required interview fields", () => {
  const question = { question: "When did it start?", updates: [first] };
  assert.deepEqual(
    IcdQuestion.parse({
      payload: {
        ...question,
        opening_candidates_by_chapter: {},
        updates: [{ ...first, chapter: "wrong chapter" }],
      },
    }),
    question,
  );
  assert.equal(
    IcdQuestion.safeParse({ updates: [], chapters: [] }).success,
    false,
  );
  assert.equal(
    IcdQuestion.safeParse({
      ...question,
      diagnoses: [{ diagnosis: "extra prediction" }],
    }).success,
    false,
  );
  const prior = updateIcdState(undefined, [first], "", false, lookup);
  const change = { ...exclude, evidence: '"for about two years."' };
  assert.equal(
    updateIcdState(
      prior,
      [change],
      "Symptoms for about two years.",
      false,
      lookup,
    ).candidates[0].status,
    "excluded",
  );
  assert.throws(
    () =>
      updateIcdState(prior, [change], "Symptoms for one year.", false, lookup),
    /observed_evidence/,
  );
});

test("replays chapter groups and serialized replies without choosing conflicting content", () => {
  const turn = { updates: [first], question: "What changed?" };
  const groups = [{ chapter: "11", diagnoses: [first.diagnosis] }];
  assert.deepEqual(IcdQuestion.parse({ ...turn, groups }), turn);
  assert.deepEqual(
    IcdQuestion.parse({
      response: JSON.stringify(turn),
      question: turn.question,
    }),
    turn,
  );
  assert.equal(
    IcdQuestion.safeParse({
      response: JSON.stringify(turn),
      question: "A different question?",
    }).success,
    false,
  );
  assert.equal(
    IcdQuestion.safeParse({
      ...turn,
      groups: [{ chapter: "11", question: "Another?" }],
    }).success,
    false,
  );
  assert.equal(IcdQuestion.safeParse({ update: "redacted" }).success, false);
  const state = updateIcdState(undefined, [second], "", false, lookup);
  const repeated = updateIcdState(
    state,
    [{ ...second, code: null }],
    "I'm not sure.",
    false,
    lookup,
  );
  assert.deepEqual(repeated.candidates, state.candidates);
  const change = {
    ...second,
    status: "less_likely" as const,
    evidence: '"a week" - explanatory text',
  };
  const changed = updateIcdState(
    state,
    [change],
    "It lasted a week.",
    false,
    lookup,
  );
  assert.equal(changed.candidates[0].evidence, "a week");
  assert.throws(
    () => updateIcdState(state, [change], "It lasted one day.", false, lookup),
    /observed_evidence/,
  );
});

test("branch closure uses all candidates, preserves unmapped candidates and allows reopening", () => {
  const start = updateIcdState(
    undefined,
    [
      first,
      second,
      { ...first, diagnosis: "Unmapped diagnosis", code: "BC00.FAKE" },
    ],
    "",
    false,
    lookup,
  );
  assert.equal(start.candidates[0].code, "BC63.2");
  assert.equal(start.candidates[2].chapter, null);
  const after1 = updateIcdState(
    start,
    [exclude],
    "A recorded finding.",
    false,
    lookup,
  );
  assert.deepEqual(after1.branches, [{ chapter: "11", closed: false }]);
  const after2 = updateIcdState(
    after1,
    [{ ...second, status: "excluded", evidence: "image: recorded feature" }],
    "Image attached.",
    true,
    lookup,
  );
  assert.deepEqual(after2.branches, [{ chapter: "11", closed: true }]);
  assert.throws(() => checkIcdDiagnosis(first.diagnosis, after2));
  const after3 = updateIcdState(
    after2,
    [{ ...first, evidence: "new finding" }],
    "A new finding.",
    false,
    lookup,
  );
  assert.deepEqual(after3.branches, [{ chapter: "11", closed: false }]);
  assert.doesNotThrow(() => checkIcdDiagnosis(first.diagnosis, after3));
  assert.throws(
    () => updateIcdState(start, [exclude], "I'm not sure.", false, lookup),
    /unknown_answer/,
  );
  assert.throws(
    () => updateIcdState(start, [exclude], "Unrelated answer.", false, lookup),
    /observed_evidence/,
  );
  assert.throws(
    () =>
      updateIcdState(
        start,
        [{ ...exclude, evidence: "image: finding" }],
        "No image.",
        false,
        lookup,
      ),
    /observed_evidence/,
  );
});

test("ICD doctor keeps snapshots private, uses four calls and sends only bounded questions", async () => {
  const c = CaseSchema.parse({
    id: "icd-test",
    title: "Test",
    opening: "A simulated presentation.",
    patient_facts: "No fever.",
    reference_diagnosis: "HIDDEN_REFERENCE",
  });
  const states: IcdSnapshot[] = [];
  const firstFifteen =
    "What did you notice about your vision and balance immediately before you fell at home";
  const questions = [
    firstFifteen + " yesterday evening?",
    "Did you lose consciousness?",
    firstFifteen + "?",
  ];
  const delivered = [firstFifteen, questions[1], questions[2]];
  let doctors = 0,
    patients = 0;
  const provider: Provider = {
    async complete(model, messages) {
      let response: unknown;
      if (model === "test-doctor") {
        assert.equal(messages[0].content, ICD_PROMPT.systemPrompt);
        assert.match(
          messages[0].content,
          /It may be open-ended or closed-ended/,
        );
        assert.doesNotMatch(messages.at(-1)!.content, /ask closed question/i);
        assert(!JSON.stringify(messages).includes(c.reference_diagnosis));
        if (doctors)
          assert(
            messages.some(
              (m) =>
                m.role === "assistant" && m.content.includes('"chapter":"11"'),
            ),
          );
        doctors++;
        response =
          doctors === 4
            ? {
                updates: [],
                diagnoses: [{ diagnosis: first.diagnosis, confidence: 5 }],
              }
            : {
                updates: doctors === 1 ? [first, second] : [],
                question: questions[doctors - 1],
              };
      } else {
        patients++;
        assert(!JSON.stringify(messages).includes(first.diagnosis));
        const { question, previous_questions } = JSON.parse(
          messages[1].content,
        );
        assert.equal(question, delivered[patients - 1]);
        assert.deepEqual(
          previous_questions.map((turn: { question: string }) => turn.question),
          delivered.slice(0, patients - 1),
        );
        assert.equal(previous_questions.length, patients - 1);
        response = { fact_ids: [], answer: "I'm not sure." };
      }
      return {
        content: JSON.stringify(response),
        requested_model: model,
        returned_model: model,
        provider: "test",
        generation_id: String(doctors + patients),
        usage: {},
        latency_ms: 0,
      };
    },
  };
  const result = await runSimulation(
    { query: async () => ({ rows: [], rowCount: 0 }) },
    c,
    "test-doctor",
    provider,
    async () => {},
    async () => {},
    undefined,
    undefined,
    ICD_PROMPT.version,
    {
      lookup,
      record: (state) => {
        states.push(state);
      },
    },
  );
  assert.deepEqual(
    states.map((s) => s.after_answer),
    [0, 1, 2, 3],
  );
  assert.deepEqual([doctors, patients], [4, 3]);
  assert.deepEqual(result.diagnoses, [
    { diagnosis: first.diagnosis, confidence: 5 },
  ]);
});
