// Removes Shorts, sponsored posts and video ads from the official YouTube iPhone app. Nothing else.
//
// Runs inside Shadowrocket, on the phone. It makes no network requests. It saves only
// counts for the status page (open m.youtube.com/shorts/status in Safari), never titles,
// links or account details. It does two jobs:
//   1. Request:  refuses every call to YouTube's Shorts player API, and gives
//      an empty reply to requests for mid-video ads and to the encrypted video preload.
//   2. Response: cuts Shorts, sponsored posts and video ads out before the app sees them.
//
// The app's responses are protobuf: numbered fields nested in each other. SCHEMA
// lists only the fields that lead to a list which can hold Shorts. All other bytes
// are passed through untouched. On any surprise the response is left as it was, so
// a YouTube change can let a Short through but should not break normal videos.

// How a parent treats a child field:
//   item   entry of a list: removed if it is a Short or an ad
//   many   repeated section: removed if everything in it was removed
//   up     single child: if it ended up empty, so did the parent
//   into   single child: always kept
//   drop   always removed
//   promo  removed if it holds an ad or a Short
//   tab    channel page tab: removed if it is the Shorts tab
//   pivot  bottom bar button or startup action: removed if it opens Shorts
const SCHEMA = {
  guide: { 4: ["GuideItem", "into"], 6: ["GuideItem", "into"], 17: [null, "pivot"] },
  GuideItem: { 117866661: ["PivotBar", "into"] },
  PivotBar: { 1: [null, "pivot"] },

  browse: { 9: ["Content", "into"], 10: ["Content", "into"] },
  search: { 4: ["Content", "into"], 7: ["Content", "into"] },
  next: {
    7: ["NextContent", "into"],
    8: ["Content", "into"],
    14: ["PlayerOverlays", "into"],
    25: ["Panel", "into"],
  },
  player: { 7: [null, "drop"], 68: [null, "drop"] }, // adPlacements, adSlots
  get_watch: { 1: ["WatchPart", "into"] },
  WatchPart: { 2: ["player", "into"], 3: ["next", "into"] },
  config: {},

  NextContent: { 51779735: ["NextResult", "into"] },
  NextResult: { 1: ["Content", "into"] },
  PlayerOverlays: { 78882851: ["PlayerOverlay", "into"] },
  PlayerOverlay: { 3: ["RelatedOverlay", "into"] },
  RelatedOverlay: { 29209665: ["RelatedList", "into"] },
  RelatedList: { 2: [null, "item"] },
  Panel: { 138681066: ["PanelBody", "into"] },
  PanelBody: { 3: ["Content", "into"] },

  Content: {
    58173949: ["PhoneTabs", "into"],
    52123031: ["TabletTabs", "into"],
    255072793: ["List", "into"], // grid
    49399797: ["Sections", "into"],
    50195462: ["List", "into"],
  },
  PhoneTabs: { 1: ["Tab", "tab"] },
  TabletTabs: { 3: ["Tab", "tab"] },
  Tab: { 58174010: ["TabBody", "into"] },
  TabBody: { 4: ["Content", "into"] },
  Sections: { 1: ["Section", "many"], 32: [null, "promo"] },
  Section: { 50195462: ["List", "up"], 51845067: ["Shelf", "up"] },
  Shelf: { 5: ["ShelfContent", "up"] },
  ShelfContent: { 51431404: ["List", "up"], 57988071: ["List", "up"] }, // horizontal, vertical
  List: { 1: [null, "item"] },
};

const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0));

const SHORTS_MARKERS = [
  ascii("shorts_lockup"),
  ascii("shorts_video_cell"),
  ascii("shorts_shelf"),
  [0x8a, 0x9f, 0xc8, 0x94, 0x04], // tag of field 139608561, "open the Shorts player"
];
// Ad cards report views and clicks to youtube.com/pagead/. Normal videos don't.
const ITEM_MARKERS = [...SHORTS_MARKERS, ascii("pagead")];
// Signed-in feeds can also hold ads in their own kind of slot, or in these layouts.
const CARD_FIELD = 153515154;
const AD_SLOT_FIELD = 455507059;
const LAYOUT_PATH = [CARD_FIELD, 172660663, 2, 183314536, 1];
const AD_LAYOUTS =
  /^(?:inline_injection_entrypoint_layout|video_display_button_group_layout|(?:full_width_)?(?:square|portrait)_image_layout|video_display_full_buttoned_layout)\.eml/;
const PIVOT_MARKERS = [ascii("FEshorts")];
// Start of base64 for the page parameter "shorts"; the same in every language.
const TAB_MARKERS = [ascii("EgZzaG9ydH")];
const TEMPLATES_FIELD = 777; // layout templates: they name every layout without showing any
const TAB_PARAMS_PATH = [58174010, 1, 48687626, 3];

