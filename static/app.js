/* 个人工作计划管理 v2 —— 前端逻辑
 * 开源组件：dayjs、SortableJS、Chart.js */
"use strict";
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));

function todayISO() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; }
function weekMonday(weekStr) {
  const [y, w] = weekStr.split("-W").map(Number);
  const jan4 = new Date(y, 0, 4), dow = jan4.getDay() || 7;
  const mon = new Date(jan4); mon.setDate(jan4.getDate() - dow + 1 + (w - 1) * 7); return mon;
}
function toISOWeek(d) {
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  t.setDate(t.getDate() + 4 - (t.getDay() || 7));
  const yearStart = new Date(t.getFullYear(), 0, 1);
  return `${t.getFullYear()}-W${String(Math.ceil(((t - yearStart)/86400000 + 1)/7)).padStart(2,"0")}`;
}
function weekShift(weekStr, delta) { const m = weekMonday(weekStr); m.setDate(m.getDate() + delta*7); return toISOWeek(m); }
function fmtMD(iso) { if (!iso) return ""; const p = iso.split("-"); return `${+p[1]}.${+p[2]}`; }
function weekDates(weekStr) { const m = weekMonday(weekStr); return Array.from({length:7}, (_,i) => { const d = new Date(m); d.setDate(m.getDate()+i); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; }); }
const PRIORITY_CN = {0:"低",1:"普通",2:"高",3:"紧急"};
const STATUS_CN = {todo:"待办",doing:"进行中",done:"已完成"};
const WD_NAMES = ["周一","周二","周三","周四","周五","周六","周日"];
// 打字机效果：逐字显示，结尾保留闪烁光标
function typewriter(el, text, speed=120) {
  if (!el) return;
  let i = 0;
  const t = setInterval(() => {
    el.textContent = text.slice(0, ++i);
    if (i >= text.length) clearInterval(t);
  }, speed);
}
let toastTimer;
function toast(msg, isError=false) {
  const el = $("#toast"); el.textContent = msg; el.classList.toggle("error", isError); el.classList.remove("hidden");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add("hidden"), 2200);
}
// 双模式：启动时探测后端；不可达则切换本地 IndexedDB 模式（手机 PWA）
let RUN_MODE = "probing"; // "server" | "local"
async function detectMode() {
  try {
    const r = await fetch("/api/settings", { headers: { "Content-Type": "application/json" } });
    const j = await r.json().catch(() => null);
    RUN_MODE = (r.ok && j && j.anchor_week) ? "server" : "local";
  } catch (e) { RUN_MODE = "local"; }
  if (RUN_MODE === "local") {
    document.body.dataset.mode = "local";
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }
  return RUN_MODE;
}
async function api(url, opts = {}) {
  if (RUN_MODE === "local") {
    const res = wrapLocal(await window.__workplanLocalApi(url, opts));
    if (!res.ok) { let msg = `请求失败 (${res.status})`; try { msg = (await res.json()).error || msg; } catch (e) {} throw new Error(msg); }
    return res.json();
  }
  const res = await fetch(url, { headers: {"Content-Type":"application/json"}, ...opts });
  if (!res.ok) { let msg = `请求失败 (${res.status})`; try { msg = (await res.json()).error || msg; } catch(e){} throw new Error(msg); }
  return res.json();
}
// 把 store.js 的返回对象包装成 Response 风格（数组响应走 __arr 通道）
function wrapLocal(obj) {
  const status = obj.__status || 200;
  if ("__arr" in obj) {
    const arr = obj.__arr;
    return { ok: status < 400, status, json: () => Promise.resolve(arr) };
  }
  const data = { ...obj }; delete data.__status;
  return { ok: status < 400, status, json: () => Promise.resolve(data) };
}
function esc(s) { const d = document.createElement("div"); d.textContent = s == null ? "" : s; return d.innerHTML; }
function isOverdue(t) { return t.due_date && t.due_date < todayISO() && t.status !== "done"; }

const state = {
  view:"kanban", week:toISOWeek(new Date()), projects:[], tasks:[], allTasks:[], overdue:[],
  filterProject:null, editingTaskId:null, editingProjectId:null, editingRecurringId:null,
  statusChart:null, projectChart:null,
  wdWeek:toISOWeek(new Date()), wdDays:[], settings:{}, recurring:[],
  ganttMonth:new Date().toISOString().slice(0,7), todayInfo:null,
};

// ------------------------------------------------------------ 周选择条
function renderWeekBar() {
  const mon = weekMonday(state.week), sun = new Date(mon); sun.setDate(mon.getDate()+6);
  $("#week-label").textContent = `${state.week}（${fmtMD(mon.toISOString().slice(0,10))} - ${fmtMD(sun.toISOString().slice(0,10))}）`;
  const t = new Date();
  $("#today-text").textContent = `今天：${t.getFullYear()}.${t.getMonth()+1}.${t.getDate()} 周${"日一二三四五六"[t.getDay()]}`;
}

// ------------------------------------------------------------ 看板
function taskCard(t) {
  const div = document.createElement("div");
  div.className = `card prio-${t.priority} ${t.status==="done"?"done":""} ${isOverdue(t)?"overdue":""}`;
  div.dataset.id = t.id;
  const tags = [];
  if (t.recurring_id) tags.push(`<span class="tag recur-tag">⟳ 循环</span>`);
  if (t.project_name) tags.push(`<span class="tag proj" style="background:${t.project_color}">${esc(t.project_name)}</span>`);
  if (t.day) tags.push(`<span class="tag day">[D] ${fmtMD(t.day)}</span>`);
  if (t.due_date) tags.push(`<span class="tag ${isOverdue(t)?"due-over":"due"}">截止 ${fmtMD(t.due_date)}${isOverdue(t)?" 已逾期":""}</span>`);
  if (t.priority >= 2) tags.push(`<span class="tag">${PRIORITY_CN[t.priority]}优先级</span>`);
  let actions = "";
  if (t.actions_total) {
    const pct = Math.round(t.actions_done/t.actions_total*100);
    actions = `<div class="card-actions">行动 ${t.actions_done}/${t.actions_total}
      <div class="mini-bar"><div style="width:${pct}%"></div></div></div>`;
  }
  div.innerHTML = `<div class="card-title">${esc(t.title)}</div>
    ${t.notes?`<div class="card-notes">${esc(t.notes)}</div>`:""}${actions}
    <div class="card-meta">${tags.join("")}</div>`;
  div.addEventListener("click", e => { if (!e.defaultPrevented) openTaskModal(t); });
  return div;
}
// 循环任务合并卡片：一张卡代表一个循环模板，点进去看各次完成情况
function recurringCard(g) {
  const div = document.createElement("div");
  div.className = "card recurring-card";
  const first = g.insts[0], pending = g.insts.length - g.doneN;
  const tags = [`<span class="tag recur-tag">⟳ 循环</span>`];
  if (first.project_name) tags.push(`<span class="tag proj" style="background:${first.project_color}">${esc(first.project_name)}</span>`);
  tags.push(`<span class="tag day">共 ${g.insts.length} 次 · ${fmtMD(first.day||first.source_day)} 起</span>`);
  div.innerHTML = `<div class="card-title">${esc(first.title)}</div>
    <div class="card-actions">已完成 ${g.doneN}/${g.insts.length}
      <div class="mini-bar"><div style="width:${Math.round(g.doneN/g.insts.length*100)}%"></div></div></div>
    <div class="card-meta">${tags.join("")}</div>
    <div class="rec-hint">点击查看各次完成情况 ▸</div>`;
  div.addEventListener("click", () => openRecurringDetail(g.rid));
  return div;
}
function openRecurringDetail(rid) {
  const insts = state.allTasks.filter(t => t.recurring_id === rid)
    .sort((a,b)=>(a.day||a.source_day||"")<(b.day||b.source_day||"")?-1:1);
  if (!insts.length) return;
  $("#rec-detail-title").textContent = `⟳ ${insts[0].title} — 各次完成情况`;
  const list = $("#rec-detail-list");
  list.innerHTML = insts.map(t => `<div class="rec-row ${t.status==="done"?"done":""}" data-id="${t.id}">
      <input type="checkbox" ${t.status==="done"?"checked":""}>
      <span class="rec-day">[D] ${t.day||t.source_day||"未安排"}${t.source_day&&t.day&&t.source_day!==t.day?` <em>（原定 ${t.source_day}，已顺延）</em>`:""}</span>
      <span class="tag ${t.status}">${STATUS_CN[t.status]}</span>
      <span class="spacer"></span>
      <button class="btn small rec-edit">编辑</button>
    </div>`).join("");
  $("#rec-detail-modal").classList.remove("hidden");
  list.querySelectorAll(".rec-row").forEach(row => {
    const id = +row.dataset.id;
    row.querySelector("input").onchange = async e => {
      try {
        await api(`/api/tasks/${id}`,{method:"PATCH",body:JSON.stringify({status:e.target.checked?"done":"todo"})});
        await loadAll(); openRecurringDetail(rid);
        toast(e.target.checked?"已完成":"已重置为未完成");
      } catch(err){ toast(err.message,true); await loadAll(); openRecurringDetail(rid); }
    };
    row.querySelector(".rec-edit").onclick = () => {
      $("#rec-detail-modal").classList.add("hidden");
      openTaskModal(state.allTasks.find(x=>x.id===id));
    };
  });
}
function renderKanban() {
  const cols = {todo:[],doing:[],done:[]};
  // 任务总表：显示全部任务（不按周过滤）；循环任务实例按模板合并为一张卡片
  const fp = state.filterProject;
  const list = state.allTasks.filter(t => !fp || t.project_id === fp);
  const recMap = {};
  list.forEach(t => {
    if (t.recurring_id) (recMap[t.recurring_id] = recMap[t.recurring_id] || []).push(t);
    else cols[t.status].push(t);
  });
  const sortFn = (a,b) => (a.day||"9999")<(b.day||"9999")?-1:1;
  ["todo","doing","done"].forEach(st => cols[st].sort(sortFn));
  for (const [rid, insts] of Object.entries(recMap)) {
    insts.sort(sortFn);
    const doneN = insts.filter(t=>t.status==="done").length;
    const col = doneN===insts.length ? "done"
      : (doneN>0 || insts.some(t=>t.status==="doing")) ? "doing" : "todo";
    cols[col].push({__rec:true, rid:+rid, insts, doneN});
  }
  for (const st of ["todo","doing","done"]) {
    const body = $(`#col-${st}`); body.innerHTML = "";
    cols[st].forEach(t => body.appendChild(t.__rec ? recurringCard(t) : taskCard(t)));
    $(`#count-${st}`).textContent = cols[st].length;
  }
  const banner = $("#overdue-banner");
  if (state.overdue.length) {
    banner.classList.remove("hidden");
    banner.innerHTML = `<b>逾期提醒</b>：${state.overdue.length} 项任务已过截止日期 —— ` +
      state.overdue.slice(0,3).map(t=>`「${esc(t.title)}」`).join("、") + (state.overdue.length>3?" 等":"");
  } else banner.classList.add("hidden");
}
function setupKanbanDnD() {
  for (const st of ["todo","doing","done"]) new Sortable($(`#col-${st}`), { group:"kanban", animation:150, draggable:".card:not(.recurring-card)", onEnd:onKanbanDrop });
}
let reorderLock = false;
async function onKanbanDrop() {
  if (reorderLock) return; reorderLock = true;
  try {
    const columns = {};
    for (const st of ["todo","doing","done"]) columns[st] = $$(`#col-${st} .card`).map(el => +el.dataset.id);
    await api("/api/tasks/reorder", {method:"POST", body:JSON.stringify({columns})});
    await loadAll(); toast("已更新任务状态");
  } catch(e) { toast(e.message,true); await loadAll(); }
  reorderLock = false;
}

