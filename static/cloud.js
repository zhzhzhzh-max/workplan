/* 云端存档模块 —— 通过 GitHub Gist 直连（纯前端，电脑端与手机端共用）
 * 配置与上次同步时间存浏览器 localStorage；gist 每次更新自动生成带日期的历史版本。 */
(function () {
  "use strict";
  const API = "https://api.github.com";
  const KEY_CFG = "workplan_cloud_cfg";        // {token, gistId}
  const KEY_SYNC = "workplan_cloud_lastsync";  // 上次同步的 _meta.saved_at

  function getCfg() {
    try { return JSON.parse(localStorage.getItem(KEY_CFG) || "{}") || {}; }
    catch (e) { return {}; }
  }
  function setCfg(token, gistId) {
    localStorage.setItem(KEY_CFG, JSON.stringify({ token: String(token || "").trim(), gistId: String(gistId || "").trim() }));
  }
  function clearCfg() { localStorage.removeItem(KEY_CFG); localStorage.removeItem(KEY_SYNC); }
  function isConfigured() { const c = getCfg(); return !!(c.token && c.gistId); }
  function getLastSync() { return localStorage.getItem(KEY_SYNC) || ""; }
  function setLastSync(ts) { localStorage.setItem(KEY_SYNC, ts || ""); }

  async function req(path, token, opts) {
    opts = opts || {};
    const headers = {
      "Accept": "application/vnd.github+json",
      "Authorization": "Bearer " + token,
      "X-GitHub-Api-Version": "2022-11-28"
    };
    if (opts.body) headers["Content-Type"] = "application/json";
    let res;
    try {
      res = await fetch(API + path, { method: opts.method || "GET", headers: headers, body: opts.body });
    } catch (e) {
      throw new Error("无法连接 GitHub，请检查网络（国内访问可能不稳定）");
    }
    let j = null;
    try { j = await res.json(); } catch (e) {}
    if (!res.ok) {
      let msg = (j && j.message) || ("HTTP " + res.status);
      if (res.status === 401) msg = "令牌无效或已过期：需 Classic Token 且勾选 gist 权限";
      if (res.status === 403) msg = (msg || "").toLowerCase().indexOf("rate") >= 0 ? "请求过于频繁，请稍后再试" : msg;
      if (res.status === 404) msg = "找不到该云端存档，请检查 Gist ID 是否正确";
      throw new Error(msg);
    }
    return j;
  }

  function withMeta(data) {
    const meta = { app: "workplan", v: 1, saved_at: new Date().toISOString() };
    return Object.assign({}, data, { _meta: meta });
  }

  // 验证令牌是否可用
  async function verifyToken(token) {
    const me = await req("/user", token);
    return { login: me.login, name: me.name || me.login };
  }

  // 首次创建 secret gist
  async function createGist(token, data) {
    const g = await req("/gists", token, {
      method: "POST",
      body: JSON.stringify({
        description: "WORKPLAN.SYS cloud save - auto generated",
        public: false,
        files: { "workplan.json": { content: JSON.stringify(withMeta(data), null, 2) } }
      })
    });
    return { gistId: g.id, htmlUrl: g.html_url };
  }

  // 读取云端存档
  async function readGist(token, gistId) {
    const g = await req("/gists/" + encodeURIComponent(gistId), token);
    const f = g.files && (g.files["workplan.json"] || Object.values(g.files)[0]);
    if (!f) throw new Error("云端存档中没有 workplan.json 文件");
    let data;
    try { data = JSON.parse(f.content); }
    catch (e) { throw new Error("云端存档格式损坏，无法解析"); }
    return { data: data, updatedAt: g.updated_at, savedAt: (data._meta && data._meta.saved_at) || "", htmlUrl: g.html_url };
  }

  // 上传存档（每次 PATCH 自动生成带日期的历史版本）
  async function writeGist(token, gistId, data) {
    const payload = withMeta(data);
    const g = await req("/gists/" + encodeURIComponent(gistId), token, {
      method: "PATCH",
      body: JSON.stringify({ files: { "workplan.json": { content: JSON.stringify(payload, null, 2) } } })
    });
    return { savedAt: payload._meta.saved_at, updatedAt: g.updated_at };
  }

  // 历史版本列表
  async function listHistory(token, gistId) {
    const commits = await req("/gists/" + encodeURIComponent(gistId) + "/commits", token);
    return commits.map(c => ({ sha: c.version, at: c.committed_at, message: c.message || "" }));
  }

  // 读取指定历史版本
  async function readVersion(token, gistId, sha) {
    const g = await req("/gists/" + encodeURIComponent(gistId) + "/" + encodeURIComponent(sha), token);
    const f = g.files && (g.files["workplan.json"] || Object.values(g.files)[0]);
    if (!f) throw new Error("该版本没有存档文件");
    try { return JSON.parse(f.content); }
    catch (e) { throw new Error("该历史版本格式损坏"); }
  }

  window.WorkplanCloud = {
    getCfg: getCfg, setCfg: setCfg, clearCfg: clearCfg, isConfigured: isConfigured,
    getLastSync: getLastSync, setLastSync: setLastSync,
    verifyToken: verifyToken, createGist: createGist,
    readGist: readGist, writeGist: writeGist,
    listHistory: listHistory, readVersion: readVersion
  };
})();
