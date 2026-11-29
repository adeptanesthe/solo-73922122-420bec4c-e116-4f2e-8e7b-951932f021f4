"use strict";

const MAX_TX = 10;
const JS_SAFE_INT = 9007199254740991; // 2^53 - 1

/* ---------- precision-safe JSON parsing ----------
 * Samples may encode nonce/wei amounts as JSON integers larger than
 * Number.MAX_SAFE_INTEGER.  JSON.parse would round those silently, so we scan
 * the raw text and convert integer literals outside the safe range to exact
 * decimal strings (values inside the range stay real numbers, matching the
 * existing API field types).  The grammar handled is the strict JSON subset
 * produced by Python's json module.
 */

function safeJsonParse(text) {
  let i = 0;
  const n = text.length;

  function skipWs() {
    while (i < n && " \t\n\r".includes(text[i])) i += 1;
  }

  function parseValue() {
    skipWs();
    const c = text[i];
    if (c === "{") return parseObject();
    if (c === "[") return parseArray();
    if (c === '"') return parseString();
    if (c === "t" || c === "f") return parseBool();
    if (c === "n") return parseNull();
    return parseNumber();
  }

  function parseObject() {
    const obj = {};
    i += 1; // {
    skipWs();
    if (text[i] === "}") { i += 1; return obj; }
    for (;;) {
      skipWs();
      const key = parseString();
      skipWs();
      if (text[i] !== ":") throw new SyntaxError("expected ':'");
      i += 1;
      obj[key] = parseValue();
      skipWs();
      if (text[i] === ",") { i += 1; continue; }
      if (text[i] === "}") { i += 1; return obj; }
      throw new SyntaxError("expected ',' or '}'");
    }
  }

  function parseArray() {
    const arr = [];
    i += 1; // [
    skipWs();
    if (text[i] === "]") { i += 1; return arr; }
    for (;;) {
      arr.push(parseValue());
      skipWs();
      if (text[i] === ",") { i += 1; continue; }
      if (text[i] === "]") { i += 1; return arr; }
      throw new SyntaxError("expected ',' or ']'");
    }
  }

  function parseString() {
    if (text[i] !== '"') throw new SyntaxError("expected string");
    let out = "";
    i += 1;
    while (i < n) {
      const c = text[i];
      if (c === '"') { i += 1; return out; }
      if (c === "\\") {
        const e = text[i + 1];
        if (e === "u") {
          out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
          i += 6;
        } else {
          const map = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
          if (!(e in map)) throw new SyntaxError("bad escape");
          out += map[e];
          i += 2;
        }
      } else {
        out += c;
        i += 1;
      }
    }
    throw new SyntaxError("unterminated string");
  }

  function parseBool() {
    if (text.startsWith("true", i)) { i += 4; return true; }
    if (text.startsWith("false", i)) { i += 5; return false; }
    throw new SyntaxError("bad literal");
  }

  function parseNull() {
    if (text.startsWith("null", i)) { i += 4; return null; }
    throw new SyntaxError("bad literal");
  }

  function parseNumber() {
    const start = i;
    if (text[i] === "-") i += 1;
    if (!(text[i] >= "0" && text[i] <= "9")) throw new SyntaxError("bad number");
    const intStart = i;
    while (i < n && text[i] >= "0" && text[i] <= "9") i += 1;
    if (text[intStart] === "0" && i - intStart > 1) throw new SyntaxError("leading zero");
    let isFloat = false;
    if (text[i] === ".") {
      isFloat = true;
      i += 1;
      while (i < n && text[i] >= "0" && text[i] <= "9") i += 1;
    }
    if (text[i] === "e" || text[i] === "E") {
      isFloat = true;
      i += 1;
      if (text[i] === "+" || text[i] === "-") i += 1;
      while (i < n && text[i] >= "0" && text[i] <= "9") i += 1;
    }
    const raw = text.slice(start, i);
    if (isFloat) return Number(raw);
    // Pure integer literal: keep it exact.  Safe-range ints stay numbers so
    // existing int-typed fields keep working; huge ints become decimal strings.
    // Length <= 15 digits is always safe; 16+ digits need an exact range check.
    if (raw.length <= 15 && !raw.startsWith("-")) return Number(raw);
    const magnitude = BigInt(raw.startsWith("-") ? raw.slice(1) : raw);
    if (magnitude <= BigInt(JS_SAFE_INT)) return Number(raw);
    return raw;
  }

  const result = parseValue();
  skipWs();
  if (i !== n) throw new SyntaxError("trailing characters");
  return result;
}

// Sum decimal strings / numbers that may exceed the JS safe range.
function bigSum(values) {
  let total = 0n;
  for (const v of values) {
    if (v === undefined || v === null || v === "") continue;
    total += BigInt(String(v));
  }
  return total;
}