// ------------------------------------------------------------ 日历
function renderTodayBox() {
  const box = $("#today-box"); if (!box) return;
  const info = state.todayInfo || {overdue:[], tasks:[], today:todayISO()};
  const fp = state.filterProject;
  const over = info.overdue.filter(t => !fp || t.project_id===fp);
  const todays = info.tasks.filter(t => !fp || t.project_id===fp);
  if (!over.length && !todays.length) { box.innerHTML = ""; return; }
  const actHtml = a => `<div class="tb-action ${a.done?"done":""}">${a.done?"✓":"○"} ${esc(a.title)}${a.done&&a.completed_at?` <span class="a-time">${a.completed_at.slice(5)}</span>`:""}</div>`;
  const cardHtml = t => `<div class="tb-card ${t.status==="done"?"done":""} ${t.due_date&&t.due_date<info.today&&t.status!=="done"?"over":""}" data-id="${t.id}">
      <div class="tb-title">${esc(t.title)} <span class="tag ${t.status}">${STATUS_CN[t.status]}</span>
      ${t.project_name?`<span class="tag proj" style="background:${t.project_color}">${esc(t.project_name)}</span>`:""}</div>
      ${(t.actions||[]).length?`<div class="tb-actions">${t.actions.map(actHtml).join("")}</div>`:""}</div>`;
  box.innerHTML = `<div class="today-panel">
      <h3>今天要做的事（${fmtMD(info.today)} ${WD_NAMES[(new Date(info.today+"T00:00:00").getDay()+6)%7]}）</h3>
      ${over.length?`<div class="tb-overdue"><div class="tb-sub">!! 逾期未完成（${over.length}）</div>${over.map(cardHtml).join("")}</div>`:""}
      ${todays.length?`<div class="tb-today"><div class="tb-sub">今日任务（${todays.length}）</div>${todays.map(cardHtml).join("")}</div>`:""}
    </div>`;
  box.querySelectorAll(".tb-card").forEach(el => el.onclick = () => {
    const t = over.concat(todays).find(x=>x.id===+el.dataset.id); if (t) openTaskModal(t);
  });
}
function renderGantt() {
  const wrap = $("#gantt-wrap"); wrap.innerHTML = "";
  $("#gantt-label").textContent = state.ganttMonth.replace("-", " 年 ") + " 月";
  const [y, m] = state.ganttMonth.split("-").map(Number);
  const days = new Date(y, m, 0).getDate();
  const monthStart = `${state.ganttMonth}-01`, monthEnd = `${state.ganttMonth}-${String(days).padStart(2,"0")}`;
  const today = todayISO();
  const _wk = weekDates(toISOWeek(new Date()));
  const wkMonISO = _wk[0], wkSunISO = _wk[6];
  const grid = document.createElement("div"); grid.className = "gantt-grid";
  const colTpl = `200px repeat(${days}, 1fr)`;
  // 表头
  const head = document.createElement("div"); head.className = "gantt-row gantt-head";
  head.style.gridTemplateColumns = colTpl;
  head.innerHTML = `<div class="gantt-label">任务 / 项目</div>` + Array.from({length:days},(_,i)=>{
    const iso = `${state.ganttMonth}-${String(i+1).padStart(2,"0")}`;
    const wd = (new Date(iso+"T00:00:00").getDay()+6)%7;
    return `<div class="gantt-cell ${iso===today?"today":""} ${wd>=5?"weekend":""}"><span>${i+1}</span><em>${WD_NAMES[wd].slice(-1)}</em></div>`;
  }).join("");
  grid.appendChild(head);
  const fp = state.filterProject;
  // 任务起止区间 = 安排日期 ~ 截止日期（无截止则当天），与本月有交集即显示
  const overlaps = t => { if (!t.day) return false; const e = t.due_date||t.day; return t.day<=monthEnd && e>=monthStart; };
  const monthTasks = state.allTasks.filter(t => overlaps(t) && (!fp || t.project_id===fp));
  // 循环任务单独分组：一个模板一行，在各次日期上打点显示
  const recMap = {};
  monthTasks.filter(t => t.recurring_id).forEach(t => (recMap[t.recurring_id] = recMap[t.recurring_id]||[]).push(t));
  const plainTasks = monthTasks.filter(t => !t.recurring_id);
  const groups = [];
  state.projects.filter(p => !fp || p.id===fp).forEach(p => {
    const pt = plainTasks.filter(t => t.project_id===p.id);
    const prt = Object.values(recMap).filter(g => g[0].project_id===p.id);
    const hasBar = p.start_date && p.end_date && p.start_date<=monthEnd && p.end_date>=monthStart;
    if (pt.length || prt.length || hasBar) groups.push({project:p, tasks:pt, recs:prt});
  });
  const orphan = plainTasks.filter(t => !t.project_id);
  const orphanRecs = Object.values(recMap).filter(g => !g[0].project_id);
  if (orphan.length || orphanRecs.length) groups.push({project:null, tasks:orphan, recs:orphanRecs});
  if (!groups.length) { wrap.innerHTML = `<p class="view-tip">本月暂无任务。先给项目设置起止日期，或给任务安排日期。</p>`; return; }
  // 甘特长条分段：蓝=进行中、浅黄=计划中、绿=已完成、红=晚开始/延期
  function ganttSegments(t) {
    const S = t.day, E = t.due_date || t.day;
    if (!S) return [];
    const cmp = (a,b) => a<b?-1:(a>b?1:0);
    const clamp = d => d<monthStart?monthStart:(d>monthEnd?monthEnd:d);
    const dayN = d => +d.slice(8);
    const segs = [];
    const push = (s,e,cls,label) => {
      if (e<monthStart || s>monthEnd) return;   // 与本月无交集则不渲染
      s = clamp(s); e = clamp(e);
      if (s>e) return;
      segs.push({s:dayN(s), e:dayN(e), cls, label:`${fmtMD(s)} ~ ${fmtMD(e)} · ${label}`});
    };
    if (t.status==="done") {
      const C = t.completed_at ? t.completed_at.slice(0,10) : S;
      const hasDue = !!t.due_date;
      push(S, cmp(C,E)<=0?C:E, "done", "已完成");
      if (hasDue && cmp(C,E)<0) push(C, E, "plan", "提前完成，剩余计划");
      if (hasDue && cmp(C,E)>0) push(E, C, "late", "延期完成");
    } else if (today >= S) {
      const segLabel = t.status==="doing" ? "进行中" : "晚开始/逾期未开始";
      const mid = today<=E ? today : E;
      push(S, mid, t.status==="doing"?"doing":"late", segLabel);
      if (cmp(today,E)<0) push(today, E, "plan", "计划中");
      if (cmp(today,E)>0) push(E, today, "late", "已逾期");
    } else {
      push(S, E, "plan", "计划中");
    }
    return segs;
  }
  groups.forEach(g => {
    const p = g.project;
    if (p) {
      const row = document.createElement("div"); row.className = "gantt-row gantt-project";
      row.style.gridTemplateColumns = colTpl;
      let s = p.start_date&&p.start_date>monthStart?p.start_date:monthStart;
      let e = p.end_date&&p.end_date<monthEnd?p.end_date:monthEnd;
      let bar = "";
      if (p.start_date && p.end_date && p.start_date<=monthEnd && p.end_date>=monthStart) {
        const cs = +s.slice(8), ce = +e.slice(8);
        bar = `<div class="gantt-bar project" style="grid-column:${cs} / ${ce+1};background:${p.color}"></div>`;
      }
      row.innerHTML = `<div class="gantt-label" title="${esc(p.name)}"><b>[P] ${esc(p.name)}</b>
        ${p.start_date?`<span class="gantt-range">${fmtMD(p.start_date)}-${fmtMD(p.end_date)}</span>`:""}</div>`
        + Array.from({length:days},(_,i)=>`<div class="gantt-cell ${i+1===+today.slice(8)&&state.ganttMonth===today.slice(0,7)?"today":""}"></div>`).join("") + bar;
      row.querySelector(".gantt-label").onclick = () => openProjectModal(p);
      grid.appendChild(row);
    }
    g.tasks.sort((a,b)=>(a.day||"")<(b.day||"")?-1:1).forEach(t => {
      const row = document.createElement("div"); row.className = "gantt-row gantt-task";
      row.style.gridTemplateColumns = colTpl;
      row.innerHTML = `<div class="gantt-label" title="${esc(t.title)}">${p?"└ ":""}${esc(t.title)}</div>`
        + Array.from({length:days},(_,i)=>`<div class="gantt-cell ${i+1===+today.slice(8)&&state.ganttMonth===today.slice(0,7)?"today":""}"></div>`).join("");
      ganttSegments(t).forEach(seg => {
        const el = document.createElement("div");
        el.className = `gantt-bar task ${seg.cls}`;
        el.style.gridColumn = `${seg.s} / ${seg.e+1}`;
        el.title = `${t.title} · ${STATUS_CN[t.status]} · ${seg.label}`;
        if (seg.cls==="done") el.textContent = "✓";
        el.onclick = () => openTaskModal(t);
        row.appendChild(el);
      });
      grid.appendChild(row);
    });
    // 循环任务行：一个模板一行，各次日期按状态打点（绿=已完成、蓝=本周进行中、红=过期未完成、灰=未进行）
    (g.recs||[]).forEach(list => {
      list = list.slice().sort((a,b)=>(a.day||"")<(b.day||"")?-1:1);
      const row = document.createElement("div"); row.className = "gantt-row gantt-task gantt-recur";
      row.style.gridTemplateColumns = colTpl;
      const t0 = list[0];
      const doneN = list.filter(t=>t.status==="done").length;
      row.innerHTML = `<div class="gantt-label" title="${esc(t0.title)}">${p?"└ ":""}⟳ ${esc(t0.title)}
        <span class="gantt-range">本月 ${list.length} 次 · 完成 ${doneN}</span></div>`
        + Array.from({length:days},(_,i)=>`<div class="gantt-cell ${i+1===+today.slice(8)&&state.ganttMonth===today.slice(0,7)?"today":""}"></div>`).join("");
      list.filter(t=>t.day && t.day>=monthStart && t.day<=monthEnd).forEach(t => {
        let cls, label;
        if (t.status==="done") { cls = "done"; label = "已完成"; }
        else if (t.day >= wkMonISO && t.day <= wkSunISO) { cls = "week"; label = "本周·进行中"; }
        else if (t.day < today) { cls = "over"; label = "到期未完成·延期"; }
        else { cls = "pending"; label = "未进行"; }
        const d = +t.day.slice(8);
        const el = document.createElement("div");
        el.className = `gantt-bar task recur-dot ${cls}`;
        el.style.gridColumn = `${d} / ${d+1}`;
        el.title = `${t0.title} · ${fmtMD(t.day)} · ${label}`;
        if (t.status==="done") el.textContent = "✓";
        el.onclick = () => openTaskModal(t);
        row.appendChild(el);
      });
      grid.appendChild(row);
    });
  });
  wrap.appendChild(grid);
}
function renderCalendar() {
  renderTodayBox();
  const wrap = $("#calendar-week"); wrap.innerHTML = "";
  const dates = weekDates(state.week);
  // 用全部任务按日期区间铺开：跨周任务在本周覆盖的每一天都显示，不再受 week 归属限制
  const list = state.allTasks.filter(t => !state.filterProject || t.project_id===state.filterProject);
  const wdMap = {}; state.wdDays.forEach(d => wdMap[d.day] = d);
  const projMap = {}; state.projects.forEach(p => projMap[p.id] = p);
  // 区间：优先用任务自己的 day/due_date；任务没日期则用所属项目的 start_date/end_date
  const span = t => {
    if (t.day || t.due_date) return { s: t.day || t.due_date, e: t.due_date || t.day };
    const p = t.project_id && projMap[t.project_id];
    if (p && (p.start_date || p.end_date)) return { s: p.start_date || p.end_date, e: p.end_date || p.start_date };
    return { s: null, e: null };
  };
  const covers = (t, iso) => { const {s,e} = span(t); return !!(s && e && s <= iso && iso <= e); };
  const pool = document.createElement("div"); pool.className = "unscheduled";
  const unscheduled = list.filter(t => { const {s,e} = span(t); return !s || !e; });
  pool.innerHTML = `<div class="cal-head">[ ] 未安排 <span class="date-num">${unscheduled.length} 项</span></div>`;
  const poolBody = document.createElement("div"); poolBody.className = "cal-body";
  unscheduled.forEach(t => poolBody.appendChild(taskCard(t)));
  pool.appendChild(poolBody); wrap.appendChild(pool);
  dates.forEach((iso,i) => {
    const rest = wdMap[iso] && wdMap[iso].kind === "rest";
    const col = document.createElement("div");
    col.className = `cal-day ${iso===todayISO()?"today":""} ${rest?"rest-day":""}`;
    col.innerHTML = `<div class="cal-head">${WD_NAMES[i]}<span><span class="date-num">${fmtMD(iso)}${rest?" 休":""}</span>
      <button class="add" data-day="${iso}" title="新建任务">＋</button></span></div>`;
    const body = document.createElement("div"); body.className = "cal-body";
    // 区间覆盖当天的任务全部显示（跨周任务本周每天都会出现）
    list.filter(t => covers(t, iso)).forEach(t => body.appendChild(taskCard(t)));
    col.appendChild(body); wrap.appendChild(col);
  });
  new Sortable(wrap.querySelector(".unscheduled .cal-body"), {group:"cal",animation:150,onEnd:()=>{}});
  $$(".cal-day .cal-body").forEach(body => {
    new Sortable(body, {group:"cal",animation:150,onEnd:async evt => {
      const id = +evt.item.dataset.id;
      const dayCol = evt.to.closest(".cal-day");
      const newDay = dayCol ? dayCol.querySelector(".add").dataset.day : null;
      try { await api(`/api/tasks/${id}`,{method:"PATCH",body:JSON.stringify({day:newDay})}); toast(newDay?`已安排到 ${fmtMD(newDay)}`:"已取消安排"); await loadAll(); }
      catch(e){ toast(e.message,true); await loadAll(); }
    }});
  });
  $$(".cal-day .add").forEach(btn => btn.addEventListener("click", () => openTaskModal(null, btn.dataset.day)));
}

