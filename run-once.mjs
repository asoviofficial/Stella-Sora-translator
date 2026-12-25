import { runOnce } from "./worker.js";

// GitHub Actionsのcronは最短5分間隔なので、1回の実行の中で
// RUN_MINUTES分間、POLL_SECONDS秒ごとにチェックを繰り返して待ち時間を短くする。
const runMinutes = parseFloat(process.env.RUN_MINUTES || "0") || 0;
const pollMs = (parseFloat(process.env.POLL_SECONDS || "20") || 20) * 1000;
const deadline = Date.now() + runMinutes * 60000;

let first = true;
while (first || Date.now() < deadline) {
  first = false;
  const result = await runOnce(process.env);
  console.log(JSON.stringify(result));
  if (result.error) process.exit(1);
  if (Date.now() + pollMs >= deadline) break;
  await new Promise((resolve) => setTimeout(resolve, pollMs));
}
