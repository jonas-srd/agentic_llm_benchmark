import { writeFileSync } from "node:fs";
import { responseError } from "../apps/backend/src/lib/openrouter.ts";

// Keep only the preflight outcome. The complete response contains account data.
let result;
try {
  const response = await fetch("https://openrouter.ai/api/v1/key", {
    headers: { Authorization: "Bearer " + process.env.OPENROUTER_API_KEY },
    signal: AbortSignal.timeout(15000),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = responseError(response, body?.error);
    result = { ok: false, status: response.status, ...error.diagnostic };
  } else if (!body?.data || typeof body.data !== "object") {
    result = { ok: false, reason: "unexpected_key_response" };
  } else {
    const balances = [
      body.data.limit_remaining,
      body.data.effective_budget?.remaining_usd,
    ];
    const exhausted = balances.some(
      (balance) => typeof balance === "number" && balance <= 0,
    );
    result = exhausted
      ? { ok: false, reason: "budget_exhausted" }
      : { ok: true };
  }
} catch (error) {
  result = { ok: false, reason: error.cause?.code || error.name };
}
const report = { checked_at: new Date().toISOString(), ...result };
if (process.argv[2])
  writeFileSync(process.argv[2], JSON.stringify(report) + "\n");
console.log("OpenRouter key check", report);
if (!result.ok) process.exitCode = 1;