// ------------------------------------------------------------ 工作日表
async function loadWorkdays() {
  $("#wd-week-tag").textContent = state.wdWeek;
  const wdDates = weekDates(state.wdWeek);
  state.wdDays = await api(`/api/workdays?from=${wdDates[0]}&to=${wdDates[wdDates.length-1]}`);
  state.settings = await api("/api/settings");
  $("#anchor-week").value = state.settings.anchor_week;
  $("#anchor-type").value = state.settings.anchor_type;
  const wrap = $("#workday-grid"); wrap.innerHTML = "";
  state.wdDays.forEach((d,i) => {
    const work = d.kind === "work";
    const col = document.createElement("div");
    col.className = `wd-col ${work?"":"rest"} ${d.day===todayISO()?"today":""}`;
    col.innerHTML = `<div class="wd-head">${WD_NAMES[i]}</div><div class="wd-date">${fmtMD(d.day)}</div>
      <button class="wd-toggle ${work?"work":"rest"}" data-day="${d.day}">${work?"● 上班":"○ 休息"}</button>
      <input class="wd-note" data-day="${d.day}" value="${esc(d.note)}" placeholder="备注(如：国庆节)">
      <div class="wd-source">${d.source==="manual"?"[M] 手动标记" : d.auto_kind===d.kind?"[A] 自动规则":"[O] 规则已覆盖"}</div>
      ${d.source==="manual"?`<button class="wd-reset" data-day="${d.day}">↩ 恢复自动</button>`:""}`;
    col.querySelector(".wd-toggle").addEventListener("click", async ev => {
      const kind = ev.target.textContent.includes("上班") ? "rest" : "work";
      const note = col.querySelector(".wd-note").value;
      await api(`/api/workdays/${d.day}`,{method:"PUT",body:JSON.stringify({kind,note})});
      await loadWorkdays(); toast("已标记工作日");
    });
    col.querySelector(".wd-note").addEventListener("change", async ev => {
      if (d.source==="manual") await api(`/api/workdays/${d.day}`,{method:"PUT",body:JSON.stringify({kind:d.kind,note:ev.target.value})});
      else { toast("先切换状态再添加备注"); ev.target.value = d.note; }
    });
    const reset = col.querySelector(".wd-reset");
    if (reset) reset.addEventListener("click", async () => { await api(`/api/workdays/${d.day}`,{method:"DELETE"}); await loadWorkdays(); toast("已恢复自动规则"); });
    wrap.appendChild(col);
  });
}