function contains(bytes, markers) {
  for (const m of markers) {
    const last = bytes.length - m.length;
    for (let i = bytes.indexOf(m[0]); i >= 0 && i <= last; i = bytes.indexOf(m[0], i + 1)) {
      let k = 1;
      while (k < m.length && bytes[i + k] === m[k]) k++;
      if (k === m.length) return true;
    }
  }
  return false;
}

// Splits a message into fields. `data` is set only for length-delimited ones.
function fields(b) {
  const out = [];
  let p = 0;
  const varint = () => {
    let value = 0;
    for (let mul = 1, i = 0; i < 10; i++, mul *= 128) {
      if (p >= b.length) throw new Error("truncated");
      const c = b[p++];
      value += (c & 127) * mul;
      if (c < 128) return value;
    }
    throw new Error("bad varint");
  };
  while (p < b.length) {
    const start = p;
    const tag = varint();
    const no = Math.floor(tag / 8);
    const wire = tag % 8;
    let data = null;
    if (wire === 0) varint();
    else if (wire === 1) p += 8;
    else if (wire === 5) p += 4;
    else if (wire === 2) {
      const len = varint();
      data = b.subarray(p, p + len);
      p += len;
    } else throw new Error("bad wire type");
    if (p > b.length || no === 0) throw new Error("bad field");
    out.push({ no, data, raw: b.subarray(start, p) });
  }
  return out;
}

