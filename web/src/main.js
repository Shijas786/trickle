import * as chain from "./chain.js";
import qrcode from "qrcode-generator";
import * as sound from "./sound.js";
import { ALLOW_DEMO, NET, REALM, LEGACY_REALM, REALM_URL, gasFor, feeFor, STORAGE_PER_STREAM_UGNOT } from "./config.js";
import { wallet, connect, disconnect, restore, onChange, hasAdena, storagePersists } from "./wallet.js";

const $ = (sel, root = document) => root.querySelector(sel);
const app = $("#app");

// ---------- helpers ----------

// h builds DOM nodes; strings are always inserted as text, never as HTML.
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

const symbols = {
  wallet: "M19 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V6m18 6h-4a2 2 0 0 0 0 4h4",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  external: "M6 18 18 6M7 6h11v11",
  sound: "M3 9h4l5-4v14l-5-4H3zM16 9q3 3 0 6m3-9q6 6 0 12",
  muted: "M3 9h4l5-4v14l-5-4H3zM16 10l5 5m0-5-5 5",
  copy: "M9 9h11v12H9zM15 5V3H3v12h2",
  close: "M6 6l12 12M18 6 6 18",
  flow: "M2 7q4-3 10 0t10 0M2 12q4-3 10 0t10 0M2 17q4-3 10 0t10 0",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 4v3",
  incoming: "M18 6 6 18m11 0H6V7",
  plus: "M12 5v14M5 12h14",
  share: "M12 15V3M7 8l5-5 5 5M5 12H3v9h18v-9h-2",
};

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", symbols[name]);
  svg.append(path);
  return svg;
}

function waterArt() {
  return h("div", { class: "water", "aria-hidden": "true" },
    h("div", { class: "ripples" }), h("div", { class: "droplet" }),
    h("i"), h("i"), h("i"), h("i"));
}

const UGNOT = 1_000_000;
const fmt = (ugnot, digits = 6) =>
  (ugnot / UGNOT).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const fmtShort = (ugnot) => (ugnot / UGNOT).toLocaleString("en-US", { maximumFractionDigits: 6 });
const short = (a) => `${a.slice(0, 8)}…${a.slice(-4)}`;
const UNITS = { minutes: 60, hours: 3600, days: 86400, weeks: 604800, months: 2592000, years: 31536000 };

function duration(seconds) {
  if (seconds <= 0) return "0s";
  const parts = [];
  for (const [name, size] of [["d", 86400], ["h", 3600], ["m", 60], ["s", 1]]) {
    const n = Math.floor(seconds / size);
    if (n) parts.push(n + name);
    seconds -= n * size;
    if (parts.length === 2) break;
  }
  return parts.join(" ");
}

// rate picks the unit a person would quote for a stream of this length.
function rate(ugnot, seconds) {
  const [unit, size] = seconds >= 2 * 86400 ? ["day", 86400] : seconds >= 2 * 3600 ? ["hour", 3600] : ["minute", 60];
  return `${fmtShort(Math.round((ugnot * size) / seconds))} GNOT/${unit}`;
}

function toast(message, isError = false) {
  const t = h("div", { class: "toast" + (isError ? " err" : "") }, message);
  $("#toasts").append(t);
  setTimeout(() => t.remove(), isError ? 9000 : 5000);
}

// Chain time can differ from this machine's clock; tick against the chain's.
let clockOffset = 0;
const now = () => Date.now() / 1000 + clockOffset;

// ---------- live ticking ----------

