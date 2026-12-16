(function () {
"use strict";

/* ==========================================================================
   store.js —— 本地数据层（IndexedDB）
   与后端 app.py 相同的业务逻辑与端点语义，供无后端环境（手机 PWA）使用。
   模式探测：/api/settings 可达 → 走服务器；否则全部请求走 localApi()。
   ========================================================================== */
const DB_NAME = "workplan";
const DB_VER = 2;
const STORES = ["settings", "workdays", "projects", "recurring_tasks",
  "recurring_skips", "tasks", "task_actions", "reports", "overtime_logs"];
const RULE_TYPES = ["weekly", "every_n_workdays", "monthly", "weekly_last_workday"];
const STATUS_SET = ["todo", "doing", "done"];
const STATUS_CN = { todo: "待办", doing: "进行中", done: "已完成" };

let _db = null;
function ensureStores(db) {
  if (!db.objectStoreNames.contains("settings"))
    db.createObjectStore("settings", { keyPath: "key" });
  if (!db.objectStoreNames.contains("workdays"))
    db.createObjectStore("workdays", { keyPath: "day" });
  if (!db.objectStoreNames.contains("projects"))
    db.createObjectStore("projects", { keyPath: "id", autoIncrement: true });
  if (!db.objectStoreNames.contains("recurring_tasks"))
    db.createObjectStore("recurring_tasks", { keyPath: "id", autoIncrement: true });
  if (!db.objectStoreNames.contains("recurring_skips"))
    db.createObjectStore("recurring_skips", { keyPath: ["recurring_id", "source_day"] });
  if (!db.objectStoreNames.contains("tasks"))
    db.createObjectStore("tasks", { keyPath: "id", autoIncrement: true });
  if (!db.objectStoreNames.contains("task_actions"))
    db.createObjectStore("task_actions", { keyPath: "id", autoIncrement: true });
  if (!db.objectStoreNames.contains("reports"))
    db.createObjectStore("reports", { keyPath: "week" });
  if (!db.objectStoreNames.contains("overtime_logs"))
    db.createObjectStore("overtime_logs", { keyPath: "day" });
}
function idb() {
  if (_db) return Promise.resolve(_db);
  return new Promise((res, rej) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = e => ensureStores(e.target.result);
    req.onsuccess = () => { _db = req.result; res(_db); };
    req.onerror = () => {
      // 版本冲突（如旧代码请求 v1 但库已是 v2）时，用当前版本打开，避免卡死
      const err = req.error && req.error.name;
      if (err === "VersionError") {
        const plain = indexedDB.open(DB_NAME);
        plain.onsuccess = () => { _db = plain.result; res(_db); };
        plain.onerror = () => rej(plain.error);
      } else {
        rej(req.error);
      }
    };
  });
}

function tx(store, mode = "readonly") {
  return idb().then(db => db.transaction(store, mode).objectStore(store));
}
function reqP(request) {
  return new Promise((res, rej) => {
    request.onsuccess = () => res(request.result);
    request.onerror = () => rej(request.error);
  });
}
const sGet = (s, key) => tx(s).then(o => reqP(o.get(key)));
const sAll = s => tx(s).then(o => reqP(o.getAll()));
const sPut = (s, val) => tx(s, "readwrite").then(o => reqP(o.put(val)));
const sDel = (s, key) => tx(s, "readwrite").then(o => reqP(o.delete(key)));
const sClear = s => tx(s, "readwrite").then(o => reqP(o.clear()));
async function nextId(store) {
  const all = await sAll(store);
  return all.length ? Math.max(...all.map(x => x.id || 0)) + 1 : 1;
}

/* ---------------- 时间工具（与后端 datetime('now','localtime') 格式对齐） */
function pad2(n) { return String(n).padStart(2, "0"); }
function fmtDate(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function nowTS() {
  const d = new Date();
  return `${fmtDate(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function todayISO() { return fmtDate(new Date()); }
function parseD(s) { return s ? new Date(s + "T00:00:00") : null; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }

function isoWeek(d) {
  const dt = new Date(d + "T00:00:00");
  const day = (dt.getDay() + 6) % 7;                 // Mon=0
  dt.setDate(dt.getDate() - day + 3);                // 本周四
  const firstThu = new Date(dt.getFullYear(), 0, 4);
  const fd = (firstThu.getDay() + 6) % 7;
  firstThu.setDate(firstThu.getDate() - fd + 3);     // 第一个周四
  const week = 1 + Math.round((dt - firstThu) / (7 * 864e5));
  return `${dt.getFullYear()}-W${pad2(week)}`;
}
function weekMonday(ws) {
  const [y, w] = ws.split("-W").map(Number);
  const jan4 = new Date(y, 0, 4);
  const fd = (jan4.getDay() + 6) % 7;
  const mon = new Date(jan4);
  mon.setDate(jan4.getDate() - fd);                  // 第 1 周的周一
  mon.setDate(mon.getDate() + (w - 1) * 7);
  return mon;
}

/* ---------------- 设置 / 工作日规则 */
async function getSetting(key, def = null) {
  const row = await sGet("settings", key);
  return row ? row.value : def;
}
async function setSetting(key, value) {
  await sPut("settings", { key, value: String(value) });
}
async function clearSetting(key) { await sDel("settings", key); }

async function autoKind(dayStr) {
  const anchorWeek = await getSetting("anchor_week") || isoWeek(todayISO());
  const anchorType = await getSetting("anchor_type") || "big";
  const d = parseD(dayStr);
  let delta = 0;
  try { delta = Math.floor((weekMonday(isoWeek(dayStr)) - weekMonday(anchorWeek)) / (7 * 864e5)); }
  catch (e) { delta = 0; }
  const smallWeek = anchorType === "big" ? (delta % 2 !== 0) : (delta % 2 === 0);
  const wd = (d.getDay() + 6) % 7; // Mon=0..Sun=6
  if (wd < 5) return "work";
  if (wd === 5) return smallWeek ? "work" : "rest";
  return "rest";
}
async function dayKind(dayStr) {
  const row = await sGet("workdays", dayStr);
  return row ? row.kind : autoKind(dayStr);
}
async function nextWorkday(dayStr, limit = 14) {
  const d = parseD(dayStr);
  for (let i = 0; i <= limit; i++) {
    const x = fmtDate(addDays(d, i));
    if (await dayKind(x) === "work") return x;
  }
  return dayStr;
}

/* ---------------- 循环任务规则（与后端 rule_dates 逐行对齐） */
async function ruleDates(tpl, untilStr) {
  const startS = tpl.start_date;
  const endS = tpl.end_date && tpl.end_date <= untilStr ? tpl.end_date : untilStr;
  let cfg = {};
  try { cfg = JSON.parse(tpl.rule_config || "{}"); } catch (e) { cfg = {}; }
  const onlyWork = !!cfg.only_workdays;
  const out = [];
  const end = endS;
  if (tpl.rule_type === "weekly") {
    const weekdays = (cfg.weekdays || [1]).map(Number);
    const interval = Math.max(1, parseInt(cfg.interval_weeks || 1, 10));
    let cur = weekMonday(cfg.anchor_week || isoWeek(startS));
    while (cur <= parseD(endS) && cur <= addDays(parseD(endS), 7)) {
      for (const wd of weekdays) {
        const x = addDays(cur, wd - 1);
        const xs = fmtDate(x);
        if (startS <= xs && xs <= endS) out.push(xs);
      }
      cur = addDays(cur, 7 * interval);
    }
  } else if (tpl.rule_type === "every_n_workdays") {
    const interval = Math.max(1, parseInt(cfg.interval || 2, 10));
    let count = 0;
    let d = parseD(startS);
    while (fmtDate(d) <= endS && out.length < 2000) {
      const ds = fmtDate(d);
      if (await dayKind(ds) === "work") {
        count++;
        if (count % interval === 0) out.push(ds);
      }
      d = addDays(d, 1);
    }
  } else if (tpl.rule_type === "monthly") {
    const md = cfg.month_day === undefined ? 1 : cfg.month_day;
    let [y, m] = [parseD(startS).getFullYear(), parseD(startS).getMonth() + 1];
    let guard = 0;
    while (new Date(y, m - 1, 1) <= parseD(endS) && guard++ < 2400) {
      let cand = null;
      if (md === "last_workday") {
        let c = new Date(y, m - 1, 28);
        while (c.getMonth() === m - 1) {
          const nxt = addDays(c, 1);
          if (nxt.getMonth() !== m - 1) break;
          c = nxt;
        }
        while (c.getMonth() === m - 1 && await dayKind(fmtDate(c)) !== "work") c = addDays(c, -1);
        cand = c;
      } else {
        const daynum = Math.max(1, Math.min(parseInt(md, 10) || 1, 28));
        let c = new Date(y, m - 1, daynum);
        if (fmtDate(c) < startS) c = parseD(startS);
        if (onlyWork) c = parseD(await nextWorkday(fmtDate(c)));
        cand = c;
      }
      const cs = fmtDate(cand);
      if (startS <= cs && cs <= endS && cand.getMonth() === m - 1) out.push(cs);
      m++; if (m > 12) { m = 1; y++; }
    }
  } else if (tpl.rule_type === "weekly_last_workday") {
    // 每周最后一个工作日：从该周周日往前找上班日
    const start = parseD(startS);
    let cur = parseD(startS);
    cur.setDate(cur.getDate() - ((cur.getDay() + 6) % 7)); // 周一
    let guard = 0;
    while (cur <= addDays(parseD(endS), 7) && guard++ < 2000) {
      let cand = null;
      for (let i = 6; i >= 0; i--) {
        const ds = fmtDate(addDays(cur, i));
        if (ds < startS) continue;
        if (await dayKind(ds) === "work") { cand = ds; break; }
      }
      if (cand && cand <= endS) out.push(cand);
      cur = addDays(cur, 7);
    }
  }
  return out;
}

async function ensureRecurring() {
  const today = todayISO();
  if (await getSetting("last_recurring_gen") === today) return;
  const until = fmtDate(addDays(new Date(), 90));
  const tpls = (await sAll("recurring_tasks")).filter(t => t.active);
  for (const tpl of tpls) {
    let cfg = {};
    try { cfg = JSON.parse(tpl.rule_config || "{}"); } catch (e) {}
    const onlyWork = !!cfg.only_workdays;
    for (const source of await ruleDates(tpl, until)) {
      const skips = await sAll("recurring_skips");
      if (skips.some(s => s.recurring_id === tpl.id && s.source_day === source)) continue;
      const tasks = await sAll("tasks");
      if (tasks.some(t => t.recurring_id === tpl.id && t.source_day === source)) continue;
      const target = onlyWork ? await nextWorkday(source) : source;
      if (target > until) continue;
      await sPut("tasks", {
        title: tpl.title, notes: tpl.notes || "", project_id: tpl.project_id || null,
        week: isoWeek(target), day: target, status: "todo", priority: tpl.priority,
        due_date: null, sort_order: 0, recurring_id: tpl.id, source_day: source,
        created_at: nowTS(), updated_at: nowTS(), completed_at: null,
      });
    }
  }
  await setSetting("last_recurring_gen", today);
}

/* ---------------- 任务行组装（与后端 TASK_SELECT 对齐） */
function taskToDict(t, project, actions) {
  const acts = actions || [];
  return {
    id: t.id, title: t.title, notes: t.notes, project_id: t.project_id,
    week: t.week, day: t.day, status: t.status, priority: t.priority,
    due_date: t.due_date, sort_order: t.sort_order, created_at: t.created_at,
    completed_at: t.completed_at || null,
    project_name: project ? project.name : null,
    project_color: project ? project.color : null,
    actions_total: acts.length,
    actions_done: acts.filter(a => a.done).length,
    recurring_id: t.recurring_id || null, source_day: t.source_day || null,
  };
}
async function taskDictById(tid) {
  const t = await sGet("tasks", tid);
  if (!t) return null;
  const project = t.project_id ? await sGet("projects", t.project_id) : null;
  const acts = (await sAll("task_actions")).filter(a => a.task_id === tid);
  return taskToDict(t, project, acts);
}

/* ---------------- 周报草稿（与后端 build_report_draft 对齐） */
async function buildReportDraft(week) {
  const mon = weekMonday(week), sun = addDays(mon, 6);
  const tasks = await sAll("tasks");
  const projects = await sAll("projects");
  const acts = await sAll("task_actions");
  const pmap = {}; projects.forEach(p => pmap[p.id] = p);
  const amap = {}; acts.forEach(a => { (amap[a.task_id] = amap[a.task_id] || []).push(a); });
  const rows = tasks.filter(t => t.week === week)
    .sort((a, b) => (a.project_id || 0) - (b.project_id || 0) || String(a.completed_at || "").localeCompare(String(b.completed_at || "")));
  const today = todayISO();
  const overdue = tasks.filter(t => t.due_date && t.due_date < today && t.status !== "done")
    .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)));
  const ser = t => ({
    ...taskToDict(t, pmap[t.project_id], amap[t.id] || []),
  });
  const done = rows.filter(r => r.status === "done").map(ser);
  const doing = rows.filter(r => r.status === "doing").map(ser);
  const todo = rows.filter(r => r.status === "todo").map(ser);
  const actLines = r => (amap[r.id] || []).filter(a => a.done)
    .sort((a, b) => String(a.completed_at || "").localeCompare(String(b.completed_at || "")))
    .map(a => `  - 行动「${a.title}」${a.completed_at ? `（${a.completed_at} 完成）` : ""}`);
  const L = [`# 工作周报（${week}：${fmtDate(mon).slice(5).replace("-", ".")} - ${fmtDate(sun).slice(5).replace("-", ".")}）`, ""];
  L.push(`> 生成时间：${today} ｜ 本周任务 ${rows.length} 项，完成 ${done.length} 项，完成率 ${rows.length ? Math.round(done.length / rows.length * 100) : 0}%`);
  L.push("", "## 一、本周完成工作");
  if (done.length) done.forEach(r => {
    const proj = r.project_name ? `【${r.project_name}】` : "";
    const when = r.completed_at ? `（${r.completed_at} 完成）` : "";
    const acts2 = r.actions_total ? `，行动 ${r.actions_done}/${r.actions_total}` : "";
    L.push(`- ${proj}${r.title}${when}${acts2}`);
    L.push(...actLines(r));
  }); else L.push("- （本周暂无已完成任务）");
  L.push("", "## 二、进行中工作");
  if (doing.length) doing.forEach(r => {
    const proj = r.project_name ? `【${r.project_name}】` : "";
    const acts2 = r.actions_total ? `，行动 ${r.actions_done}/${r.actions_total}` : "";
    L.push(`- ${proj}${r.title}（${STATUS_CN[r.status] || r.status}${acts2}）`);
    L.push(...actLines(r));
  }); else L.push("- （无）");
  L.push("", "## 三、下周计划");
  if (todo.length) todo.forEach(r => {
    const proj = r.project_name ? `【${r.project_name}】` : "";
    L.push(`- ${proj}${r.title}`);
  }); else L.push("- （无）");
  L.push("", "## 四、风险与问题");
  if (overdue.length) {
    L.push(`- 存在 ${overdue.length} 项逾期任务：`);
    overdue.slice(0, 10).forEach(r => {
      const proj = r.project_name ? `【${r.project_name}】` : "";
      L.push(`  - ${proj}${r.title}（截止 ${r.due_date}）`);
    });
  } else L.push("- （无逾期任务）");
  L.push("", "## 五、备注", "- ");
  return L.join("\n");
}

/* ---------------- 本地 API 路由（与后端端点语义一致） */
function jerr(msg, code = 400) { return { __status: code, error: msg }; }
function jok(data, code = 200) {
  // 数组响应走 __arr 通道，避免对象展开破坏数组结构
  if (Array.isArray(data)) return { __status: code, __arr: data };
  return { __status: code, ...data };
}

async function localApi(path, opt = {}) {
  const method = (opt.method || "GET").toUpperCase();
  let body = {};
  if (opt.body) { try { body = JSON.parse(opt.body); } catch (e) { body = {}; } }
  const m = path.replace(/^\/api\/?/, "").split("?");
  const seg = m[0].split("/").filter(Boolean);
  const qs = new URLSearchParams(m[1] || "");

  /* ---- settings ---- */
  if (seg[0] === "settings" && seg.length === 1 && method === "GET")
    return jok({ anchor_week: await getSetting("anchor_week") || isoWeek(todayISO()),
                 anchor_type: await getSetting("anchor_type") || "big" });
  if (seg[0] === "settings" && seg.length === 1 && method === "PUT") {
    for (const key of ["anchor_week", "anchor_type"]) {
      if (key in body) {
        if (key === "anchor_type" && !["big", "small"].includes(body[key])) return jerr("anchor_type 只能为 big 或 small");
        if (key === "anchor_week" && !/^\d{4}-W\d{2}$/.test(body[key])) return jerr("无效的周标识");
        await setSetting(key, body[key]);
      }
    }
    await clearSetting("last_recurring_gen");
    return jok({ ok: true });
  }

  /* ---- workdays ---- */
  if (seg[0] === "workdays" && seg.length === 1 && method === "GET") {
    const a = qs.get("from") || fmtDate(addDays(new Date(), -30));
    const b = qs.get("to") || fmtDate(addDays(new Date(), 60));
    const out = [];
    for (let d = parseD(a); fmtDate(d) <= b; d = addDays(d, 1)) {
      const ds = fmtDate(d);
      const row = await sGet("workdays", ds);
      out.push({ day: ds, kind: row ? row.kind : await autoKind(ds),
                 source: row ? row.source : "auto", note: row ? row.note : "",
                 auto_kind: await autoKind(ds) });
    }
    return jok(out);
  }
  if (seg[0] === "workdays" && seg[1] === "generate" && method === "POST") {
    const a = body.from || fmtDate(addDays(new Date(), -30));
    const b = body.to || fmtDate(addDays(new Date(), 90));
    let n = 0;
    for (let d = parseD(a); fmtDate(d) <= b; d = addDays(d, 1)) {
      const ds = fmtDate(d);
      const row = await sGet("workdays", ds);
      if (!row || row.source === "auto") await sPut("workdays", { day: ds, kind: await autoKind(ds), source: "auto", note: row ? row.note : "" });
      n++;
    }
    await clearSetting("last_recurring_gen");
    return jok({ ok: true, days: n });
  }
  if (seg[0] === "workdays" && seg.length === 2 && method === "PUT") {
    if (!["work", "rest"].includes(body.kind)) return jerr("kind 只能为 work 或 rest");
    await sPut("workdays", { day: seg[1], kind: body.kind, source: "manual", note: body.note || "" });
    await clearSetting("last_recurring_gen");
    return jok({ ok: true });
  }
  if (seg[0] === "workdays" && seg.length === 2 && method === "DELETE") {
    await sDel("workdays", seg[1]);
    await clearSetting("last_recurring_gen");
    return jok({ ok: true });
  }

  /* ---- recurring ---- */
  if (seg[0] === "recurring" && seg.length === 1 && method === "GET") {
    const tpls = await sAll("recurring_tasks");
    const tasks = await sAll("tasks");
    const projects = await sAll("projects");
    const out = tpls.sort((a, b) => (b.active - a.active) || (a.id - b.id)).map(t => ({
      ...t, rule_config: JSON.parse(t.rule_config || "{}"),
      project_name: t.project_id ? (projects.find(p => p.id === t.project_id) || {}).name || null : null,
      project_color: t.project_id ? (projects.find(p => p.id === t.project_id) || {}).color || null : null,
      instance_count: tasks.filter(x => x.recurring_id === t.id).length,
    }));
    return jok(out);
  }
  if (seg[0] === "recurring" && seg.length === 1 && method === "POST") {
    const title = (body.title || "").trim();
    if (!title) return jerr("标题不能为空");
    if (!RULE_TYPES.includes(body.rule_type)) return jerr("无效的循环规则");
    if (!body.start_date) return jerr("开始日期无效");
    const rec = {
      id: await nextId("recurring_tasks"),
      title, notes: body.notes || "", project_id: body.project_id || null,
      priority: parseInt(body.priority || 1, 10), rule_type: body.rule_type,
      rule_config: JSON.stringify(body.rule_config || {}),
      start_date: body.start_date, end_date: body.end_date || null,
      active: body.active === 0 || body.active === false ? 0 : 1,
      created_at: nowTS(), updated_at: nowTS(),
    };
    await sPut("recurring_tasks", rec);
    await clearSetting("last_recurring_gen");
    await ensureRecurring();
    const fresh = await sGet("recurring_tasks", rec.id);
    return jok({ ...fresh, rule_config: JSON.parse(fresh.rule_config || "{}") }, 201);
  }
  if (seg[0] === "recurring" && seg.length === 2 && method === "PATCH") {
    const rid = parseInt(seg[1], 10);
    const old = await sGet("recurring_tasks", rid);
    if (!old) return jerr("模板不存在", 404);
    const cfgOf = x => typeof x === "string" ? (JSON.parse(x || "{}")) : (x || {});
    const ruleChanged =
      (body.rule_type !== undefined ? body.rule_type : old.rule_type) !== old.rule_type ||
      ("rule_config" in body && JSON.stringify(cfgOf(body.rule_config)) !== JSON.stringify(cfgOf(old.rule_config))) ||
      (body.start_date !== undefined ? body.start_date : old.start_date) !== old.start_date ||
      (body.end_date !== undefined ? body.end_date : old.end_date) !== old.end_date;
    const upd = { ...old };
    for (const k of ["title", "notes", "project_id", "priority", "rule_type", "start_date", "end_date", "active"])
      if (k in body) upd[k] = body[k];
    if ("rule_config" in body) upd.rule_config = JSON.stringify(body.rule_config);
    upd.updated_at = nowTS();
    await sPut("recurring_tasks", upd);
    if (ruleChanged) {
      for (const t of (await sAll("tasks")).filter(t => t.recurring_id === rid && t.status !== "done"))
        await sDel("tasks", t.id);
      for (const s of (await sAll("recurring_skips")).filter(s => s.recurring_id === rid))
        await tx("recurring_skips", "readwrite").then(o => reqP(o.delete([s.recurring_id, s.source_day])));
    }
    await clearSetting("last_recurring_gen");
    await ensureRecurring();
    const fresh = await sGet("recurring_tasks", rid);
    return jok({ ...fresh, rule_config: JSON.parse(fresh.rule_config || "{}") });
  }
  if (seg[0] === "recurring" && seg.length === 2 && method === "DELETE") {
    const rid = parseInt(seg[1], 10);
    const tasks = await sAll("tasks");
    if (!body.keep_instances) {
      for (const t of tasks.filter(t => t.recurring_id === rid))
        if (t.source_day) await sPut("recurring_skips", { recurring_id: rid, source_day: t.source_day });
      for (const t of tasks.filter(t => t.recurring_id === rid)) await sDel("tasks", t.id);
    } else {
      for (const t of tasks.filter(t => t.recurring_id === rid)) {
        t.recurring_id = null; t.source_day = null; t.updated_at = nowTS();
        await sPut("tasks", t);
      }
    }
    await sDel("recurring_tasks", rid);
    return jok({ ok: true });
  }

  /* ---- actions ---- */
  if (seg[0] === "tasks" && seg[2] === "actions" && method === "GET") {
    const tid = parseInt(seg[1], 10);
    return jok((await sAll("task_actions")).filter(a => a.task_id === tid)
      .sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id)));
  }
  if (seg[0] === "tasks" && seg[2] === "actions" && method === "POST") {
    const tid = parseInt(seg[1], 10);
    const title = (body.title || "").trim();
    if (!title) return jerr("行动内容不能为空");
    const siblings = (await sAll("task_actions")).filter(a => a.task_id === tid);
    const order = siblings.length ? Math.max(...siblings.map(a => a.sort_order || 0)) + 1 : 1;
    const act = { id: await nextId("task_actions"), task_id: tid, title, done: 0,
                  sort_order: order, created_at: nowTS(), updated_at: nowTS(), completed_at: null };
    await sPut("task_actions", act);
    return jok(act, 201);
  }
  if (seg[0] === "actions" && seg.length === 2 && method === "PATCH") {
    const aid = parseInt(seg[1], 10);
    const act = await sGet("task_actions", aid);
    if (!act) return jerr("行动不存在", 404);
    if ("title" in body) act.title = (body.title || "").trim();
    if ("done" in body) {
      act.done = body.done ? 1 : 0;
      act.completed_at = body.done ? todayISO() : null;
    }
    act.updated_at = nowTS();
    await sPut("task_actions", act);
    return jok(act);
  }
  if (seg[0] === "actions" && seg.length === 2 && method === "DELETE") {
    await sDel("task_actions", parseInt(seg[1], 10));
    return jok({ ok: true });
  }

  /* ---- today ---- */
  if (seg[0] === "today" && method === "GET") {
    await ensureRecurring();
    const today = todayISO();
    const tasks = await sAll("tasks");
    const projects = await sAll("projects");
    const acts = await sAll("task_actions");
    const pmap = {}; projects.forEach(p => pmap[p.id] = p);
    const amap = {}; acts.forEach(a => { (amap[a.task_id] = amap[a.task_id] || []).push(a); });
    const ser = t => ({ ...taskToDict(t, pmap[t.project_id], amap[t.id] || []), actions: amap[t.id] || [] });
    const overdue = tasks.filter(t => t.due_date && t.due_date < today && t.status !== "done")
      .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)));
    const todays = tasks.filter(t => t.day === today).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
    return jok({ today, overdue: overdue.map(ser), tasks: todays.map(ser) });
  }

  /* ---- projects ---- */
  if (seg[0] === "projects" && seg.length === 1 && method === "GET")
    return jok((await sAll("projects")).sort((a, b) => (a.archived - b.archived) || (a.id - b.id)));
  if (seg[0] === "projects" && seg.length === 1 && method === "POST") {
    const name = (body.name || "").trim();
    if (!name) return jerr("项目名称不能为空");
    if (body.start_date && body.end_date && body.end_date < body.start_date)
      return jerr("结束日期不能早于开始日期");
    const p = { id: await nextId("projects"), name, color: body.color || "#4f8ef7",
                start_date: body.start_date || null,
                end_date: body.end_date || null, archived: 0,
                created_at: nowTS(), updated_at: nowTS() };
    await sPut("projects", p);
    return jok(p, 201);
  }
  if (seg[0] === "projects" && seg.length === 2 && method === "PATCH") {
    const pid = parseInt(seg[1], 10);
    const p = await sGet("projects", pid);
    if (!p) return jerr("项目不存在", 404);
    for (const k of ["name", "color", "archived", "start_date", "end_date"])
      if (k in body) p[k] = body[k] || null;
    p.updated_at = nowTS();
    await sPut("projects", p);
    return jok(p);
  }
  if (seg[0] === "projects" && seg.length === 2 && method === "DELETE") {
    const pid = parseInt(seg[1], 10);
    for (const t of (await sAll("tasks")).filter(t => t.project_id === pid)) { t.project_id = null; t.updated_at = nowTS(); await sPut("tasks", t); }
    for (const r of (await sAll("recurring_tasks")).filter(r => r.project_id === pid)) { r.project_id = null; r.updated_at = nowTS(); await sPut("recurring_tasks", r); }
    await sDel("projects", pid);
    return jok({ ok: true });
  }

  /* ---- tasks ---- */
  if (seg[0] === "tasks" && seg.length === 1 && method === "GET") {
    await ensureRecurring();
    const tasks = await sAll("tasks");
    const projects = await sAll("projects");
    const acts = await sAll("task_actions");
    const pmap = {}; projects.forEach(p => pmap[p.id] = p);
    const amap = {}; acts.forEach(a => { (amap[a.task_id] = amap[a.task_id] || []).push(a); });
    let out = tasks.map(t => taskToDict(t, pmap[t.project_id], amap[t.id] || []));
    if (qs.get("week")) out = out.filter(t => t.week === qs.get("week"));
    if (qs.get("day")) out = out.filter(t => t.day === qs.get("day"));
    if (qs.get("project_id")) out = out.filter(t => t.project_id === parseInt(qs.get("project_id"), 10));
    if (qs.get("status")) out = out.filter(t => t.status === qs.get("status"));
    if (qs.get("overdue") === "1") {
      const today = todayISO();
      out = out.filter(t => t.due_date && t.due_date < today && t.status !== "done");
    }
    const rank = { doing: 0, todo: 1, done: 2 };
    out.sort((a, b) => (rank[a.status] - rank[b.status]) || (b.priority - a.priority) ||
      (a.sort_order - b.sort_order) || (a.id - b.id));
    return jok(out);
  }
  if (seg[0] === "tasks" && seg.length === 1 && method === "POST") {
    const title = (body.title || "").trim();
    if (!title) return jerr("任务标题不能为空");
    const status = body.status || "todo";
    if (!STATUS_SET.includes(status)) return jerr("无效的任务状态");
    const week = body.week || isoWeek(todayISO());
    if (!/^\d{4}-W\d{2}$/.test(week)) return jerr("无效的周标识");
    const siblings = (await sAll("tasks")).filter(t => t.week === week && t.status === status);
    const maxOrder = siblings.length ? Math.max(...siblings.map(t => t.sort_order || 0)) + 1 : 1;
    const t = {
      id: await nextId("tasks"),
      title, notes: body.notes || "", project_id: body.project_id || null,
      week, day: body.day || null, status, priority: parseInt(body.priority || 1, 10),
      due_date: body.due_date || null, sort_order: maxOrder,
      created_at: nowTS(), updated_at: nowTS(),
      completed_at: status === "done" ? todayISO() : null,
      recurring_id: null, source_day: null,
    };
    await sPut("tasks", t);
    return jok(await taskDictById(t.id), 201);
  }
  if (seg[0] === "tasks" && seg[1] === "reorder" && method === "POST") {
    const columns = body.columns || {};
    for (const [status, ids] of Object.entries(columns)) {
      if (!STATUS_SET.includes(status)) continue;
      for (let i = 0; i < ids.length; i++) {
        const t = await sGet("tasks", ids[i]);
        if (t) { t.status = status; t.sort_order = i + 1; t.updated_at = nowTS(); await sPut("tasks", t); }
      }
    }
    return jok({ ok: true });
  }
  if (seg[0] === "tasks" && seg.length === 2 && method === "PATCH") {
    const tid = parseInt(seg[1], 10);
    const t = await sGet("tasks", tid);
    if (!t) return jerr("任务不存在", 404);
    if ("title" in body) {
      if (!(body.title || "").trim()) return jerr("任务标题不能为空");
      t.title = body.title.trim();
    }
    for (const col of ["notes", "day", "due_date", "week"])
      if (col in body) t[col] = col === "notes" ? (body[col] || "") : (body[col] || null);
    if ("project_id" in body) t.project_id = body.project_id || null;
    if ("priority" in body) t.priority = parseInt(body.priority || 1, 10);
    if ("status" in body) {
      if (!STATUS_SET.includes(body.status)) return jerr("无效的任务状态");
      if (body.status === "done" && t.status !== "done") t.completed_at = todayISO();
      else if (body.status !== "done" && t.status === "done") t.completed_at = null;
      t.status = body.status;
    }
    t.updated_at = nowTS();
    await sPut("tasks", t);
    return jok(await taskDictById(tid));
  }
  if (seg[0] === "tasks" && seg.length === 2 && method === "DELETE") {
    const tid = parseInt(seg[1], 10);
    const t = await sGet("tasks", tid);
    if (t && t.recurring_id && t.source_day)
      await sPut("recurring_skips", { recurring_id: t.recurring_id, source_day: t.source_day });
    for (const a of (await sAll("task_actions")).filter(a => a.task_id === tid))
      await sDel("task_actions", a.id);
    await sDel("tasks", tid);
    return jok({ ok: true });
  }

  /* ---- reports ---- */
  if (seg[0] === "reports" && seg.length === 2 && method === "GET") {
    const r = await sGet("reports", seg[1]);
    return jok({ week: seg[1], content: r ? r.content : "",
                 generated_at: r ? r.generated_at : null, updated_at: r ? r.updated_at : null });
  }
  if (seg[0] === "reports" && seg[2] === "generate" && method === "POST") {
    const week = seg[1];
    const content = await buildReportDraft(week);
    const now = todayISO();
    await sPut("reports", { week, content, generated_at: now, updated_at: now });
    return jok({ week, content, generated_at: now });
  }
  if (seg[0] === "reports" && seg.length === 2 && method === "PUT") {
    if (!("content" in body)) return jerr("缺少 content 字段");
    const now = todayISO();
    const old = await sGet("reports", seg[1]);
    await sPut("reports", { week: seg[1], content: body.content,
                            generated_at: old ? old.generated_at : now, updated_at: now });
    return jok({ ok: true, week: seg[1], updated_at: now });
  }

  /* ---- stats ---- */
  if (seg[0] === "stats" && method === "GET") {
    await ensureRecurring();
    const week = qs.get("week") || isoWeek(todayISO());
    const today = todayISO();
    const tasks = await sAll("tasks");
    const actions = await sAll("task_actions");
    const weekTasks = tasks.filter(t => t.week === week);
    const by = s => weekTasks.filter(t => t.status === s).length;
    const overdueN = tasks.filter(t => t.due_date && t.due_date < today && t.status !== "done").length;
    const projects = await sAll("projects");
    const prows = projects.map(p => {
      const pt = tasks.filter(t => t.project_id === p.id);
      return { id: p.id, name: p.name, color: p.color, total: pt.length,
               done: pt.filter(t => t.status === "done").length,
               doing: pt.filter(t => t.status === "doing").length,
               overdue: pt.filter(t => t.due_date && t.due_date < today && t.status !== "done").length };
    });
    const weekIds = new Set(weekTasks.map(t => t.id));
    const wActs = actions.filter(a => weekIds.has(a.task_id));
    const doneN = by("done"), total = weekTasks.length;
    return jok({ week, total, todo: by("todo"), doing: by("doing"), done: doneN,
                 overdue: overdueN, completion_rate: total ? Math.round(doneN / total * 100) : 0,
                 actions_total: wActs.length, actions_done: wActs.filter(a => a.done).length,
                 projects: prows });
  }

  // 某天所在周的最后一个工作日（按工作日表，可能跨月）；按周缓存
  async function weekLastWorkday(dayStr, cache) {
    const d = parseD(dayStr);
    const monday = fmtDate(addDays(d, -((d.getDay() + 6) % 7)));
    if (!(monday in cache)) {
      let last = null;
      for (let i = 0; i < 7; i++) {
        const x = fmtDate(addDays(parseD(monday), i));
        if (await dayKind(x) === "work") last = x;
      }
      cache[monday] = last || dayStr;
    }
    return cache[monday];
  }

  /* ---- overtime（加班统计）---- */
  if (seg[0] === "overtime" && seg.length === 1 && method === "GET") {
    const month = qs.get("month") || todayISO().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) return jerr("无效的月份格式");
    const [y, mo] = month.split("-").map(Number);
    const mstart = fmtDate(new Date(y, mo - 1, 1));
    const mend = fmtDate(new Date(y, mo, 0));
    const logs = (await sAll("overtime_logs"))
      .filter(x => x.day >= mstart && x.day <= mend).sort((a, b) => a.day < b.day ? -1 : 1);
    const targetRow = await getSetting("ot_target_" + month);
    const target = parseFloat(targetRow || 0) || 0;
    // 不加班规则：每周最后一个工作日 + 每周固定星期几（Mon=0..Sun=6）
    const skipLast = (await getSetting("ot_skip_last_workday", "1")) !== "0";
    const skipWdNum = parseInt(await getSetting("ot_skip_weekday", "2"), 10);
    const skipWd = isNaN(skipWdNum) ? null : skipWdNum;
    const today = todayISO();
    const cur = mstart > today ? mstart : today;
    let workdaysLeft = 0, workdaysTotal = 0, otDaysLeft = 0;
    const lastCache = {};
    for (let d = parseD(mstart); fmtDate(d) <= mend; d = addDays(d, 1)) {
      const iso = fmtDate(d);
      if (await dayKind(iso) === "work") {
        workdaysTotal++;
        if (iso >= cur) {
          workdaysLeft++;
          const isLast = skipLast && (await weekLastWorkday(iso, lastCache)) === iso;
          const wd = (d.getDay() + 6) % 7;
          const isFixed = skipWd !== null && wd === skipWd;
          if (!(isLast || isFixed)) otDaysLeft++;
        }
      }
    }
    const logged = Math.round(logs.reduce((s, x) => s + (parseFloat(x.hours) || 0), 0) * 100) / 100;
    const remain = Math.round(Math.max(0, target - logged) * 100) / 100;
    const achieved = target > 0 && logged >= target;
    const perDay = remain > 0 && otDaysLeft > 0 ? Math.round(remain / otDaysLeft * 100) / 100 : 0;
    const perDayRounded = perDay > 0 ? Math.ceil(perDay * 2) / 2 : 0;
    return jok({ month, target, logged, remain, workdays_total: workdaysTotal,
                 workdays_left: workdaysLeft, ot_days_left: otDaysLeft,
                 skip_last_workday: skipLast, skip_weekday: skipWd,
                 per_day: perDay, per_day_rounded: perDayRounded,
                 achieved, target_set: !!targetRow, logs });
  }
  if (seg[0] === "overtime" && seg.length === 1 && method === "POST") {
    const day = (body.day || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return jerr("无效的日期");
    const hours = parseFloat(body.hours);
    if (isNaN(hours) || hours <= 0 || hours > 24) return jerr("加班时长应在 0 到 24 小时之间");
    const old = await sGet("overtime_logs", day);
    const rec = { id: old ? old.id : await nextId("overtime_logs"), day, hours,
                  note: (body.note || "").slice(0, 200),
                  created_at: old ? old.created_at : nowTS(), updated_at: nowTS() };
    await sPut("overtime_logs", rec);
    return jok(rec);
  }
  if (seg[0] === "overtime" && seg[1] === "target" && method === "PUT") {
    const month = (body.month || "").trim();
    if (!/^\d{4}-\d{2}$/.test(month)) return jerr("无效的月份格式");
    const hours = parseFloat(body.hours);
    if (isNaN(hours) || hours < 0 || hours > 1000) return jerr("目标时长应在 0 到 1000 小时之间");
    const key = "ot_target_" + month;
    if (hours <= 0) await sDel("settings", key);
    else await setSetting(key, String(hours));
    return jok({ ok: true, month, target: hours });
  }
  if (seg[0] === "overtime" && seg[1] === "rules") {
    if (method === "GET") {
      const skipLast = (await getSetting("ot_skip_last_workday", "1")) !== "0";
      const raw = await getSetting("ot_skip_weekday", "2");
      const wd = parseInt(raw, 10);
      return jok({ skip_last_workday: skipLast, skip_weekday: isNaN(wd) ? null : wd });
    }
    if (method === "PUT") {
      const skipLast = body.skip_last_workday !== false;
      let raw = body.skip_weekday;
      if (raw === null || raw === undefined || raw === "" || raw === "none") raw = "none";
      else {
        const wd = parseInt(raw, 10);
        if (isNaN(wd) || wd < 0 || wd > 6) return jerr("skip_weekday 应为 0-6 或 null");
        raw = String(wd);
      }
      await setSetting("ot_skip_last_workday", skipLast ? "1" : "0");
      await setSetting("ot_skip_weekday", raw);
      return jok({ ok: true, skip_last_workday: skipLast,
                   skip_weekday: raw === "none" ? null : parseInt(raw, 10) });
    }
  }
  if (seg[0] === "overtime" && seg.length === 2 && method === "DELETE") {
    await sDel("overtime_logs", seg[1]);
    return jok({ ok: true });
  }

  /* ---- export / import / merge ---- */
  if (seg[0] === "export" && seg[1] === "json" && method === "GET") {
    const skips = await sAll("recurring_skips");
    return jok({
      projects: await sAll("projects"),
      tasks: await sAll("tasks"),
      task_actions: await sAll("task_actions"),
      workdays: (await sAll("workdays")).filter(w => w.source === "manual"),
      recurring_tasks: await sAll("recurring_tasks"),
      recurring_skips: skips,
      overtime_logs: await sAll("overtime_logs"),
      settings: await sAll("settings"),
      reports: await sAll("reports"),
    });
  }
  if (seg[0] === "import" && seg.length === 1 && method === "POST") {
    if (!Array.isArray(body.tasks)) return jerr("导入文件格式不正确，需包含 tasks 数组");
    for (const s of ["task_actions", "tasks", "reports", "recurring_skips", "recurring_tasks",
                     "workdays", "projects", "settings", "overtime_logs"])
      await sClear(s);
    const put = (store, cols, rows) => Promise.all((rows || []).map(async row => {
      const o = {}; cols.forEach(c => o[c] = row[c] !== undefined ? row[c] : null);
      await sPut(store, o);
    }));
    await put("projects", ["id", "name", "color", "start_date", "end_date", "archived", "created_at", "updated_at"], body.projects);
    await put("tasks", ["id", "title", "notes", "project_id", "week", "day", "status", "priority",
                        "due_date", "sort_order", "created_at", "completed_at", "recurring_id",
                        "source_day", "updated_at"], body.tasks);
    await put("task_actions", ["id", "task_id", "title", "done", "completed_at", "sort_order",
                               "created_at", "updated_at"], body.task_actions);
    await put("workdays", ["day", "kind", "source", "note"], body.workdays);
    await put("recurring_tasks", ["id", "title", "notes", "project_id", "priority", "rule_type",
                                  "rule_config", "start_date", "end_date", "active",
                                  "created_at", "updated_at"], body.recurring_tasks);
    await put("reports", ["week", "content", "generated_at", "updated_at"], body.reports);
    await put("overtime_logs", ["id", "day", "hours", "note", "created_at", "updated_at"], body.overtime_logs);
    await put("settings", ["key", "value"], body.settings);
    for (const s of (body.recurring_skips || []))
      await sPut("recurring_skips", { recurring_id: s.recurring_id, source_day: s.source_day });
    await ensureRecurring();
    return jok({ ok: true });
  }
  if (seg[0] === "import" && seg[1] === "merge" && method === "POST") {
    const data = body.data && typeof body.data === "object" ? body.data : body;
    if (!Array.isArray(data.tasks)) return jerr("合并文件格式不正确，需包含 tasks 数组");
    const dry = !!body.dry_run;
    const st = { add: {}, update: {}, skip: {}, workdays: 0, skips: 0, reports: 0, overtime: 0, update_items: [] };
    // 合并期间不自动刷新 updated_at（与后端 DROP TRIGGER 对应）：
    // 写入时统一显式携带 updated_at。
    const remaps = {};
    const MERGE_PLAN = [
      ["projects", ["name", "color", "start_date", "end_date", "archived", "created_at", "updated_at"], { }],
      ["recurring_tasks", ["title", "notes", "project_id", "priority", "rule_type", "rule_config",
                           "start_date", "end_date", "active", "created_at", "updated_at"],
       { project_id: "projects" }],
      ["tasks", ["title", "notes", "project_id", "week", "day", "status", "priority", "due_date",
                 "sort_order", "created_at", "completed_at", "recurring_id", "source_day", "updated_at"],
       { project_id: "projects", recurring_id: "recurring_tasks" }],
      ["task_actions", ["task_id", "title", "done", "completed_at", "sort_order", "created_at", "updated_at"],
       { task_id: "tasks" }],
    ];
    for (const [table, cols, fks] of MERGE_PLAN) {
      const rows = data[table] || [];
      let na = 0, nu = 0, ns = 0;
      const rmap = {};
      for (const row of rows) {
        const rid = row.id;
        if (rid === undefined || rid === null) { ns++; continue; }
        const vals = {};
        cols.forEach(c => vals[c] = row[c] !== undefined ? row[c] : null);
        if (vals.updated_at === null) vals.updated_at = vals.created_at;
        for (const [fk, src] of Object.entries(fks || {}))
          if (vals[fk] !== null && remaps[src] && remaps[src][vals[fk]] !== undefined)
            vals[fk] = remaps[src][vals[fk]];
        const local = await sGet(table, rid);
        if (!local) {
          await sPut(table, { id: rid, ...vals });
          rmap[rid] = rid; na++;
        } else if (local.created_at === vals.created_at) {
          const lu = local.updated_at, iu = vals.updated_at;
          if (iu && (!lu || String(iu) > String(lu))) {
            await sPut(table, { ...local, ...vals });
            nu++;
            if (table === "tasks" && st.update_items.length < 10)
              st.update_items.push(`更新任务 #${rid}：${row.title || ""}`);
          } else ns++;
        } else {
          const all = await sAll(table);
          const nid = all.length ? Math.max(...all.map(x => x.id || 0)) + 1 : 1;
          await sPut(table, { id: nid, ...vals });
          rmap[rid] = nid; na++;
        }
      }
      remaps[table] = rmap;
      st.add[table] = na; st.update[table] = nu; st.skip[table] = ns;
    }
    for (const w of (data.workdays || [])) {
      await sPut("workdays", { day: w.day, kind: w.kind || "work", source: w.source || "manual", note: w.note || "" });
      st.workdays++;
    }
    const rmapRec = remaps.recurring_tasks || {};
    for (const s of (data.recurring_skips || [])) {
      const rid = rmapRec[s.recurring_id] !== undefined ? rmapRec[s.recurring_id] : s.recurring_id;
      await sPut("recurring_skips", { recurring_id: rid, source_day: s.source_day });
      st.skips++;
    }
    for (const r of (data.reports || [])) {
      if (!r.week) continue;
      const local = await sGet("reports", r.week);
      const iu = r.updated_at;
      if (!local) { await sPut("reports", { week: r.week, content: r.content || "", generated_at: r.generated_at, updated_at: iu }); st.reports++; }
      else if (iu && (!local.updated_at || String(iu) > String(local.updated_at))) {
        await sPut("reports", { week: r.week, content: r.content || "", generated_at: r.generated_at, updated_at: iu });
        st.reports++;
      }
    }
    // 加班记录：按 day 唯一，updated_at 新者胜
    for (const o of (data.overtime_logs || [])) {
      if (!o.day) continue;
      const local = await sGet("overtime_logs", o.day);
      const iu = o.updated_at || o.created_at;
      if (!local) {
        await sPut("overtime_logs", { id: o.id, day: o.day, hours: o.hours || 0, note: o.note || "",
                                       created_at: o.created_at || iu, updated_at: iu });
        st.overtime++;
      } else if (iu && (!local.updated_at || String(iu) > String(local.updated_at))) {
        await sPut("overtime_logs", { ...local, hours: o.hours || 0, note: o.note || "", updated_at: iu });
        st.overtime++;
      }
    }
    if (dry) return jok({ ok: true, dry_run: true, ...st });
    await ensureRecurring();
    return jok({ ok: true, dry_run: false, ...st });
  }

  /* ---- shutdown（本地模式：数据已在 IndexedDB，提示即可） ---- */
  if (seg[0] === "shutdown" && method === "POST")
    return jok({ ok: true, msg: "本地模式：数据实时保存在浏览器中，无需关闭操作" });

  return jerr("本地模式暂不支持该接口：" + path, 404);
}

/* 统一响应包装：模拟 fetch Response 语义（ok / status / json()） */
function wrapResponse(obj) {
  const status = obj.__status || 200;
  const data = { ...obj }; delete data.__status;
  return {
    ok: status < 400, status,
    json: () => Promise.resolve(data),
  };
}
window.__workplanLocalApi = localApi;
})();