function encodeVarint(n) {
  const out = [];
  while (n > 127) {
    out.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}

function concat(chunks) {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

function at(node, path) {
  for (const no of path) {
    const f = fields(node).find((x) => x.no === no && x.data);
    if (!f) return null;
    node = f.data;
  }
  return node;
}

function isShortsTab(tab) {
  const params = at(tab, TAB_PARAMS_PATH);
  return !!params && contains(params, TAB_MARKERS);
}

function isUnwantedCard(card) {
  if (contains(card, ITEM_MARKERS)) return true;
  try {
    if (fields(card).some((f) => f.no === AD_SLOT_FIELD)) return true;
    const layout = at(card, LAYOUT_PATH);
    return !!layout && AD_LAYOUTS.test(String.fromCharCode(...layout.subarray(0, 80)));
  } catch (e) {
    return false; // an unfamiliar card is kept
  }
}

// Returns { bytes, empty }. `bytes` is the same object if nothing changed.
function clean(bytes, type) {
  const rules = SCHEMA[type];
  const out = [];
  let changed = false;
  let empty = false;
  let removed = 0;
  let kept = 0;
  for (const f of fields(bytes)) {
    const rule = f.data && rules[f.no];
    if (!rule) {
      out.push(f.raw);
      continue;
    }
    const [child, mode] = rule;
    if (
      mode === "drop" ||
      (mode === "item" && isUnwantedCard(f.data)) ||
      (mode === "promo" && contains(f.data, ITEM_MARKERS)) ||
      (mode === "pivot" && contains(f.data, PIVOT_MARKERS)) ||
      (mode === "tab" && isShortsTab(f.data))
    ) {
      changed = true;
      if (mode === "item") removed++;
      continue;
    }
    if (mode === "item") kept++;
    if (!child) {
      out.push(f.raw);
      continue;
    }
    let result;
    try {
      result = clean(f.data, child);
    } catch (e) {
      // An unfamiliar part is kept as it is, without giving up on the rest of the page.
      out.push(f.raw);
      kept++;
      continue;
    }
    if (result.empty && mode === "many") {
      changed = true;
      continue;
    }
    if (result.empty && mode === "up") empty = true;
    if (result.bytes === f.data) {
      out.push(f.raw);
      continue;
    }
    changed = true;
    out.push(encodeVarint(f.no * 8 + 2), encodeVarint(result.bytes.length), result.bytes);
  }
  if (removed && !kept) empty = true;
  return { bytes: changed ? concat(out) : bytes, empty };
}

// Second pass, for cards in places SCHEMA doesn't list: follows the markers down and removes
// the field that directly wraps the card.
function sweep(bytes, depth) {
  if (depth > 16 || !contains(bytes, ITEM_MARKERS)) return bytes;
  const out = [];
  let changed = false;
  for (const f of fields(bytes)) {
    if (!f.data || f.no === TEMPLATES_FIELD || !contains(f.data, ITEM_MARKERS)) {
      out.push(f.raw);
      continue;
    }
    let result = f.data;
    try {
      const wraps = fields(f.data).some(
        (x) => (x.no === CARD_FIELD || x.no === AD_SLOT_FIELD) && x.data && contains(x.data, ITEM_MARKERS),
      );
      if (wraps) {
        changed = true;
        continue;
      }
      result = sweep(f.data, depth + 1);
    } catch (e) {
      // Not a nested message, just text or binary data.
    }
    if (result === f.data) {
      out.push(f.raw);
    } else {
      changed = true;
      out.push(encodeVarint(f.no * 8 + 2), encodeVarint(result.length), result);
    }
  }
  return changed ? concat(out) : bytes;
}

// Field numbers leading to the first marker that is still there, or "".
function leftover(bytes, path = []) {
  if (path.length > 13) return path.join(">");
  let inside;
  try {
    inside = fields(bytes).filter((f) => f.data && contains(f.data, ITEM_MARKERS));
  } catch (e) {
    return path.join(">"); // text
  }
  if (!inside.length) return path.join(">");
  for (const f of inside) {
    const found = f.no === TEMPLATES_FIELD ? "" : leftover(f.data, [...path, f.no]);
    if (found) return found;
  }
  return "";
}

// ---- Status page -------------------------------------------------------------------

const VERSION = "6";
const ROUTES = ["guide", "browse", "search", "next", "get_watch", "player", "config", "initplayback", "ad_break"];
const store = typeof $persistentStore === "undefined" ? null : $persistentStore;

function note(route, text) {
  try {
    if (store) store.write(`${new Date().toTimeString().slice(0, 8)} ${text}`, `noshorts_${route}`);
  } catch (e) {
    // The status page is optional.
  }
}

function statusPage() {
  const lines = ROUTES.map((route) => `${route}: ${(store && store.read(`noshorts_${route}`)) || "not seen"}`);
  return `Shorts blocked\n\nVersion ${VERSION}\n\n${lines.join("\n")}\n`;
}

// YouTube can also fetch a video together with its ads in one encrypted "initplayback"
// download. Links to videos carry the settings for that. Renaming the settings field to an
// unused number of the same size makes the app ignore it and load the video the normal way,
// through the player response cleaned above.
const UNUSED_FIELD = 536870911;
const PRELOAD_FIELDS = [
  [79857908, 146179543], // in video links: field, and the field directly inside it
  [146311580, null], // general settings, in the config response
];

function disablePreload(bytes, route) {
  let out = bytes;
  const replacement = encodeVarint(UNUSED_FIELD * 8 + 2);
  for (const [field, inner] of PRELOAD_FIELDS) {
    if (!inner && route !== "config") continue;
    const tag = encodeVarint(field * 8 + 2);
    const innerTag = inner ? encodeVarint(inner * 8 + 2) : [];
    for (let i = bytes.indexOf(tag[0]); i >= 0; i = bytes.indexOf(tag[0], i + 1)) {
      if (!tag.every((c, k) => bytes[i + k] === c)) continue;
      let p = i + tag.length;
      while (bytes[p] > 127) p++; // skip the length
      p++;
      if (!innerTag.every((c, k) => bytes[p + k] === c)) continue;
      if (out === bytes) out = bytes.slice();
      out.set(replacement, i);
    }
  }
  return out;
}

// The app also keeps its own copy of the preload settings, so the download itself gets an
// empty reply too. The app then falls back to the normal player request.
const EMPTY_REPLY = /^https?:\/\/[^/]+\/(?:youtubei\/v1\/player\/ad_break|initplayback)(?:\?|$)/;
const BLOCKED = /^https:\/\/[^/]+\/(?:youtubei\/v1\/reel\/|shorts(?:[/?]|$))/;

function handle(request, response) {
  if (!response) {
    if (EMPTY_REPLY.test(request.url) && request.method !== "GET") {
      note(/ad_break/.test(request.url) ? "ad_break" : "initplayback", "answered with an empty reply");
      return { response: { status: 200, headers: { "Content-Type": "text/plain" }, body: new Uint8Array() } };
    }
    return BLOCKED.test(request.url)
      ? { response: { status: 403, headers: { "Content-Type": "text/plain" }, body: statusPage() } }
      : {};
  }
  const route = request.url.split("?")[0].split("/youtubei/v1/")[1];
  if (!ROUTES.includes(route)) return {};
  try {
    let body = response.body;
    if (!body) {
      note(route, "NO DATA reached the script");
      return {};
    }
    // Depending on the script engine, binary data arrives as a view, a buffer or a string.
    if (typeof body === "string") body = Uint8Array.from(body, (c) => c.charCodeAt(0));
    else if (ArrayBuffer.isView(body)) body = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    else body = new Uint8Array(body);
    if (body[0] === 0x7b) return {}; // "{" means JSON (an error, or the website), not protobuf
    let result = clean(body, route).bytes;
    if (route !== "guide" && route !== "config" && route !== "player") result = sweep(result, 0);
    const left = leftover(result);
    note(route, `${body.length} bytes, removed ${body.length - result.length}${left ? `, STILL THERE at ${left}` : ""}`);
    result = disablePreload(result, route);
    return result === body ? {} : { body: result };
  } catch (e) {
    note(route, `ERROR ${e.message}`);
    return {};
  }
}

if (typeof $done !== "undefined") {
  $done(handle($request, typeof $response === "undefined" ? null : $response));
}