const tickers = new Set();
function frame() {
  const t = now();
  for (const fn of tickers) fn(t);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------- transactions ----------

let busy = false;
async function send(label, func, args, sendUgnot = 0, streams = 1) {
  const w = wallet();
  if (!w) return toast("Connect a wallet first.", true);
  if (busy) return;
  busy = true;
  document.body.style.cursor = "progress";
  try {
    await w.call(func, args.map(String), sendUgnot, streams);
    toast(label);
    (func === "Withdraw" ? sound.coins : sound.confirmed)();
    return true;
  } catch (e) {
    toast(e.message || String(e), true);
    sound.failed();
    return false;
  } finally {
    busy = false;
    document.body.style.cursor = "";
    refreshBalance();
  }
}

// ---------- wallet UI ----------

let myBalance = null;
async function refreshBalance() {
  const w = wallet();
  myBalance = null;
  if (w) {
    try {
      myBalance = await chain.balance(w.address);
    } catch {
      myBalance = null;
    }
  }
  renderWallet();
}

function renderWallet() {
  const box = $("#wallet");
  box.replaceChildren();
  const w = wallet();
  if (w) {
    box.append(
      ...(myBalance == null ? [] : [h("span", { class: "small muted amount" }, fmtShort(myBalance) + " GNOT")]),
      h("button", {
        class: "addr mono", title: `${w.address} (click to copy)`,
        onclick: () => navigator.clipboard?.writeText(w.address).then(() => toast("Address copied")),
      }, (w.kind === "burner" ? "Demo · " : "") + short(w.address), icon("copy")),
      h("button", { onclick: disconnect, title: "Disconnect", "aria-label": "Disconnect" }, icon("close")),
    );
    return;
  }
  const open = () => {
    if ($(".menu", box)) return $(".menu", box).remove();
    box.append(h("div", { class: "menu" },
      h("button", {
        disabled: !hasAdena(),
        onclick: () => doConnect("adena"),
      }, "Adena wallet", h("span", {}, hasAdena() ? "Use your Adena browser extension" : "Extension not detected in this browser")),
      ALLOW_DEMO && h("button", { onclick: () => doConnect("burner") },
        "Demo wallet", h("span", {}, "A temporary key in this browser. Use only with test funds.")),
    ));
  };
  box.append(h("button", { class: "primary", id: "connect", onclick: open }, icon("wallet"), "Connect wallet"));
}

document.addEventListener("click", (e) => {
  if (!$("#wallet").contains(e.target)) $("#wallet .menu")?.remove();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") $("#wallet .menu")?.remove();
});

async function doConnect(kind) {
  try {
    await connect(kind);
    if (kind === "burner" && !storagePersists()) {
      toast("This browser blocks site storage: the demo wallet will be forgotten on reload. Do not fund it.", true);
    }
  } catch (e) {
    toast(e.message || String(e), true);
  }
}

// ---------- stream card ----------

function streamCard(s) {
  const me = wallet()?.address;
  const mine = me === s.recipient ? "in" : me === s.sender ? "out" : null;
  const amount = h("span", {}, "");
  const sub = h("small", {}, "");
  const pill = h("span", { class: "pill" }, "");
  const paid = h("em", {});
  const fill = h("i", {});
  const acts = h("div", { class: "acts" });
  const left = h("b", {}, "");

  let lastStatus = null;
  let withdrawBtn = null;
  const update = (t) => {
    // Whole ugnot only, as the realm rounds down: never show more than it will pay.
    const fine = s.canceledAt ? s.deposit - s.refunded
      : t < s.cliff || t <= s.start ? 0
      : t >= s.end ? s.deposit
      : Math.floor((s.deposit * (t - s.start)) / (s.end - s.start));
    const st = chain.statusOf(s, t);
    if (mine === "in") {
      amount.textContent = fmt(Math.max(0, fine - s.withdrawn));
      if (withdrawBtn) withdrawBtn.disabled = fine - s.withdrawn <= 0;
      sub.textContent = ` GNOT to withdraw · ${fmtShort(s.deposit)} total`;
    } else {
      amount.textContent = fmt(fine);
      sub.textContent = ` of ${fmtShort(s.deposit)} GNOT streamed`;
    }
    fill.style.width = (fine / s.deposit) * 100 + "%";
    paid.style.width = (s.withdrawn / s.deposit) * 100 + "%";
    left.textContent = st === "scheduled" ? "starts in " + duration(s.start - t)
      : st === "cliff" ? "cliff ends in " + duration(s.cliff - t)
      : st === "streaming" ? duration(s.end - t) + " left"
      : st === "canceled" ? `${fmtShort(s.refunded)} GNOT refunded`
      : "fully streamed";
    if (st !== lastStatus) {
      lastStatus = st;
      pill.className = "pill " + st;
      pill.textContent = st;
      renderActs(st);
      update(t);
    }
  };

  const act = async (label, func, args) => {
    if (await send(label, func, args)) route();
  };
  function renderActs(st) {
    acts.replaceChildren();
    withdrawBtn = null;
    if (!mine || st === "canceled" || st === "settled") return;
    const live = st !== "completed";
    if (mine === "in") {
      withdrawBtn = h("button", {
        class: "primary", disabled: true,
        onclick: () => act("Withdrawn to your wallet", "Withdraw", [s.id, 0]),
      }, "Withdraw");
      acts.append(
        withdrawBtn,
        // The realm lets a recipient hand over a stream until it is settled.
        h("button", {
            onclick: () => {
              const to = prompt("Transfer this stream to which address?");
              if (to == null) return;
              if (!chain.isAddress(to.trim())) return toast("That is not a valid g1… address.", true);
              act("Stream transferred", "Transfer", [s.id, to.trim()]);
            },
        }, "Transfer"),
      );
      if (live) {
        acts.append(
          h("button", {
            class: "danger",
            onclick: () => confirm("Stop this stream? You keep what has unlocked; the rest returns to the sender.")
              && act("Stream stopped", "Cancel", [s.id]),
          }, "Decline"),
        );
      }
    } else if (live && s.cancelable) {
      acts.append(h("button", {
        class: "danger",
        onclick: () => confirm("Cancel this stream? The recipient keeps what has unlocked; the rest returns to you.")
          && act("Stream canceled, remainder refunded", "Cancel", [s.id]),
      }, "Cancel & refund"));
    }
  }

  const card = h("div", { class: "card" },
    h("div", { class: "head" }, h("a", { href: `#/p/${s.id}`, title: "Open this stream's live payslip" }, `Stream #${s.id}`, icon("external")), pill),
    h("div", { class: "amount" }, amount, sub),
    h("div", { class: "bar" }, fill, paid),
    s.memo && h("div", { class: "memo" }, s.memo),
    h("div", { class: "row" }, h("span", {}, "From ", h("b", { class: "mono", title: s.sender }, short(s.sender))), h("span", {}, "To ", h("b", { class: "mono", title: s.recipient }, short(s.recipient)))),
    h("div", { class: "row" }, h("span", {}, icon("clock"), rate(s.deposit, s.end - s.start)), left),
    acts,
  );
  update(now());
  tickers.add(update);
  return card;
}

function grid(list, emptyText) {
  if (!list.length) return h("div", { class: "empty" }, icon("flow"), emptyText);
  return h("div", { class: "grid" }, list.map(streamCard));
}

function statsRow(st) {
  const cell = (symbol, k, v, unit = true) => h("div", { class: "stat" },
    h("div", { class: "k" }, icon(symbol), k),
    h("div", { class: "v amount" }, st ? (unit ? fmtShort(v) : v) : "—", unit && h("small", {}, " GNOT")));
  return h("div", { class: "stats" },
    cell("flow", "Total streams", st?.streams, false),
    cell("incoming", "Deposited", st?.deposited),
    cell("external", "Paid out", st?.paid),
    cell("lock", "Locked now", st?.locked),
  );
}

// ---------- views ----------

async function loadStats(box) {
  if (box.getAttribute("aria-busy") === "true") return;
  box.setAttribute("aria-busy", "true");
  try {
    box.replaceChildren(statsRow(await chain.stats()));
  } catch (e) {
    box.replaceChildren(statsRow(), h("div", { class: "unavailable" },
      h("span", { title: e.message || String(e) }, "Network activity unavailable"),
      h("button", { onclick: () => loadStats(box) }, "Retry")));
  } finally {
    box.setAttribute("aria-busy", "false");
  }
}

async function viewHome() {
  const w = wallet();
  if (!w) {
    const demo = h("div", { class: "amount" }, "");
    const monthlySalary = 3000 * UGNOT;
    tickers.add(() => { demo.textContent = "+" + fmt((performance.now() / 1000) * monthlySalary / UNITS.months); });
    const stats = h("div", { id: "activity", "aria-live": "polite" }, statsRow());
    loadStats(stats);
    return [
      h("section", { class: "hero" },
        h("div", { class: "intro" },
          h("p", { class: "eyebrow" }, icon("flow"), "86,400 paydays a day"),
          h("h1", {}, "Money that arrives ", h("em", {}, "every second.")),
          h("p", { class: "lead" }, "Stream salaries, grants and subscriptions on Gno.land. Fund once in GNOT. Withdraw as you earn."),
          h("div", { class: "actions" },
            ALLOW_DEMO
              ? h("button", { class: "primary", onclick: () => doConnect("burner") }, "Try demo wallet", icon("arrow"))
              : h("a", { class: "btn primary", href: "?net=onyx" }, "Try on testnet", icon("arrow")),
            h("a", { class: "btn", href: "#/explore" }, "Explore streams", icon("external")),
          ),
        ),
        h("div", { class: "scene" },
          waterArt(),
          h("div", { class: "demo" },
            h("div", { class: "demo-label" }, h("span", { class: "signal" }), "Salary preview", h("span", {}, "3,000 GNOT / month")),
            h("div", { class: "counter" }, demo, h("small", {}, "GNOT")),
            h("div", { class: "muted small" }, "Earned since you opened this page"),
          ),
        ),
      ),
      h("section", { class: "network" },
        h("h2", {}, "Network activity", h("span", {}, NET.label)), stats),
    ];
  }

  const st = await chain.stats();
  clockOffset = st.now - Date.now() / 1000;
  const [inc, out] = await Promise.all([chain.incoming(w.address), chain.outgoing(w.address)]);
  return [
    h("div", { class: "title-row" }, h("h1", {}, "My streams"),
      h("a", { class: "btn primary", href: "#/new" }, icon("plus"), "New stream")),
    myBalance === 0 && h("div", { class: "banner" },
      h("span", {}, wallet().kind === "burner" && !storagePersists()
        ? "This browser blocks site storage, so this demo wallet is forgotten when the page reloads and anything sent to it is lost. Allow storage for this site, or use Adena, before funding it."
        : NET.faucet ? "This wallet has no testnet GNOT yet. Copy your address and request some from the faucet."
        : "This wallet has no GNOT yet."),
      h("span", { style: "display:flex;gap:8px" },
        h("button", { onclick: () => navigator.clipboard?.writeText(w.address).then(() => toast("Address copied")) }, "Copy address"),
        NET.faucet && h("a", { class: "btn primary", href: NET.faucet, target: "_blank", rel: "noopener" }, "Open faucet"),
      ),
    ),
    h("h2", {}, icon("incoming"), "Incoming", h("span", {}, inc.length)),
    grid(inc, "Nobody is streaming to you yet. Share your address to get paid by the second."),
    h("h2", {}, icon("external"), "Outgoing", h("span", {}, out.length)),
    grid(out, "You have not opened a stream yet."),
  ];
}

// The live wall: protocol-wide numbers that move, built to be left on a
// big screen. Everything on it is computed from on-chain stream schedules.
function liveWall(list) {
  const total = h("div", { class: "wall-total amount" }, "");
  const perSec = h("b", {}, "");
  const active = h("b", {}, "");
  let lastWhole = null;
  const update = (t) => {
    let unlocked = 0, flow = 0, n = 0;
    for (const s of list) {
      // Same schedule math as the stream cards, so the wall is their sum.
      unlocked += chain.vested(s, t);
      if (chain.statusOf(s, t) === "streaming") {
        flow += s.deposit / (s.end - s.start);
        n++;
      }
    }
    total.textContent = fmt(unlocked);
    perSec.textContent = fmt(flow) + " GNOT";
    active.textContent = n;
    // The chime marks GNOT the realm has really unlocked: whole seconds only.
    const sec = Math.floor(t);
    const whole = Math.floor(list.reduce((sum, s) => sum + chain.vested(s, sec), 0) / UGNOT);
    if (lastWhole !== null && whole > lastWhole) {
      total.classList.remove("pulse");
      void total.offsetWidth;
      total.classList.add("pulse");
      sound.drop();
    }
    lastWhole = whole;
  };
  update(now());
  tickers.add(update);

  const qr = qrcode(0, "M");
  qr.addData(location.href.split("#")[0]);
  qr.make();
  const code = h("div", { class: "qr", title: "Scan to open Trickle on your phone" });
  code.innerHTML = qr.createSvgTag({ cellSize: 3, margin: 2, scalable: true });

  return h("div", { class: "wall" },
    waterArt(),
    h("div", { class: "wall-copy" },
      h("div", { class: "k" }, icon("flow"), "GNOT unlocked by the latest streams"),
      total,
      h("div", { class: "wall-sub" }, active, " streams flowing · ", perSec, " every second"),
    ),
    h("div", { class: "qr-box" }, code, h("small", {}, "Scan to join")),
  );
}

async function viewExplore() {
  const [st, list] = await Promise.all([chain.stats(), chain.latest(50)]);
  clockOffset = st.now - Date.now() / 1000;
  return [
    h("div", { class: "title-row" },
      h("h1", {}, "Live on ", h("em", {}, NET.label)),
      h("a", { class: "realm", href: REALM_URL, target: "_blank", rel: "noopener" }, "Trickle realm", icon("external"))),
    liveWall(list),
    statsRow(st),
    h("h2", {}, "Latest streams", h("span", {}, list.length)),
    grid(list, "No streams yet. Be the first."),
  ];
}

function scheduleFields() {
  const field = (id, name, hint, unit) => h("div", { class: "two" },
    h("label", { for: id }, name, hint && h("span", {}, hint)),
    h("input", { id, type: "number", min: id === "dur" ? "1" : "0", step: "1",
      value: id === "dur" ? "30" : "0", required: id === "dur" }),
    h("select", { id: id + "Unit", "aria-label": name + " unit" },
      Object.keys(UNITS).map((u) => h("option", { value: u, selected: u === unit }, u))),
  );
  return [
    h("div", { class: "schedule" },
      field("dur", "Stream duration", "", "days"),
      field("cliff", "Withdrawal cliff", "No withdrawals before this", "days"),
      field("delay", "Start delay", "0 starts immediately", "hours"),
    ),
    h("label", { for: "memo" }, "Memo", h("span", {}, "Public · optional")),
    h("input", { id: "memo", type: "text", maxlength: "80", placeholder: "March salary", autocomplete: "off" }),
    h("label", { class: "check" },
      h("input", { id: "cancelable", type: "checkbox", checked: true }),
      h("span", {}, "Allow me to cancel", h("br"), h("span", { class: "muted small" }, "Only funds that haven’t unlocked will be returned to you.")),
    ),
  ];
}

function readSchedule(form) {
  const v = (id) => $("#" + id, form).value;
  const secs = (id) => Math.round(Number(v(id) || 0) * UNITS[v(id + "Unit")]);
  const durationS = secs("dur"), cliffS = secs("cliff"), delayS = secs("delay");
  if (!(durationS > 0)) throw new Error("Enter how long the stream should run.");
  if (cliffS > durationS) throw new Error("The cliff cannot be longer than the stream.");
  if (new TextEncoder().encode(v("memo")).length > 80) throw new Error("The memo is too long (80 bytes at most).");
  return { durationS, cliffS, delayS, memo: v("memo"), cancelable: $("#cancelable", form).checked };
}

const toUgnot = (text) => {
  const n = Number(String(text).trim());
  if (!Number.isFinite(n) || n <= 0) return NaN;
  return Math.round(n * UGNOT);
};

// Below one ugnot per second there is no honest six-decimal figure to quote.
const perSecond = (ugnot) => (ugnot >= 1 ? ` (${fmt(ugnot, 6)} per second)` : "");

// What the network takes on top of the streamed amount.
function costNote(streams) {
  const fee = feeFor(gasFor(streams));
  return `Network fee ${fmtShort(fee)} GNOT, plus about ${fmtShort(streams * STORAGE_PER_STREAM_UGNOT)} GNOT locked as the chain's storage deposit.`;
}

function describe(sch, total) {
  return [
    `${rate(total, sch.durationS)}${perSecond(total / sch.durationS)} for ${duration(sch.durationS)}`,
    sch.cliffS ? `, first withdrawal after ${duration(sch.cliffS)}` : "",
    sch.delayS ? `, starting in ${duration(sch.delayS)}` : ", starting now",
    sch.cancelable ? ". You can cancel any time." : ". Cannot be canceled by you.",
  ].join("");
}

function composer(label, fields) {
  const summary = h("div", { class: "summary", "aria-live": "polite" });
  const submit = h("button", { class: "primary", type: "submit" }, label, icon("arrow"));
  const form = h("form", { class: "panel" },
    h("section", { class: "inputs" }, fields, scheduleFields()),
    h("aside", { class: "review" },
      h("div", { class: "review-art" }, waterArt()),
      h("h2", {}, icon("flow"), "Payment summary"),
      summary,
      h("div", { class: "submit" }, submit),
      h("div", { class: "secure" }, icon("lock"), NET.label),
    ),
  );
  return { form, summary, submit };
}

async function submitPayment(form, submit, read) {
  if (busy || submit.disabled) return;
  const sender = wallet();
  if (!sender) return toast("Connect a wallet first.", true);
  submit.disabled = true;
  try {
    const d = read();
    const startAt = d.delayS ? (await chain.stats()).now + d.delayS : 0;
    if (!form.isConnected || wallet() !== sender) return;
    const args = [d.to ?? d.pairs.join(","), startAt, d.cliffS, d.durationS, d.cancelable, d.memo];
    const ok = d.pairs
      ? await send(`${d.pairs.length} streams opened`, "CreateBatch", args, d.total, d.pairs.length)
      : await send("Stream opened", "Create", args, d.total);
    if (ok) location.hash = "#/";
  } catch (e) {
    toast(e.message, true);
  } finally {
    submit.disabled = false;
  }
}

function showPayment(summary, d) {
  const count = d.pairs?.length ?? 1;
  summary.className = "summary";
  summary.replaceChildren(
    h("strong", { class: "amount" }, fmtShort(d.total), h("small", {}, " GNOT")),
    h("p", {}, d.to ? short(d.to) + " receives " : count + " streams in total: ", describe(d, d.total)),
    h("div", { class: "cost" }, costNote(count)),
  );
}

async function viewNew() {
  const { form, summary, submit } = composer("Start streaming", [
    h("label", { for: "to" }, "Recipient address"),
    h("input", { id: "to", type: "text", placeholder: "g1…", required: true, autocomplete: "off", spellcheck: "false" }),
    h("label", { for: "amt" }, "Total amount"),
    h("div", { class: "denom" },
      h("input", { id: "amt", type: "text", inputmode: "decimal", placeholder: "0.00", required: true, autocomplete: "off", "aria-label": "Total amount in GNOT" }),
      h("span", {}, "GNOT")),
  ]);
  const read = () => {
    const to = $("#to", form).value.trim();
    const total = toUgnot($("#amt", form).value);
    if (!chain.isAddress(to)) throw new Error("Enter the recipient's g1… address.");
    if (to === wallet()?.address) throw new Error("You cannot stream to yourself.");
    if (!total) throw new Error("Enter the total amount to stream.");
    return { to, total, ...readSchedule(form) };
  };
  const refresh = () => {
    try {
      showPayment(summary, read());
    } catch (e) {
      summary.className = "summary muted";
      summary.textContent = e.message;
    }
  };
  form.addEventListener("input", refresh);
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    submitPayment(form, submit, read);
  });
  refresh();
  return [h("h1", {}, "New ", h("em", {}, "stream")), h("p", { class: "lead" }, "Lock GNOT up front. Your recipient earns it second by second."), form];
}