// ------------------------------------------------------------ 循环任务
function ruleDesc(r) {
  const c = r.rule_config;
  let s = "";
  if (r.rule_type==="weekly") s = `每周 ${(c.weekdays||[]).map(x=>WD_NAMES[x-1]).join("、")}${c.interval_weeks>1?`，每 ${c.interval_weeks} 周`:""}`;
  else if (r.rule_type==="weekly_last_workday") s = "每周最后一个工作日";
  else if (r.rule_type==="every_n_workdays") s = `每隔 ${c.interval||2} 个工作日`;
  else s = `每月 ${c.month_day==="last"?"最后一个工作日":`第 ${c.month_day||1} 日`}`;
  if (c.only_workdays) s += "；仅工作日（休息日顺延）";
  return s;
}
async function loadRecurring() {
  state.recurring = await api("/api/recurring");
  const wrap = $("#recurring-list"); wrap.innerHTML = "";
  if (!state.recurring.length) { wrap.innerHTML = `<p class="view-tip">还没有循环任务模板，点击右上角新建。</p>`; return; }
  state.recurring.forEach(r => {
    const p = state.projects.find(x=>x.id===r.project_id);
    const card = document.createElement("div");
    card.className = `recurring-card ${r.active?"":"inactive"}`;
    card.innerHTML = `<h4>⟳ ${esc(r.title)} <span class="ops">
        <button data-act="toggle" title="${r.active?"停用":"启用"}">${r.active?"⏸️":"▶️"}</button>
        <button data-act="edit" title="编辑">EDIT</button><button data-act="del" title="删除">DEL</button></span></h4>
      <div class="recurring-rule">${esc(ruleDesc(r))}</div>
      <div class="recurring-meta">${p?`项目：${esc(p.name)} ｜ `:""}从 ${r.start_date} 起${r.end_date?` 至 ${r.end_date}`:""} ｜ 已生成 ${r.instance_count} 个任务实例</div>`;
    card.querySelector('[data-act=edit]').onclick = () => openRecurringModal(r);
    card.querySelector('[data-act=toggle]').onclick = async () => { await api(`/api/recurring/${r.id}`,{method:"PATCH",body:JSON.stringify({active:r.active?0:1})}); await loadRecurring(); await loadAll(); };
    card.querySelector('[data-act=del]').onclick = async () => {
      const keep = confirm("点「确定」保留已生成的任务，点「取消」则连同未完成任务一起删除。");
      if (!confirm(keep?"确定删除模板并保留任务？":"确定删除模板及任务？")) return;
      await api(`/api/recurring/${r.id}`,{method:"DELETE",body:JSON.stringify({keep_instances:keep})});
      await loadRecurring(); await loadAll(); toast("模板已删除");
    };
    wrap.appendChild(card);
  });
}

// ------------------------------------------------------------ 项目
function renderProjects() {
  const wrap = $("#project-list"); wrap.innerHTML = "";
  state.projects.forEach(p => {
    const tasks = state.allTasks.filter(t=>t.project_id===p.id);
    const total = tasks.length, done = tasks.filter(t=>t.status==="done").length, doing = tasks.filter(t=>t.status==="doing").length;
    const overdue = tasks.filter(isOverdue).length, pct = total ? Math.round(done/total*100) : 0;
    const card = document.createElement("div"); card.className = "project-card";
    card.innerHTML = `<div class="project-head"><span class="cdot" style="background:${p.color}"></span><h4>${esc(p.name)}</h4>
      <span class="ops"><button data-act="edit" title="编辑">EDIT</button><button data-act="del" title="删除">DEL</button></span></div>
      <div class="progress"><div style="width:${pct}%;background:${p.color}"></div></div>
      <div class="progress-meta"><span>进度 <b>${pct}%</b></span><span>共 <b>${total}</b> 项</span><span>已完成 <b>${done}</b></span>
      <span>进行中 <b>${doing}</b></span>${overdue?`<span style="color:var(--danger)">逾期 <b>${overdue}</b></span>`:""}</div>`;
    card.querySelector('[data-act=edit]').onclick = () => openProjectModal(p);
    card.querySelector('[data-act=del]').onclick = async () => {
      if (!confirm(`删除项目「${p.name}」？任务会变为未归属，不会被删除。`)) return;
      await api(`/api/projects/${p.id}`,{method:"DELETE"}); await loadAll(); toast("项目已删除");
    };
    wrap.appendChild(card);
  });
  if (!state.projects.length) wrap.innerHTML = `<p class="view-tip">还没有项目，点击右上角新建。</p>`;
}
function renderProjectChips() {
  const wrap = $("#project-chips"); wrap.innerHTML = "";
  const mk = (label,val,color) => {
    const b = document.createElement("button");
    b.className = "chip" + (state.filterProject===val?" active":"");
    b.innerHTML = (color?`<span class="cdot" style="background:${color}"></span>`:"") + esc(label);
    b.onclick = () => { state.filterProject = val; renderProjectChips(); renderKanban(); };
    wrap.appendChild(b);
  };
  mk("全部项目",null,null);
  state.projects.filter(p=>!p.archived).forEach(p => mk(p.name,p.id,p.color));
}

// ------------------------------------------------------------ 行动清单
async function loadActions(taskId) {
  const actions = await api(`/api/tasks/${taskId}/actions`);
  const wrap = $("#actions-list"); wrap.innerHTML = "";
  const done = actions.filter(a=>a.done).length;
  $("#actions-progress").textContent = `${done}/${actions.length}`;
  actions.forEach(a => {
    const row = document.createElement("div"); row.className = `action-item ${a.done?"done":""}`;
    row.innerHTML = `<input type="checkbox" ${a.done?"checked":""}>
      <span class="a-title">${esc(a.title)}</span>${a.done&&a.completed_at?`<span class="a-time">✓ ${a.completed_at.slice(5)}</span>`:""}<button class="a-del" title="删除">✕</button>`;
    row.querySelector("input").onchange = async ev => {
      await api(`/api/actions/${a.id}`,{method:"PATCH",body:JSON.stringify({done:ev.target.checked})});
      await loadActions(taskId); await loadAll();
    };
    row.querySelector(".a-del").onclick = async () => {
      await api(`/api/actions/${a.id}`,{method:"DELETE"}); await loadActions(taskId); await loadAll();
    };
    wrap.appendChild(row);
  });
}
async function addAction() {
  const input = $("#f-new-action"), title = input.value.trim();
  if (!title || !state.editingTaskId) return;
  await api(`/api/tasks/${state.editingTaskId}/actions`,{method:"POST",body:JSON.stringify({title})});
  input.value = ""; await loadActions(state.editingTaskId); await loadAll();
}

