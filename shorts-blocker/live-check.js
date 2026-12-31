// Checks shorts-blocker.js against real responses from YouTube's iPhone API.
// Run `node live-check.js` (Node 18+) if Shorts come back, to see what changed.
// Signed out, so it can't see a personal home or subscriptions feed.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const VERSION = process.env.YT_VERSION || "21.51.1";
const source = fs.readFileSync(path.join(__dirname, "shorts-blocker.js"), "utf8");
const SIGNS = /shorts_lockup|shorts_video_cell|shorts_shelf|\x8a\x9f\xc8\x94\x04|FEshorts|EgZzaG9ydH/g;

function run($request, $response) {
  let out;
  vm.runInNewContext(source, { $request, $response, Uint8Array, ArrayBuffer, $done: (r) => (out = r) });
  return out;
}

async function call(route, body) {
  const res = await fetch(`https://youtubei.googleapis.com/youtubei/v1/${route}?alt=proto`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": `com.google.ios.youtube/${VERSION} (iPhone16,2; U; CPU iOS 18_5 like Mac OS X;)` },
    body: JSON.stringify({
      context: { client: { clientName: "IOS", clientVersion: VERSION, deviceMake: "Apple", deviceModel: "iPhone16,2", osName: "iPhone", osVersion: "18.5.0.22F76", clientFormFactor: "SMALL_FORM_FACTOR", hl: "en", gl: "US" } },
      ...body,
    }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

// Field 777 holds layout templates, which name Shorts layouts without showing any.
function visible(bytes) {
  const { fields } = vm.runInNewContext(source + ";({ fields })", { Uint8Array, ArrayBuffer });
  return Buffer.concat(fields(bytes).filter((f) => f.no !== 777).map((f) => f.raw)).toString("latin1");
}
const signs = (bytes) => (visible(bytes).match(SIGNS) || []).length;

// Video ids inside "open this video" (48687757) and "open this Short" (139608561) links.
const ids = (bytes, tag) => new Set([...visible(bytes).matchAll(new RegExp(tag + "[\\s\\S]{1,3}?\\x0a\\x0b([\\w-]{11})", "g"))].map((m) => m[1]));
const WATCH = "\\xea\\xa8\\xdd\\xb9\\x01";
const SHORT = "\\x8a\\x9f\\xc8\\x94\\x04";
function lostVideos(before, after) {
  const shorts = ids(before, SHORT);
  const kept = ids(after, WATCH);
  return [...ids(before, WATCH)].filter((id) => !kept.has(id) && !shorts.has(id));
}

const CASES = [
  ["bottom bar + startup", "guide", {}],
  ["home (signed out)", "browse", { browseId: "FEwhat_to_watch" }],
  ["search: mrbeast", "search", { query: "mrbeast" }],
  ["search: cooking pasta", "search", { query: "cooking pasta" }],
  ["search: funny cats shorts", "search", { query: "funny cats shorts" }],
  ["under a video 1", "next", { videoId: "0e3GPea1Tyg" }],
  ["under a video 2", "next", { videoId: "dQw4w9WgXcQ" }],
  ["watch page", "get_watch", { playerRequest: { videoId: "0e3GPea1Tyg" }, watchNextRequest: { videoId: "0e3GPea1Tyg" } }],
  ["channel page", "browse", { browseId: "UCX6OQ3DkcsbYNE6H8uQQuVA" }],
  ["channel's Shorts tab", "browse", { browseId: "UCX6OQ3DkcsbYNE6H8uQQuVA", params: "EgZzaG9ydHPyBgUKA5oBAA==" }],
];

(async () => {
  let failed = false;
  let found = 0;
  await Promise.all(
    CASES.map(async ([name, route, body]) => {
      try {
        const before = await call(route, body);
        const t = Date.now();
        const after = run({ url: `https://youtubei.googleapis.com/youtubei/v1/${route}` }, { status: 200, body: before }).body || before;
        const ms = Date.now() - t;
        const left = signs(after);
        found += signs(before);
        const lost = lostVideos(before, after);
        const bad = left || lost.length;
        if (bad) failed = true;
        console.log(`${bad ? "FAIL" : "ok  "} ${name}: Shorts signs ${signs(before)} -> ${left}, normal videos ${ids(before, WATCH).size}, lost: ${lost.join(" ") || "none"}, ${before.length} bytes, ${ms} ms`);
      } catch (e) {
        failed = true;
        console.log(`FAIL ${name}: ${e.message}`);
      }
    }),
  );
  if (!found) {
    failed = true;
    console.log("FAIL YouTube sent no Shorts at all, so this run proves nothing");
  }
  const blocked = (url) => run({ url })?.response?.status === 403;
  const rules = [
    ["https://youtubei.googleapis.com/youtubei/v1/reel/reel_item_watch?x=1", true],
    ["https://youtubei.googleapis.com/youtubei/v1/reel/reel_watch_sequence", true],
    ["https://m.youtube.com/shorts/abc", true],
    ["https://www.youtube.com/watch?v=abc", false],
    ["https://youtubei.googleapis.com/youtubei/v1/player", false],
  ];
  for (const [url, want] of rules) {
    const ok = blocked(url) === want;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} ${want ? "blocked" : "allowed"}: ${url}`);
  }
  process.exit(failed ? 1 : 0);
})();