async function viewPayroll() {
  const { form, summary, submit } = composer("Run payroll", [
    h("label", { for: "rows" }, "Recipients", h("span", {}, "Up to 50")),
    h("div", { class: "muted small" }, "One per line: address, amount in GNOT"),
    h("textarea", { id: "rows", required: true, spellcheck: "false", placeholder: "g1abc…, 1200\ng1def…, 950.5" }),
  ]);
  const read = () => {
    const rows = $("#rows", form).value.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!rows.length) throw new Error("Add at least one recipient.");
    if (rows.length > 50) throw new Error("At most 50 recipients per payroll.");
    let total = 0;
    const pairs = rows.map((line, i) => {
      const [, addr = "", amt = ""] = /^(\S+?)[,\s]+(.+)$/.exec(line) ?? [];
      if (/[,\s]/.test(amt)) throw new Error(`Line ${i + 1}: write the amount without separators, like 1200.5.`);
      const u = toUgnot(amt);
      if (!chain.isAddress(addr || "")) throw new Error(`Line ${i + 1}: not a valid g1… address.`);
      if (addr === wallet()?.address) throw new Error(`Line ${i + 1}: you cannot stream to yourself.`);
      if (!u) throw new Error(`Line ${i + 1}: enter an amount after the address.`);
      total += u;
      return `${addr}:${u}`;
    });
    return { pairs, total, ...readSchedule(form) };
  };
  const refresh = () => {
    try {
      showPayment(summary, read());
    } catch (e) {
      summary.className = "summary muted";
      summary.textContent = e.message;
    }
  };
  form.addEventListener("input", refresh);
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    submitPayment(form, submit, read);
  });
  refresh();
  return [h("h1", {}, "Team ", h("em", {}, "payroll")), h("p", { class: "lead" }, "Pay your team on the same schedule in a single transaction."), form];
}

