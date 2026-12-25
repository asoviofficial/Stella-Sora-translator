// Vercel Functions用エントリポイント(アプリコマンドのInteractions Endpoint)。
// 環境変数: DISCORD_PUBLIC_KEY(トークンは不要)
// Discord Developer Portal の Interactions Endpoint URL に
// https://<project>.vercel.app/api/interactions を設定する。
import { waitUntil } from "@vercel/functions";
import { handleInteraction } from "../worker.js";

export async function GET() {
  return new Response("stella-sora-translator: Vercelで動作中", {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

export async function POST(request) {
  return handleInteraction(request, process.env, { waitUntil });
}