// ------------------------------------------------------------ 弹窗：任务
function fillProjectSelect(selId, current) {
  const sel = $(selId);
  sel.innerHTML = `<option value="">（不归属项目）</option>` + state.projects.filter(p=>!p.archived)
    .map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join("");
  sel.value = current || "";
}
async function openTaskModal(task, presetDay) {
  state.editingTaskId = task ? task.id : null;
  fillProjectSelect("#f-project", task && task.project_id);
  $("#task-modal-title").textContent = task ? "编辑任务" : "新建任务";
  $("#f-title").value = task ? task.title : "";
  $("#f-notes").value = task ? (task.notes||"") : "";
  $("#f-priority").value = task ? task.priority : 1;
  $("#f-day").value = task ? (task.day||"") : (presetDay||"");
  $("#f-due").value = task ? (task.due_date||"") : "";
  $("#f-status").value = task ? task.status : "todo";
  $("#btn-task-delete").classList.toggle("hidden", !task);
  $("#actions-box").classList.toggle("hidden", !task);
  $("#task-modal").classList.remove("hidden");
  if (task) await loadActions(task.id);
  $("#f-title").focus();
}
async function saveTaskModal() {
  const payload = {
    title:$("#f-title").value.trim(), notes:$("#f-notes").value,
    project_id:$("#f-project").value ? +$("#f-project").value : null,
    priority:+$("#f-priority").value, day:$("#f-day").value||null,
    due_date:$("#f-due").value||null, status:$("#f-status").value, week:state.week,
  };
  if (!payload.title) { toast("标题不能为空",true); return; }
  try {
    if (state.editingTaskId) { delete payload.week; await api(`/api/tasks/${state.editingTaskId}`,{method:"PATCH",body:JSON.stringify(payload)}); }
    else await api("/api/tasks",{method:"POST",body:JSON.stringify(payload)});
    $("#task-modal").classList.add("hidden"); await loadAll(); toast("已保存");
  } catch(e) { toast(e.message,true); }
}

// ------------------------------------------------------------ 弹窗：项目
function openProjectModal(p) {
  state.editingProjectId = p?p.id:null;
  $("#project-modal-title").textContent = p?"编辑项目":"新建项目";
  $("#p-name").value = p?p.name:""; $("#p-color").value = p?p.color:"#4f8ef7";
  $("#p-start").value = p?(p.start_date||""):""; $("#p-end").value = p?(p.end_date||""):"";
  $("#project-modal").classList.remove("hidden"); $("#p-name").focus();
}
async function saveProjectModal() {
  const name = $("#p-name").value.trim();
  if (!name) { toast("项目名称不能为空",true); return; }
  try {
    const payload = {name,color:$("#p-color").value,start_date:$("#p-start").value||null,end_date:$("#p-end").value||null};
    if (payload.start_date && payload.end_date && payload.end_date < payload.start_date) { toast("结束日期不能早于开始日期",true); return; }
    if (state.editingProjectId) await api(`/api/projects/${state.editingProjectId}`,{method:"PATCH",body:JSON.stringify(payload)});
    else await api("/api/projects",{method:"POST",body:JSON.stringify(payload)});
    $("#project-modal").classList.add("hidden"); await loadAll(); toast("已保存");
  } catch(e) { toast(e.message,true); }
}

// ------------------------------------------------------------ 弹窗：循环任务
function toggleRuleConfig() {
  const t = $("#r-rule").value;
  $("#r-config-weekly").classList.toggle("hidden", t!=="weekly");
  $("#r-config-every").classList.toggle("hidden", t!=="every_n_workdays");
  $("#r-config-monthly").classList.toggle("hidden", t!=="monthly");
}
function openRecurringModal(r) {
  state.editingRecurringId = r?r.id:null;
  fillProjectSelect("#r-project", r && r.project_id);
  $("#recurring-modal-title").textContent = r?"编辑循环任务":"新建循环任务";
  $("#r-title").value = r?r.title:""; $("#r-priority").value = r?r.priority:1;
  const c = r ? r.rule_config : {};
  $("#r-rule").value = r?r.rule_type:"weekly";
  const wds = c.weekdays || [1,3,5];
  $$("#r-weekdays input").forEach(cb => cb.checked = wds.includes(+cb.value));
  $("#r-interval-weeks").value = c.interval_weeks || 1;
  $("#r-interval-days").value = c.interval || 2;
  $("#r-month-day").value = c.month_day || 1;
  $("#r-only-workdays").checked = c.only_workdays !== false;
  $("#r-start").value = r?r.start_date:todayISO();
  $("#r-end").value = r && r.end_date ? r.end_date : "";
  $("#btn-recurring-delete").classList.toggle("hidden", !r);
  toggleRuleConfig(); $("#recurring-modal").classList.remove("hidden");
}
async function saveRecurringModal() {
  const title = $("#r-title").value.trim();
  if (!title) { toast("标题不能为空",true); return; }
  const ruleType = $("#r-rule").value;
  const config = { only_workdays:$("#r-only-workdays").checked };
  if (ruleType==="weekly") {
    config.weekdays = $$("#r-weekdays input:checked").map(cb=>+cb.value);
    if (!config.weekdays.length) { toast("请至少选择一个星期几",true); return; }
    config.interval_weeks = +$("#r-interval-weeks").value || 1;
  } else if (ruleType==="every_n_workdays") config.interval = +$("#r-interval-days").value || 2;
  else if (ruleType==="monthly") {
    const md = $("#r-month-day").value.trim();
    config.month_day = md === "last" ? "last" : (parseInt(md)||1);
  }
  const payload = {
    title, priority:+$("#r-priority").value, project_id:$("#r-project").value?+$("#r-project").value:null,
    rule_type:ruleType, rule_config:config, start_date:$("#r-start").value, end_date:$("#r-end").value||null,
    notes:"", active:1,
  };
  if (state.editingRecurringId && !confirm("保存后，该模板旧规则生成的未完成任务会被清除并按新规则重建（已完成的会保留）。确定保存？")) return;
  try {
    if (state.editingRecurringId) await api(`/api/recurring/${state.editingRecurringId}`,{method:"PATCH",body:JSON.stringify(payload)});
    else await api("/api/recurring",{method:"POST",body:JSON.stringify(payload)});
    $("#recurring-modal").classList.add("hidden"); await loadRecurring(); await loadAll(); toast("循环任务已保存");
  } catch(e) { toast(e.message,true); }
}

// ------------------------------------------------------------ 周报 / 统计
async function loadReport() {
  $("#report-week-tag").textContent = state.week;
  const rep = await api(`/api/reports/${state.week}`);
  $("#report-editor").value = rep.content || "";
  $("#report-meta").textContent = rep.updated_at ? `上次保存：${rep.updated_at}` : "本周期报尚未创建";
}
function downloadFile(name, content, mime="text/markdown") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content],{type:`${mime};charset=utf-8`})); a.download = name; a.click(); URL.revokeObjectURL(a.href);
}