// A payslip anyone can open from a shared link: the recipient watches the
// money arrive, no wallet needed to look.
async function viewPayslip(id, realm) {
  const [st, s] = await Promise.all([chain.stats(realm), chain.stream(id, realm)]);
  clockOffset = st.now - Date.now() / 1000;
  const big = h("div", { class: "slip-amount amount" }, "");
  const status = h("span", { class: "pill" }, "");
  const fill = h("i", {});
  const facts = h("div", { class: "slip-facts" });
  let lastWhole = null;
  const update = (t) => {
    const st2 = chain.statusOf(s, t);
    const v = chain.vested(s, t);
    big.textContent = fmt(Math.min(v, s.deposit));
    status.className = "pill " + st2;
    status.textContent = st2;
    fill.style.width = ((100 * Math.min(v, s.deposit)) / s.deposit).toFixed(3) + "%";
    const whole = Math.floor(chain.vested(s, Math.floor(t)) / UGNOT);
    if (lastWhole !== null && whole > lastWhole) sound.drop();
    lastWhole = whole;
  };
  update(now());
  tickers.add(update);
  facts.append(
    h("div", {}, h("span", {}, "From"), h("b", { class: "mono" }, short(s.sender))),
    h("div", {}, h("span", {}, "To"), h("b", { class: "mono" }, short(s.recipient))),
    h("div", {}, h("span", {}, "Rate"), h("b", {}, rate(s.deposit, s.end - s.start))),
    h("div", {}, h("span", {}, "Total"), h("b", {}, fmtShort(s.deposit) + " GNOT over " + duration(s.end - s.start))),
  );
  const link = location.href;
  const share = async () => {
    const text = `Watch this GNOT arrive every second${s.memo ? ` (${s.memo})` : ""}`;
    if (navigator.share) {
      try { await navigator.share({ title: "Trickle payslip", text, url: link }); return; }
      catch (e) { if (e?.name === "AbortError") return; }
    }
    await navigator.clipboard?.writeText(link);
    toast("Link copied");
  };
  const wa = `https://wa.me/?text=${encodeURIComponent("Watch this GNOT arrive every second: " + link)}`;
  return [
    h("section", { class: "slip" },
      waterArt(),
      h("div", { class: "slip-head" }, h("span", { class: "muted" }, `Payslip · Stream #${s.id}`), status),
      s.memo && h("h1", { class: "slip-memo" }, s.memo),
      h("div", { class: "muted small" }, "GNOT earned so far"),
      big,
      h("div", { class: "bar" }, fill),
      facts,
      h("div", { class: "actions" },
        h("button", { class: "primary", onclick: share }, icon("share"), "Share this payslip"),
        h("a", { class: "btn", href: wa, target: "_blank", rel: "noopener" }, "Send on WhatsApp"),
        h("a", { class: "btn", href: `${REALM_URL}:stream/${s.id}`, target: "_blank", rel: "noopener" }, "Verify on gno.land", icon("external")),
      ),
    ),
  ];
}

