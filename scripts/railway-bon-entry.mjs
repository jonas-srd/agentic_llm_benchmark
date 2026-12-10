import { existsSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const input = "/data/input.sqlite";
const output = "/data/best-of-5-single-replicate.sqlite";
const pool = "/data/clinical-300/study.json";
const media = "/data/clinical-300/media";
const mode = process.env.BENCHMARK_MODE || "idle";
const allowedModels = ["openai/gpt-6.1-sol","mistralai/mistral-large-4-0","moonshotai/kimi-k3.1-pro"];
const models = (process.env.BENCHMARK_MODELS || allowedModels.join(",")).split(",");
if (!models.length || new Set(models).size !== models.length || models.some(m=>!allowedModels.includes(m))) throw new Error("Unsupported model selection; Claude is excluded");
const modes = ["idle","prepare","pilot","run","repair","verify"];
if (!modes.includes(mode)) throw new Error("Unsupported BENCHMARK_MODE");
function idle(reason) {
  console.log(JSON.stringify({experiment:"best-of-5",status:"idle",reason,mode}));
  setInterval(()=>{},3600000);
}
if (mode === "idle") {
  idle("Explicit BENCHMARK_MODE required; no API calls");
} else if (!existsSync(input) || !existsSync(pool) || !existsSync(media) || !statSync(media).isDirectory()) {
  idle("Mount private input.sqlite and clinical-300/study.json plus media on /data");
} else if (!process.env.OPENROUTER_API_KEY) {
  idle("OpenRouter key missing; no API calls");
} else {
  const db = new DatabaseSync(input,{readOnly:true});
  try {
    if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw new Error("Input SQLite integrity check failed");
    for (const table of ["case_attempts","sessions","interview_rounds","case_facts"]) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) throw new Error("Input table missing: "+table);
    }
    const cases=db.prepare("SELECT COUNT(DISTINCT case_id) AS n FROM case_attempts").get().n;
    if (cases === 0) throw new Error("Empty input case set");
    const expected=process.env.BENCHMARK_EXPECTED_CASES;
    if (!expected || Number(expected)!==cases) throw new Error("Confirm BENCHMARK_EXPECTED_CASES matches original benchmark before running");
    console.log(JSON.stringify({experiment:"best-of-5",mode,cases,models,planned:cases*models.length}));
  } finally {db.close();}
  const env = {...process.env, APP_ENV:"development", DATABASE_URL:"sqlite:////data/input.sqlite",
    ADMIN_API_KEY:randomBytes(32).toString("hex"), SESSION_SECRET:randomBytes(32).toString("hex"),
    DOCTOR_BENCHMARK_CONCURRENCY:"8"};
  const proc=spawn(process.execPath,["--import","tsx","scripts/doctor-benchmark-bon.mjs",input,output,mode,models.join(","),"--doctor=baseline"],{stdio:"inherit",env});
  for (const sig of ["SIGINT","SIGTERM"]) process.on(sig,()=>proc.kill(sig));
  proc.on("error",err=>{console.error(err.message);process.exit(1)});
  proc.on("exit",(code,signal)=>{console.log(JSON.stringify({experiment:"best-of-5",status:"stopped",code,signal}));process.exit(code??1)});
}