// ------------------------------------------------------------ 云存档（GitHub Gist）
function cloudStatus(text, isError) {
  const el = $("#cloud-status"); if (!el) return;
  el.textContent = "状态：" + text; el.classList.toggle("error", !!isError);
}
function cloudRefreshUI() {
  const C = window.WorkplanCloud, cfg = C.getCfg();
  if ($("#cloud-token")) $("#cloud-token").value = cfg.token || "";
  if ($("#cloud-gist")) $("#cloud-gist").value = cfg.gistId || "";
  if (C.isConfigured()) {
    const last = C.getLastSync();
    cloudStatus("已连接 · Gist " + cfg.gistId.slice(0,8) + "… · 上次同步 " + (last ? last.replace("T"," ").slice(0,19) : "从未"));
    if ($("#btn-cloud-quick")) $("#btn-cloud-quick").style.display = "";
  } else {
    cloudStatus("未配置");
    if ($("#btn-cloud-quick")) $("#btn-cloud-quick").style.display = "none";
  }
}
async function cloudExportData() { return await api("/api/export/json"); }
async function cloudDoUpload(quiet) {
  const C = window.WorkplanCloud;
  if (!C.isConfigured()) { if (!quiet) toast("请先在「数据」页配置云存档", true); return false; }
  try {
    const cfg = C.getCfg(); const data = await cloudExportData();
    const res = await C.writeGist(cfg.token, cfg.gistId, data);
    C.setLastSync(res.savedAt); cloudRefreshUI();
    if (!quiet) toast("已上传到云端 · " + res.savedAt.replace("T"," ").slice(0,19));
    return true;
  } catch (e) { if (!quiet) toast("上传失败：" + e.message, true); return false; }
}
async function cloudDoCheck() {
  const C = window.WorkplanCloud;
  if (!C.isConfigured()) { toast("请先在「数据」页配置云存档", true); return; }
  try {
    const cfg = C.getCfg();
    const remote = await C.readGist(cfg.token, cfg.gistId);
    const last = C.getLastSync();
    if (!remote.savedAt) { cloudStatus("云端存档缺少时间戳", true); toast("云端存档缺少时间戳", true); return; }
    if (remote.savedAt === last) { cloudStatus("已是最新（" + remote.savedAt.replace("T"," ").slice(0,19) + "）"); toast("已是最新版本"); return; }
    // 云端较新 → 提示恢复
    const when = remote.savedAt.replace("T"," ").slice(0,19);
    if (confirm("云端有更新的存档（" + when + "），是否下载并覆盖当前数据？\n当前未备份的改动将丢失。")) {
      await api("/api/import", { method:"POST", body: JSON.stringify(remote.data) });
      C.setLastSync(remote.savedAt); await loadAll(); cloudRefreshUI();
      toast("已从云端恢复：" + when);
    }
  } catch (e) { cloudStatus("检查失败：" + e.message, true); toast("检查失败：" + e.message, true); }
}
async function loadStats() {
  const s = await api(`/api/stats?week=${state.week}`);
  const cards = [
    {num:s.total,lbl:"本周任务总数",cls:""},{num:s.done,lbl:"已完成",cls:"ok"},
    {num:s.doing,lbl:"进行中",cls:""},{num:s.overdue,lbl:"逾期未完成",cls:s.overdue?"warn":""},
    {num:s.completion_rate+"%",lbl:"完成率",cls:"ok"},
  ];
  $("#stat-cards").innerHTML = cards.map(c=>`<div class="stat-card ${c.cls}"><div class="num">${c.num}</div><div class="lbl">${c.lbl}</div></div>`).join("")
    + `<div class="stat-card"><div class="num">${s.actions_done}/${s.actions_total}</div><div class="lbl">行动完成数</div></div>`;
  if (state.statusChart) state.statusChart.destroy();
  Chart.defaults.color = "#999";
  Chart.defaults.borderColor = "#333";
  Chart.defaults.font.family = "'JetBrains Mono', ui-monospace, monospace";
  state.statusChart = new Chart($("#chart-status"),{type:"doughnut",data:{
    labels:["待办","进行中","已完成"],datasets:[{data:[s.todo,s.doing,s.done],backgroundColor:["#666","#999","#EEE"],borderColor:["#000","#000","#000"],borderWidth:1}]},
    options:{plugins:{legend:{position:"bottom"}}}});
  const projs = s.projects.filter(p=>p.total>0);
  if (state.projectChart) state.projectChart.destroy();
  state.projectChart = new Chart($("#chart-projects"),{type:"bar",data:{
    labels:projs.map(p=>p.name),datasets:[
      {label:"已完成",data:projs.map(p=>p.done||0),backgroundColor:"#EEE"},
      {label:"进行中",data:projs.map(p=>p.doing||0),backgroundColor:"#999"},
      {label:"未开始",data:projs.map(p=>p.total-(p.done||0)-(p.doing||0)),backgroundColor:"#333"}],borderColor:"#000",borderWidth:1},
    options:{responsive:true,scales:{x:{stacked:true},y:{stacked:true,ticks:{precision:0}}},plugins:{legend:{position:"bottom"}}}});
  await loadOvertime();
}

// ------------------------------------------------------------ 加班统计
function otMonthShift(month, delta) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
async function loadOvertime() {
  const monthEl = $("#ot-month");
  if (monthEl && !monthEl.value) monthEl.value = todayISO().slice(0, 7);
  const month = monthEl ? monthEl.value : todayISO().slice(0, 7);
  let o;
  try { o = await api(`/api/overtime?month=${month}`); }
  catch (e) { return; }
  // 不加班规则控件
  const skipLastEl = $("#ot-skip-last"), skipWdEl = $("#ot-skip-weekday");
  if (skipLastEl) skipLastEl.checked = !!o.skip_last_workday;
  if (skipWdEl) skipWdEl.value = (o.skip_weekday === null || o.skip_weekday === undefined) ? "none" : String(o.skip_weekday);
  const wdNames = "一二三四五六日";
  const ruleBits = [];
  if (o.skip_last_workday) ruleBits.push("每周最后一个工作日");
  if (o.skip_weekday !== null && o.skip_weekday !== undefined) ruleBits.push("周" + wdNames[o.skip_weekday]);
  const hintEl = $("#ot-rule-hint");
  if (hintEl) hintEl.textContent = ruleBits.length
    ? `不加班日：${ruleBits.join("、")}（已从可加班日中扣除 ${o.workdays_left - o.ot_days_left} 天）`
    : "未设置不加班日，所有工作日都计入可加班日";
  // 汇总卡片
  const prog = o.target > 0 ? Math.min(100, Math.round(o.logged / o.target * 100)) : 0;
  const summary = $("#ot-summary");
  if (summary) {
    const done = o.achieved ? "已达标" : (o.target_set ? "进行中" : "未设目标");
    const advice = o.target_set && !o.achieved
      ? (o.ot_days_left > 0
          ? `按剩余 ${o.ot_days_left} 个可加班日${ruleBits.length?"（已扣 "+ruleBits.join("、")+"）":""}，日均需 ${o.per_day}h（取 ${o.per_day_rounded}h）`
          : "本月已无可加班日，建议尽快达标")
      : "";
    summary.innerHTML = `
      <div class="ot-card"><div class="ot-num">${o.logged}h</div><div class="ot-lbl">已加班</div></div>
      <div class="ot-card"><div class="ot-num">${o.target || "—"}h</div><div class="ot-lbl">目标</div></div>
      <div class="ot-card ${o.achieved?"ok":""}"><div class="ot-num">${o.target_set?o.remain+"h":"—"}</div><div class="ot-lbl">还差</div></div>
      <div class="ot-card"><div class="ot-num">${o.workdays_left}</div><div class="ot-lbl">剩余工作日</div></div>
      <div class="ot-card"><div class="ot-num">${o.ot_days_left}</div><div class="ot-lbl">可加班日</div></div>
      <div class="ot-card hi"><div class="ot-num">${o.target_set&&!o.achieved?o.per_day_rounded+"h":"—"}</div><div class="ot-lbl">每天建议加班</div></div>
      <div class="ot-progress"><div class="ot-bar"><div style="width:${prog}%"></div></div>
        <div class="ot-prog-lbl">${done}${o.target>0?` · 完成 ${prog}%`:""}${advice?` · ${advice}`:""}</div></div>`;
  }
  const targetEl = $("#ot-target");
  if (targetEl) targetEl.value = o.target_set ? o.target : "";
  // 记录表
  const rows = $("#ot-rows");
  if (rows) {
    rows.innerHTML = o.logs.length ? o.logs.map(x => `<div class="ot-row" data-day="${x.day}">
        <span>${x.day.slice(5)}</span><span>${x.hours}h</span><span class="ot-note">${esc(x.note||"")}</span>
        <span><button class="btn ot-del" data-day="${x.day}" title="删除">×</button></span></div>`).join("")
      : `<div class="ot-empty">本月暂无加班记录</div>`;
    $$(".ot-del").forEach(b => b.onclick = async () => {
      if (!confirm(`删除 ${b.dataset.day} 的加班记录？`)) return;
      try { await api(`/api/overtime/${b.dataset.day}`,{method:"DELETE"}); await loadOvertime(); toast("已删除"); }
      catch (e) { toast(e.message,true); }
    });
  }
}

// ------------------------------------------------------------ 数据加载与视图
async function loadAll() {
  const [projects,tasks,overdue,allTasks,todayInfo] = await Promise.all([
    api("/api/projects"), api(`/api/tasks?week=${state.week}`), api("/api/tasks?overdue=1"), api("/api/tasks"), api("/api/today")]);
  state.projects=projects; state.tasks=tasks; state.overdue=overdue; state.allTasks=allTasks; state.todayInfo=todayInfo;
  const badge = $("#overdue-badge");
  badge.classList.toggle("hidden",!state.overdue.length);
  badge.textContent = state.overdue.length ? `!! ${state.overdue.length} 项逾期` : "";
  renderWeekBar(); renderProjectChips(); renderKanban();
  $("#week-bar").classList.toggle("hidden", !["calendar","report","stats"].includes(state.view));
  if (state.view==="calendar") renderCalendar();
  if (state.view==="projects") renderProjects();
  if (state.view==="recurring") await loadRecurring();
  if (state.view==="report") await loadReport();
  if (state.view==="stats") await loadStats();
  if (state.view==="workdays") await loadWorkdays();
}
function switchView(view) {
  state.view = view;
  $$(".view").forEach(v=>v.classList.add("hidden"));
  $(`#view-${view}`).classList.remove("hidden");
  $$(".nav-item").forEach(b=>b.classList.toggle("active",b.dataset.view===view));
  // 周导航条只对日历/周报/统计有意义；任务总表与月时间线不按周划分
  $("#week-bar").classList.toggle("hidden", !["calendar","report","stats"].includes(view));
  if (view==="calendar") renderCalendar();
  if (view==="gantt") renderGantt();
  if (view==="projects") renderProjects();
  if (view==="recurring") loadRecurring();
  if (view==="report") loadReport();
  if (view==="stats") loadStats();
  if (view==="workdays") loadWorkdays();
}