// ---------- router ----------

const routes = { "": ["home", viewHome], new: ["new", viewNew], payroll: ["payroll", viewPayroll], explore: ["explore", viewExplore] };
let renderSeq = 0;

async function route() {
  const key = location.hash.replace(/^#\/?/, "");
  const slip = /^([ps])\/(\d+)$/.exec(key);
  const slipRealm = slip?.[1] === "s" ? LEGACY_REALM : REALM;
  const [tab, view] = slip ? ["explore", () => viewPayslip(Number(slip[2]), slipRealm)] : routes[key] ?? routes[""];
  for (const a of document.querySelectorAll("#nav a")) {
    a.classList.toggle("active", a.dataset.tab === tab);
    if (a.dataset.tab === tab) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  const page = slip ? key : tab === "home" && wallet() ? "dashboard" : tab;
  if (app.dataset.page !== page) {
    app.dataset.page = page;
    app.replaceChildren(h("div", { class: "loading", role: "status" }, "Reading " + NET.label + "…"));
    window.scrollTo(0, 0);
  }
  const seq = ++renderSeq;
  try {
    tickers.clear();
    const nodes = await view();
    if (seq !== renderSeq) return;
    app.replaceChildren(...nodes.filter(Boolean));
  } catch (e) {
    if (seq !== renderSeq) return;
    tickers.clear();
    app.replaceChildren(h("div", { class: "empty offline" },
      icon("flow"), h("h2", {}, "Could not reach " + NET.label),
      h("p", {}, e.message || String(e)),
      h("button", { onclick: route }, "Retry")));
  }
}

$("#net").textContent = `${NET.label} · ${NET.chainId}`;
$("#realm-link").href = REALM_URL;
$("#realm-link").append(icon("external"));

window.addEventListener("hashchange", route);
onChange(async () => {
  await refreshBalance();
  route();
});
// Pick up new blocks: streams others opened, withdrawals made elsewhere.
setInterval(() => {
  if (busy || document.hidden || $("form", app)) return;
  const activity = $("#activity", app);
  if (activity && !wallet()) loadStats(activity);
  else route();
}, 20000);

renderWallet();
route();
restore();

const muteBtn = $("#mute");
const paintMute = () => {
  muteBtn.replaceChildren(icon(sound.isMuted() ? "muted" : "sound"), sound.isMuted() ? "Sound off" : "Sound on");
  muteBtn.setAttribute("aria-pressed", String(!sound.isMuted()));
};
muteBtn.onclick = () => {
  sound.setMuted(!sound.isMuted());
  paintMute();
  sound.drop();
};
paintMute();