const el = {
  baseFee: document.getElementById("base-fee"),
  targetGas: document.getElementById("target-gas"),
  body: document.getElementById("tx-body"),
  addRow: document.getElementById("add-row"),
  counter: document.getElementById("row-counter"),
  plan: document.getElementById("plan"),
  reset: document.getElementById("reset"),
  error: document.getElementById("error"),
  result: document.getElementById("result"),
  resultBody: document.getElementById("result-body"),
  emptyState: document.getElementById("empty-state"),
  resultMeta: document.getElementById("result-meta"),
  sample: document.getElementById("sample-select"),
  loadSample: document.getElementById("load-sample"),
  footStatus: document.getElementById("foot-status"),
};

/* ---------- formatting ---------- */

function groupDigits(str) {
  const s = String(str);
  if (!/^-?\d+$/.test(s)) return s;
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function big(str) {
  return groupDigits(str);
}

function weiToGwei(str) {
  // Best-effort display of an integer wei string in gwei (up to 9 decimals).
  if (!/^\d+$/.test(String(str))) return "";
  const s = String(str).padStart(10, "0");
  const whole = s.slice(0, -9);
  const frac = s.slice(-9).replace(/0+$/, "");
  return frac ? `${groupDigits(whole)}.${frac}` : groupDigits(whole);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* ---------- row management ---------- */

function addRow(data = {}) {
  if (el.body.children.length >= MAX_TX) return;
  const tr = document.createElement("tr");
  const fields = [
    { key: "sender", cls: "", type: "text", ph: "地址或别名" },
    { key: "nonce", cls: "num", type: "text", ph: "0" },
    { key: "gas", cls: "num", type: "text", ph: "21000" },
    { key: "feeCap", cls: "num", type: "text", ph: "wei/Gas" },
    { key: "deadline", cls: "num", type: "text", ph: "1-4" },
  ];
  const idxTd = document.createElement("td");
  idxTd.className = "col-idx";
  tr.appendChild(idxTd);

  for (const f of fields) {
    const td = document.createElement("td");
    if (f.cls) td.className = f.cls;
    const input = document.createElement("input");
    input.type = f.type;
    if (f.type === "text") input.inputMode = f.key === "sender" ? "text" : "numeric";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = f.ph;
    input.dataset.key = f.key;
    if (data[f.key] !== undefined) input.value = data[f.key];
    td.appendChild(input);
    tr.appendChild(td);
  }

  const delTd = document.createElement("td");
  delTd.className = "col-del";
  const del = document.createElement("button");
  del.type = "button";
  del.className = "row-del";
  del.title = "删除该行";
  del.textContent = "×";
  del.addEventListener("click", () => {
    tr.remove();
    renumber();
  });
  delTd.appendChild(del);
  tr.appendChild(delTd);

  tr.addEventListener("input", clearError);
  el.body.appendChild(tr);
  renumber();
}

function renumber() {
  const rows = [...el.body.children];
  rows.forEach((tr, i) => {
    tr.firstElementChild.textContent = `P${i + 1}`;
  });
  el.counter.textContent = `${rows.length} / ${MAX_TX}`;
  el.addRow.disabled = rows.length >= MAX_TX;
}

function readRows() {
  return [...el.body.children].map((tr) => {
    const get = (k) => tr.querySelector(`input[data-key="${k}"]`).value.trim();
    return {
      sender: get("sender"),
      nonce: get("nonce"),
      gas: get("gas"),
      fee_cap: get("feeCap"),
      deadline: get("deadline"),
    };
  });
}

/* ---------- samples ---------- */

function loadIntoForm(data) {
  el.baseFee.value = data.base_fee ?? "";
  el.targetGas.value = data.target_gas ?? "";
  el.body.innerHTML = "";
  const rows = Array.isArray(data.payments) ? data.payments : [];
  for (const p of rows) {
    addRow({
      sender: p.sender ?? "",
      nonce: p.nonce ?? "",
      gas: p.gas ?? "",
      feeCap: p.fee_cap ?? "",
      deadline: p.deadline ?? "",
    });
  }
  if (el.body.children.length === 0) addRow();
  clearError();
}

async function loadSample(file) {
  if (!file) return;
  try {
    const res = await fetch(`/api/samples/${encodeURIComponent(file)}`);
    if (!res.ok) throw new Error("样例载入失败");
    // safeJsonParse keeps huge JSON integer nonces exact instead of rounding.
    const data = safeJsonParse(await res.text());
    loadIntoForm(data);
    el.footStatus.textContent = `已载入样例 ${file}`;
  } catch (err) {
    showError(`无法载入样例：${err.message}`);
  }
}

/* ---------- error handling ---------- */

function showError(msg) {
  el.error.textContent = msg;
  el.error.hidden = false;
}

function clearError() {
  el.error.hidden = true;
  el.error.textContent = "";
}

/* ---------- plan ---------- */

async function runPlan() {
  clearError();
  const payments = readRows();
  if (payments.length === 0) {
    showError("至少需要一笔付款。");
    return;
  }
  const payload = {
    base_fee: el.baseFee.value.trim(),
    target_gas: el.targetGas.value.trim(),
    payments,
  };
  el.plan.disabled = true;
  const oldLabel = el.plan.textContent;
  el.plan.textContent = "计算中…";
  try {
    const res = await fetch("/api/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    let data;
    try {
      data = safeJsonParse(await res.text());
    } catch {
      showError("服务器返回了无法解析的响应");
      return;
    }
    if (!res.ok) {
      showError(data.error || `请求失败（HTTP ${res.status}）`);
      return;
    }
    renderResult(data);
    el.footStatus.textContent = `计算完成 · ${new Date().toLocaleTimeString()}`;
  } catch (err) {
    showError(`网络错误：${err.message}`);
  } finally {
    el.plan.disabled = false;
    el.plan.textContent = oldLabel;
  }
}

/* ---------- rendering ---------- */

function renderResult(data) {
  el.emptyState.hidden = true;
  el.resultBody.hidden = false;
  el.resultMeta.textContent = "穷举最优";

  const blocks = data.blocks || [];
  const notOnTime = data.not_on_time || [];
  const totalGas = bigSum(blocks.map((b) => b.gas_used));

  let html = "";
  html += `
    <div class="summary-strip">
      <div class="big">${data.on_time_count}<small> / ${data.total_count}</small></div>
      <div class="sub">按期入块
        ${data.optimal ? '<span class="badge">已穷举验证最优</span>' : ""}
      </div>
      <div></div>
      <div class="sub">4 块合计 Gas <b style="color:#cfd9e8">${big(totalGas.toString())}</b>
        · 未按期 <b style="color:#f3c26b">${notOnTime.length}</b> 笔</div>
    </div>`;

  for (const b of blocks) {
    const used = BigInt(String(b.gas_used));
    const limit = BigInt(String(b.gas_limit));
    // Percentage in thousandths to keep integer precision for huge values.
    const pct1000 = limit > 0n ? (used * 1000n) / limit : 0n;
    const pct = Math.min(100, Number(pct1000) / 10);
    const full = used >= limit ? " full" : "";
    const empty = (b.txs || []).length === 0;

    html += `<div class="block-card">
      <div class="block-head">
        <span class="block-id">块 <span class="n">${b.number}</span></span>
        <span class="block-fees">
          <span>基础费 <b>${big(b.base_fee)}</b> wei/Gas</span>
          <span>≈ <b>${weiToGwei(b.base_fee)}</b> gwei</span>
          <span>下块 <b>${big(b.base_fee_next)}</b></span>
        </span>
      </div>
      <div class="gas-bar">
        <div class="gas-track"><div class="gas-fill${full}" style="width:${pct}%"></div></div>
        <span class="gas-label">${big(b.gas_used)} / ${big(b.gas_limit)} Gas</span>
      </div>`;

    if (empty) {
      html += `<div class="block-empty">空块（无交易入块）</div>`;
    } else {
      b.txs.forEach((t, i) => {
        const status = t.on_time
          ? '<span class="tx-status ok">按期</span>'
          : '<span class="tx-status late">逾期</span>';
        html += `<div class="tx-line">
          <span class="tx-pos">${String(i + 1).padStart(2, "0")}</span>
          <span class="tx-tag">${escapeHtml(t.label)}</span>
          <span class="tx-desc">${escapeHtml(t.sender)} <span class="muted">· nonce ${escapeHtml(String(t.nonce))}</span></span>
          <span class="tx-gas">${big(t.gas)} Gas · cap ${big(t.fee_cap)}</span>
          ${status}
        </div>`;
      });
    }
    html += `</div>`;
  }

  html += `<div class="late-section"><h3>未按期的付款</h3>`;
  if (notOnTime.length === 0) {
    html += `<div class="none-late">无：所有付款都在截止块前入块。</div>`;
  } else {
    for (const t of notOnTime) {
      const unplaced = t.status === "unplaced";
      html += `<div class="late-item${unplaced ? " unplaced" : ""}">
        <div class="head">
          <span><span class="label">${escapeHtml(t.label)}</span>
            · ${escapeHtml(t.sender)} · nonce ${escapeHtml(String(t.nonce))}</span>
          <span class="muted" style="color:var(--faint)">截止 块 ${escapeHtml(String(t.deadline))}</span>
        </div>
        <div class="why">${escapeHtml(t.reason)}</div>
      </div>`;
    }
  }
  html += `</div>`;

  el.resultBody.innerHTML = html;
}

/* ---------- wiring ---------- */

el.addRow.addEventListener("click", () => addRow());
el.plan.addEventListener("click", runPlan);
el.loadSample.addEventListener("click", () => loadSample(el.sample.value));
el.reset.addEventListener("click", () => {
  el.baseFee.value = "";
  el.targetGas.value = "";
  el.body.innerHTML = "";
  addRow();
  clearError();
  el.emptyState.hidden = false;
  el.resultBody.hidden = true;
  el.resultBody.innerHTML = "";
  el.resultMeta.textContent = "";
  el.footStatus.textContent = "离线页面，无外部资源";
});

// Keyboard: Cmd/Ctrl+Enter submits.
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    e.preventDefault();
    runPlan();
  }
});

// Start with an empty form; the operator can load a sample with one click.
addRow();