// ------------------------------------------------------------ 事件绑定
function bindEvents() {
  $$(".nav-item").forEach(b=>b.onclick = () => switchView(b.dataset.view));
  $("#week-prev").onclick = async () => { state.week=weekShift(state.week,-1); await loadAll(); };
  $("#week-next").onclick = async () => { state.week=weekShift(state.week,1); await loadAll(); };
  $("#week-today").onclick = async () => { state.week=toISOWeek(new Date()); await loadAll(); };
  $("#gantt-prev").onclick = () => { const [y,m]=state.ganttMonth.split("-").map(Number); const d=new Date(y,m-2,1); state.ganttMonth=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`; renderGantt(); };
  $("#gantt-next").onclick = () => { const [y,m]=state.ganttMonth.split("-").map(Number); const d=new Date(y,m,1); state.ganttMonth=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`; renderGantt(); };
  $("#gantt-today").onclick = () => { state.ganttMonth=new Date().toISOString().slice(0,7); renderGantt(); };
  $("#btn-add-task").onclick = () => openTaskModal(null);
  $("#btn-add-project").onclick = () => openProjectModal(null);
  $("#btn-add-recurring").onclick = () => openRecurringModal(null);
  $("#r-rule").onchange = toggleRuleConfig;
  $("#btn-add-action").onclick = addAction;
  $("#f-new-action").addEventListener("keydown", e => { if (e.key==="Enter") { e.preventDefault(); addAction(); } });
  $("#btn-task-save").onclick = saveTaskModal;
  $("#btn-task-cancel").onclick = () => $("#task-modal").classList.add("hidden");
  $("#btn-task-delete").onclick = async () => {
    if (!confirm("确定删除该任务？")) return;
    await api(`/api/tasks/${state.editingTaskId}`,{method:"DELETE"});
    $("#task-modal").classList.add("hidden"); await loadAll(); toast("任务已删除");
  };
  $("#btn-project-save").onclick = saveProjectModal;
  $("#btn-project-cancel").onclick = () => $("#project-modal").classList.add("hidden");
  $("#btn-recurring-save").onclick = saveRecurringModal;
  $("#btn-recurring-cancel").onclick = () => $("#recurring-modal").classList.add("hidden");
  $("#btn-recurring-delete").onclick = async () => {
    const keep = confirm("点「确定」保留已生成的任务，点「取消」连同任务一起删除。");
    if (!confirm(keep?"确定删除模板并保留任务？":"确定删除模板及任务？")) return;
    await api(`/api/recurring/${state.editingRecurringId}`,{method:"DELETE",body:JSON.stringify({keep_instances:keep})});
    $("#recurring-modal").classList.add("hidden"); await loadRecurring(); await loadAll(); toast("模板已删除");
  };
  $("#btn-rec-detail-close").onclick = () => $("#rec-detail-modal").classList.add("hidden");
  for (const id of ["task-modal","project-modal","recurring-modal","rec-detail-modal"])
    $(`#${id}`).addEventListener("click", e => { if (e.target.id===id) $(`#${id}`).classList.add("hidden"); });
  document.addEventListener("keydown", e => { if (e.key==="Escape") $$(".modal-mask").forEach(m=>m.classList.add("hidden")); });
  // 黑白数码风：打字机标题 + 扫描层用后即删
  typewriter($("#typewriter"), "个人工作计划管理");
  setTimeout(() => { const el = $("#scan-sweep"); if (el) el.remove(); }, 1000);
  // 工作日表
  $("#btn-wd-prev").onclick = async () => { state.wdWeek=weekShift(state.wdWeek,-1); await loadWorkdays(); };
  $("#btn-wd-next").onclick = async () => { state.wdWeek=weekShift(state.wdWeek,1); await loadWorkdays(); };
  $("#btn-save-anchor").onclick = async () => {
    try {
      await api("/api/settings",{method:"PUT",body:JSON.stringify({anchor_week:$("#anchor-week").value.trim(),anchor_type:$("#anchor-type").value})});
      const end = weekMonday(state.wdWeek); end.setDate(end.getDate()+90);
      await api("/api/workdays/generate",{method:"POST",body:JSON.stringify({from:weekDates(state.wdWeek)[0],to:end.toISOString().slice(0,10)})});
      await loadWorkdays(); await loadAll();
      toast("已保存：" + $("#anchor-week").value.trim() + " · " + ($("#anchor-type").value === "big" ? "大周双休" : "小周单休") + "，工作日已重新生成");
    } catch(e) { toast(e.message,true); }
  };
  $("#btn-gen-workdays").onclick = async () => {
    const from = weekDates(state.wdWeek)[0];
    const end = weekMonday(state.wdWeek); end.setDate(end.getDate()+90);
    await api("/api/workdays/generate",{method:"POST",body:JSON.stringify({from,to:end.toISOString().slice(0,10)})});
    await loadWorkdays(); toast("已按规则生成工作日（手动标记已保留）");
  };
  // 周报
  $("#btn-gen-report").onclick = async () => {
    try { const rep = await api(`/api/reports/${state.week}/generate`,{method:"POST"}); $("#report-editor").value=rep.content; $("#report-meta").textContent=`草稿生成于 ${rep.generated_at}`; toast("周报草稿已生成"); }
    catch(e) { toast(e.message,true); }
  };
  $("#btn-save-report").onclick = async () => {
    await api(`/api/reports/${state.week}`,{method:"PUT",body:JSON.stringify({content:$("#report-editor").value})});
    $("#report-meta").textContent=`已保存：${todayISO()}`; toast("周报已保存");
  };
  $("#btn-copy-report").onclick = async () => { await navigator.clipboard.writeText($("#report-editor").value); toast("已复制"); };
  $("#btn-dl-report").onclick = () => downloadFile(`周报-${state.week}.md`,$("#report-editor").value);
  // 保存并关闭：自动上传云端 → 下载备份 → 关闭服务（本地模式仅上传+下载）
  $("#btn-save-exit").onclick = async () => {
    const local = RUN_MODE === "local";
    const cloudOn = window.WorkplanCloud.isConfigured();
    const msg = (cloudOn ? "将自动上传云端存档、" : "") + "下载一份 JSON 备份文件" + (local ? "到浏览器下载目录" : "，然后关闭服务") + "。确定？";
    if (!confirm(msg)) return;
    try {
      if (cloudOn) await cloudDoUpload(true); // 上传失败不阻断本地备份
      const data = await api("/api/export/json");
      downloadFile(`workplan备份-${todayISO()}.json`, JSON.stringify(data, null, 2), "application/json");
      if (local) { toast("备份已下载" + (cloudOn ? "，云端已同步" : "")); return; }
      await api("/api/shutdown", {method:"POST"});
      document.body.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100vh;font-family:inherit">
        <div style="text-align:center"><h2>[OK] 已保存并关闭服务</h2>
        <p style="color:#6b7688">数据已实时写入本地数据库${cloudOn ? "并上传云端" : ""}，备份文件已下载。<br>现在可以安全关闭命令行窗口。</p></div></div>`;
    } catch(e) { toast(e.message, true); }
  };
  // 数据导入
  $("#btn-import").onclick = async () => {
    const file = $("#import-file").files[0];
    if (!file) { toast("请先选择 JSON 备份文件",true); return; }
    if (!confirm("导入将覆盖当前全部数据，确定继续？")) return;
    try { await api("/api/import",{method:"POST",body:await file.text()}); await loadAll(); toast("导入成功"); }
    catch(e) { toast(e.message,true); }
  };
  // 合并手机存档：先预览差异，确认后执行
  $("#btn-merge").onclick = async () => {
    const file = $("#merge-file").files[0];
    if (!file) { toast("请先选择手机导出的 JSON 存档",true); return; }
    let data;
    try { data = JSON.parse(await file.text()); }
    catch(e) { toast("文件不是有效的 JSON 存档",true); return; }
    const box = $("#merge-preview");
    try {
      const pv = await api("/api/import/merge",{method:"POST",body:JSON.stringify({data,dry_run:true})});
      if (!pv.ok) { toast(pv.error || "预览失败",true); return; }
      const sum = k => Object.entries(pv[k]||{}).map(([t,n])=>n).reduce((a,b)=>a+b,0);
      const names = {projects:"项目",recurring_tasks:"循环任务",tasks:"任务",task_actions:"小行动"};
      const lines = Object.keys(names).map(t =>
        `${names[t]}：新增 ${pv.add[t]||0}，更新 ${pv.update[t]||0}，保留本地 ${pv.skip[t]||0}`);
      if (pv.workdays) lines.push(`工作日标记：合并 ${pv.workdays} 天`);
      if (pv.skips) lines.push(`循环跳过记录：合并 ${pv.skips} 条`);
      if (pv.reports) lines.push(`周报：更新 ${pv.reports} 篇`);
      box.classList.remove("hidden");
      box.innerHTML = `<b>[MERGE.PREVIEW]</b><br>` + lines.map(l=>`· ${l}`).join("<br>") +
        (pv.update_items?.length ? `<br><br>` + pv.update_items.map(i=>`&gt; ${esc(i)}`).join("<br>") : "") +
        `<br><br><button class="btn primary" id="btn-merge-go">确认合并写入</button>`;
      $("#btn-merge-go").onclick = async () => {
        try {
          const res = await api("/api/import/merge",{method:"POST",body:JSON.stringify({data,dry_run:false})});
          if (!res.ok) { toast(res.error || "合并失败",true); return; }
          box.classList.add("hidden");
          await loadAll();
          toast(`合并完成：新增 ${sum("add")}，更新 ${sum("update")}`);
        } catch(e) { toast(e.message,true); }
      };
    } catch(e) { toast(e.message,true); }
  };
  // ---- 云存档按钮 ----
  $("#cloud-init").onclick = async () => {
    const C = window.WorkplanCloud;
    const token = $("#cloud-token").value.trim(), gistId = $("#cloud-gist").value.trim();
    if (!token) { toast("请先填写访问令牌 Token", true); return; }
    try {
      cloudStatus("正在验证令牌…");
      await C.verifyToken(token);
      let finalId = gistId;
      if (!finalId) {
        cloudStatus("正在创建云端存档…");
        const data = await cloudExportData();
        const created = await C.createGist(token, data);
        finalId = created.gistId; $("#cloud-gist").value = finalId;
      } else {
        // 已有 Gist：校验能否读取
        await C.readGist(token, finalId);
      }
      C.setCfg(token, finalId);
      // 初始化后把云端时间记为基线，避免误提示"云端更新"
      const remote = await C.readGist(token, finalId);
      C.setLastSync(remote.savedAt);
      cloudRefreshUI(); toast("云存档已配置");
    } catch(e) { cloudStatus("配置失败：" + e.message, true); toast("配置失败：" + e.message, true); }
  };
  $("#cloud-upload").onclick = () => cloudDoUpload(false);
  $("#btn-cloud-quick").onclick = () => cloudDoUpload(false);
  $("#cloud-check").onclick = () => cloudDoCheck();
  $("#cloud-download").onclick = async () => {
    const C = window.WorkplanCloud;
    if (!C.isConfigured()) { toast("请先配置云存档", true); return; }
    try {
      const cfg = C.getCfg(); const remote = await C.readGist(cfg.token, cfg.gistId);
      if (!confirm("将用云端存档（" + (remote.savedAt||"未知时间").replace("T"," ").slice(0,19) + "）覆盖当前全部数据，确定？")) return;
      await api("/api/import", { method:"POST", body: JSON.stringify(remote.data) });
      C.setLastSync(remote.savedAt); await loadAll(); cloudRefreshUI(); toast("已从云端恢复");
    } catch(e) { toast("恢复失败：" + e.message, true); }
  };
  $("#cloud-history").onclick = async () => {
    const C = window.WorkplanCloud, box = $("#cloud-hist-list");
    if (!C.isConfigured()) { toast("请先配置云存档", true); return; }
    try {
      const cfg = C.getCfg(); cloudStatus("正在读取历史版本…");
      const list = await C.listHistory(cfg.token, cfg.gistId);
      box.classList.remove("hidden");
      box.innerHTML = "<b>[HISTORY] 历史版本（点时间戳可恢复）</b><br>" +
        (list.length ? list.map((h,i) => `${String(i+1).padStart(2,"0")}. <a href="javascript:void(0)" data-sha="${esc(h.sha)}" class="hist-link">${esc(h.at.replace("T"," ").slice(0,19))}</a> ${esc(h.message||"")}`).join("<br>") : "（暂无历史）");
      box.querySelectorAll(".hist-link").forEach(a => a.onclick = async () => {
        const sha = a.dataset.sha;
        if (!confirm("恢复到该历史版本？当前数据将被覆盖。")) return;
        try {
          const data = await C.readVersion(cfg.token, cfg.gistId, sha);
          await api("/api/import", { method:"POST", body: JSON.stringify(data) });
          await loadAll(); toast("已恢复到历史版本");
        } catch(e) { toast("恢复失败：" + e.message, true); }
      });
      cloudStatus("共 " + list.length + " 个历史版本");
    } catch(e) { cloudStatus("读取历史失败：" + e.message, true); toast("读取历史失败：" + e.message, true); }
  };
  $("#cloud-clear").onclick = () => {
    if (!confirm("清除本机云存档配置？不会删除 GitHub 上的存档。")) return;
    window.WorkplanCloud.clearCfg(); cloudRefreshUI(); toast("已清除本机云配置");
  };

  // 加班统计
  if ($("#ot-month")) {
    $("#ot-month").value = todayISO().slice(0, 7);
    $("#ot-new-day").value = todayISO();
    $("#ot-prev").onclick = async () => { $("#ot-month").value = otMonthShift($("#ot-month").value, -1); await loadOvertime(); };
    $("#ot-next").onclick = async () => { $("#ot-month").value = otMonthShift($("#ot-month").value, 1); await loadOvertime(); };
    $("#ot-month").onchange = () => loadOvertime();
    $("#ot-save-rules").onclick = async () => {
      const skipLast = $("#ot-skip-last").checked;
      const wdVal = $("#ot-skip-weekday").value;
      try { await api("/api/overtime/rules", { method: "PUT",
        body: JSON.stringify({ skip_last_workday: skipLast, skip_weekday: wdVal === "none" ? null : Number(wdVal) }) });
        await loadOvertime(); toast("加班规则已保存"); }
      catch (e) { toast(e.message, true); }
    };
    $("#ot-save-target").onclick = async () => {
      const hours = parseFloat($("#ot-target").value);
      if (!isNaN(hours) && hours < 0) { toast("目标不能为负", true); return; }
      try { await api("/api/overtime/target",{method:"PUT",body:JSON.stringify({month:$("#ot-month").value,hours:isNaN(hours)?0:hours})}); await loadOvertime(); toast(hours>0?"目标已保存":"已清除本月目标"); }
      catch(e){ toast(e.message,true); }
    };
    $("#ot-add").onclick = async () => {
      const day = $("#ot-new-day").value, hours = parseFloat($("#ot-new-hours").value);
      if (!day) { toast("请选择日期", true); return; }
      if (isNaN(hours) || hours <= 0) { toast("请输入加班时长", true); return; }
      try { await api("/api/overtime",{method:"POST",body:JSON.stringify({day,hours,note:$("#ot-new-note").value.trim()})});
        $("#ot-new-hours").value=""; $("#ot-new-note").value=""; await loadOvertime(); toast("加班已记录"); }
      catch(e){ toast(e.message,true); }
    };
  }
}
bindEvents(); setupKanbanDnD();
detectMode().then(async () => {
  if (RUN_MODE === "local") {
    const hint = $("#db-path-hint");
    if (hint) hint.innerHTML = "<b>本地模式</b>：数据保存在本设备浏览器的 IndexedDB 中，实时写入。请定期「导出 JSON」备份——清除浏览器数据会丢失存档。";
  }
  if (window.WorkplanCloud) cloudRefreshUI();
  return loadAll();
}).catch(e => {
  const isLocal = typeof RUN_MODE !== "undefined" && RUN_MODE === "local";
  const tip = isLocal
    ? "请下拉刷新或清除本页缓存后重试（浏览器数据不会被删除）。"
    : "请确认后端服务已启动。";
  document.body.insertAdjacentHTML("beforeend", `<div style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#f4f6fa;z-index:999">
    <div style="background:#fff;padding:30px;border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.15);max-width:420px">
      <h3 style="margin-bottom:10px">加载失败</h3><p style="color:#6b7688">${esc(e.message)}。${esc(tip)}</p></div></div>`);
});
