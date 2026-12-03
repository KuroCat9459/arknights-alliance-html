/* ==========================================================================
   卫戍协议 · 盟约与特质数据库
   应用逻辑：状态管理 / 筛选 / 排序 / 渲染 / 弹窗 / 分享
   ========================================================================== */
(() => {
  "use strict";

  const DATA = window.SPDB;
  if (!DATA || !Array.isArray(DATA.seasons) || !DATA.seasons.length) {
    document.body.innerHTML =
      '<div style="padding:60px;font-family:sans-serif;color:#ccc">数据加载失败：未找到 data/seasons.js，请先运行 <code>python scripts/build_data.py</code>。</div>';
    return;
  }

  /* ---------- 常量 ---------- */
  const ROMAN = ["", "Ⅰ", "Ⅱ", "Ⅲ", "Ⅳ", "Ⅴ", "Ⅵ"];
  const RANK_COLOR = {
    1: "#9aa8a1",
    2: "#7fd7c4",
    3: "#5ac8fa",
    4: "#8f9dff",
    5: "#ffd93d",
    6: "#ff9f43",
  };
  const RARITY_COLOR = {
    1: "#9aa8a1",
    2: "#8fd3c0",
    3: "#5ac8fa",
    4: "#b18cff",
    5: "#ffd93d",
    6: "#ff9f43",
  };
  const TRAIT_ORDER = ["持续叠加", "整备能力", "作战能力", "单次叠加", "特异化"];
  const STORE_KEY = "spdb.prefs.v1";
  const HIDDEN_BONDS = new Set(["suntShip", "绝技"]);

  /* ---------- 工具 ---------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const esc = (s) =>
    String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  let TERMS = new Set();

  /** 把游戏文本中的富文本标记转换为 HTML（容忍嵌套/残缺标记） */
  function rich(str) {
    if (!str) return "";
    let s = esc(str);

    // 1) 高亮标记
    s = s.replace(/&lt;(@[a-z0-9._]+)&gt;/gi, (m, tag) => {
      const t = tag.toLowerCase();
      if (t === "@ba.vup" || t === "@autochess.orange" || t === "@autochess.gold") return '<span class="hl">';
      if (t === "@ba.rem" || t === "@autochess.gray") return '<span class="hl rem">';
      if (t === "@ba.acrem" || t === "@autochess.dgreen") return '<span class="hl acrem">';
      if (t === "@ba.vdown" || t === "@ba.down" || t === "@autochess.dred") return '<span class="hl down">';
      return "";
    });

    // 2) 颜色标记 <c:#rrggbb>
    s = s.replace(/&lt;(c:#[0-9a-f]{6})&gt;/gi, (m, c) => `<span style="color:${c.slice(2)}">`);

    // 3) 闭合标记
    s = s.replace(/&lt;\/&gt;/g, "</span>");

    // 3.5) wiki 条件标签 <k>…</k>（可包裹高亮）
    s = s.replace(/&lt;\/k&gt;/g, "</span>");
    s = s.replace(/&lt;k&gt;/g, '<span class="cond">');

    // 4) 条件标签（不含嵌套标记）
    s = s.replace(/&lt;([^&<>]{1,18})&gt;/g, '<span class="cond">$1</span>');

    // 5) 清理残缺的尖括号
    s = s.replace(/&lt;|&gt;/g, "");

    // 6) 换行（兼容游戏原文本中的字面量 \n）
    s = s.replace(/\\n|\r?\n/g, "<br>");

    // 7) 【词条】可交互（仅限真实盟约名）
    if (TERMS.size) {
      s = s.replace(/【([^】<>]{1,12})】/g, (m, name) =>
        TERMS.has(name) ? `<button type="button" class="term" data-term="${name}">【${name}】</button>` : m
      );
    }
    return s;
  }

  const plain = (str) =>
    String(str || "")
      .replace(/<[^>]{1,24}>/g, "")
      .replace(/\s+/g, " ")
      .trim();

  const stars = (n) => "★".repeat(n) + "☆".repeat(Math.max(0, 6 - n));

  function debounce(fn, ms) {
    let t;
    return (...a) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...a), ms);
    };
  }

  let toastTimer;
  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.dataset.show = "true";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.dataset.show = "false"), 2200);
  }

  /* ---------- 状态 ---------- */
  const state = {
    view: "ops", // ops | strat
    mode: "ops", // ops | equip
    sbonds: new Set(),
    seff: new Set(),
    ranks: new Set(),
    core: new Set(),
    sub: new Set(),
    traits: new Set(),
    q: "",
    sort: "rank",
    theme: "dark",
  };

  let season = DATA.seasons[0];
  let bondMap = new Map();
  let bondByName = new Map(); // 盟约名 -> 盟约对象
  let bondOps = new Map(); // 盟约名 -> 干员列表
  let bondEquip = new Map(); // 盟约名 -> 装备列表

  /* ---------- 初始化 ---------- */
  function init() {
    loadPrefs();
    const qp = new URLSearchParams(location.search);
    if (qp.get("theme") === "light" || qp.get("theme") === "dark") state.theme = qp.get("theme");
    applyTheme();
    bindUI();
    season = DATA.seasons[0];
    bondMap = new Map(season.bonds.map((b) => [b.id, b]));

    // 盟约 -> 干员 / 装备 索引（用于【词条】悬浮预览）
    bondOps = new Map();
    bondEquip = new Map();
    season.operators.forEach((op) => {
      const ids = new Set(op.bonds);
      op.tiers.forEach((t) => t.bonds.forEach((b) => ids.add(b)));
      ids.forEach((id) => {
        const b = bondMap.get(id);
        if (!b) return;
        if (!bondOps.has(b.name)) bondOps.set(b.name, []);
        bondOps.get(b.name).push(op);
      });
    });
    (season.equipment || []).forEach((eq) => {
      const b = bondMap.get(eq.bond);
      if (!b) return;
      if (!bondEquip.has(b.name)) bondEquip.set(b.name, []);
      bondEquip.get(b.name).push(eq);
    });
    TERMS = new Set([...bondOps.keys(), ...bondEquip.keys()]);
    bondByName = new Map(season.bonds.map((b) => [b.name, b]));

    parseHash();
    applyView(state.view, { silent: true });
    renderStats();
    renderFilters();
    renderList();

    const foot = $("#footerMeta");
    if (foot) {
      foot.innerHTML = `数据更新 ${esc(DATA.generated)}<br>
        <a href="https://prts.wiki" target="_blank" rel="noopener">PRTS.WIKI</a> · 非官方工具`;
    }
  }

  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
      if (p.theme === "light" || p.theme === "dark") state.theme = p.theme;
      if (typeof p.sort === "string") state.sort = p.sort;
    } catch (e) {
      /* ignore */
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ theme: state.theme, sort: state.sort }));
    } catch (e) {
      /* ignore */
    }
  }

  function applyTheme() {
    document.documentElement.dataset.theme = state.theme;
  }



  /* ---------- 统计 ---------- */
  function renderStats() {
    const st = season.stats;
    let items;
    if (state.view === "sim") {
      const s = sim();
      const eqById = new Map((season.equipment || []).map((e) => [e.id, e]));
      const names = new Set();
      s.picks.forEach((id) => {
        const op = season.operators.find((o) => o.id === id);
        if (!op) return;
        allBondsOf(op).forEach((b) => names.add(b));
        const mb = simMorphBond(id, eqById);
        if (mb) names.add(mb);
      });
      s.bench.forEach((id) => {
        const op = season.operators.find((o) => o.id === id);
        if (!op) return;
        allBondsOf(op).forEach((b) => {
          if (bondMap.get(b)?.activeType === "ALL") names.add(b);
        });
      });
      items = [
        [s.picks.length, "出战干员"],
        [s.bench.length, "备战席"],
        [names.size, "涉及盟约"],
        [DATA.generated, "数据更新"],
      ];
    } else if (state.view === "strat") {
      const sts = season.strategies || [];
      const bonds = new Set();
      sts.forEach((s) => s.bonds.forEach((b) => bonds.add(b)));
      items = [
        [sts.length, "策略"],
        [3, "类别"],
        [bonds.size, "涉及盟约"],
        [DATA.generated, "数据更新"],
      ];
    } else {
      items = [
        [season.operators.length, "干员"],
        [st.bonds, "盟约"],
        [st.traits || season.traitTypes.length, "特质类型"],
      ];
      if (st.equipment) items.push([st.equipment, "装备"]);
      items.push([DATA.generated, "数据更新"]);
    }
    $("#stats").innerHTML = items
      .map(([v, k]) => `<div class="stat"><b>${esc(v)}</b><span>${esc(k)}</span></div>`)
      .join("");
  }

  /* ---------- 筛选器 ---------- */
  function renderFilters() {
    if (state.view === "sim") {
      renderBanChips();
      return;
    }
    if (state.view === "strat") {
      renderStratFilters();
      return;
    }
    const equip = season.equipment || [];
    const panel = $("#filterPanel");
    panel.dataset.mode = state.mode;
    panel.classList.toggle("is-equip", state.mode === "equip");

    // 等阶（干员等阶 / 装备等阶共用）
    const rankSource = state.mode === "equip" ? equip.map((e) => e.level) : season.operators.map((o) => o.rank);
    const ranks = [...new Set(rankSource)].sort((a, b) => a - b);
    $("#rankChips").innerHTML =
      `<button class="chip" data-group="rank" data-value="all" aria-pressed="${state.ranks.size === 0}">全部</button>` +
      ranks
        .map(
          (r) =>
            `<button class="chip chip--rank" data-group="rank" data-value="${r}" data-rank="${r}"
              aria-pressed="${state.ranks.has(r)}" title="${r} 阶">${ROMAN[r] || r}</button>`
        )
        .join("");

    const core = season.bonds.filter((b) => b.type === "SEASON");
    const sub = season.bonds.filter((b) => b.type !== "SEASON" && !HIDDEN_BONDS.has(b.id) && !HIDDEN_BONDS.has(b.name));

    $("#coreChips").innerHTML =
      `<button class="chip" data-group="core" data-value="all" aria-pressed="${state.core.size === 0}">全部</button>` +
      core.map((b) => bondChip(b, "core", state.core.has(b.id))).join("") +
      `<button class="chip chip--equip" data-group="mode" data-value="equip"
        aria-pressed="${state.mode === "equip"}" title="浏览装备（${equip.length} 件）">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 20 7.5v9L12 21 4 16.5v-9L12 3Z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 8v8M8 12h8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
        <span>装备</span><em>${equip.length}</em>
      </button>`;

    $("#subChips").innerHTML =
      `<button class="chip" data-group="sub" data-value="all" aria-pressed="${state.sub.size === 0}">全部</button>` +
      sub.map((b) => bondChip(b, "sub", state.sub.has(b.id))).join("");

    const traits = [...(season.traitTypes || [])].sort(
      (a, b) => TRAIT_ORDER.indexOf(a.key) - TRAIT_ORDER.indexOf(b.key)
    );
    $("#traitChips").innerHTML =
      `<button class="chip" data-group="trait" data-value="all" aria-pressed="${state.traits.size === 0}">全部</button>` +
      traits
        .map(
          (t) =>
            `<button class="chip chip--trait" data-group="trait" data-value="${esc(t.key)}" data-t="${esc(
              t.key
            )}" aria-pressed="${state.traits.has(t.key)}">
              ${t.icon ? `<img src="assets/img/traits/${esc(t.icon)}.png" alt="" loading="lazy">` : ""}
              <span>${esc(t.key)}</span>
            </button>`
        )
        .join("");
  }

  function bondChip(b, group, on) {
    return `<button class="chip" data-group="${group}" data-value="${esc(b.id)}" aria-pressed="${on}" title="${esc(
      b.name
    )}">
      <img src="assets/img/bonds/${esc(b.id)}.png" alt="" loading="lazy">
      <span>${esc(b.name)}</span>
    </button>`;
  }


  /* ---------- 过滤 ---------- */
  function matches(op) {
    if (state.ranks.size && !state.ranks.has(op.rank)) return false;

    const bonds = new Set(op.bonds);
    op.tiers.forEach((t) => t.bonds.forEach((b) => bonds.add(b)));

    if (state.core.size) {
      let ok = false;
      for (const id of state.core) if (bonds.has(id)) { ok = true; break; }
      if (!ok) return false;
    }
    if (state.sub.size) {
      let ok = false;
      for (const id of state.sub) if (bonds.has(id)) { ok = true; break; }
      if (!ok) return false;
    }
    if (state.traits.size) {
      let ok = false;
      for (const t of op.tiers) {
        for (const tr of t.traits) {
          if (state.traits.has(tr.t)) { ok = true; break; }
        }
        if (ok) break;
      }
      if (!ok) return false;
    }
    if (state.q) {
      const q = state.q.toLowerCase();
      let hay = op.name + " " + op.profession;
      bonds.forEach((id) => {
        const b = bondMap.get(id);
        if (b) hay += " " + b.name + " " + plain(b.desc);
      });
      op.tiers.forEach((t) => {
        hay += " " + plain(t.desc);
        t.traits.forEach((tr) => (hay += " " + tr.t + " " + plain(tr.d)));
      });
      if (!hay.toLowerCase().includes(q)) return false;
    }
    return true;
  }

  /** 装备过滤 */
  function equipMatches(eq) {
    if (state.ranks.size && !state.ranks.has(eq.level)) return false;
    if (state.core.size || state.sub.size) {
      if (!eq.bond) return false;
      if (!state.core.has(eq.bond) && !state.sub.has(eq.bond)) return false;
    }
    if (state.q) {
      const q = state.q.toLowerCase();
      const b = bondMap.get(eq.bond);
      const hay = [eq.name, plain(eq.effect), plain(eq.desc), b ? b.name : ""].join(" ");
      if (!hay.toLowerCase().includes(q)) return false;
    }
    return true;
  }

  function comparator(a, b) {
    if (state.mode === "equip") {
      if (state.sort === "name") return a.name.localeCompare(b.name, "zh-Hans-CN");
      return a.level - b.level || a.name.localeCompare(b.name, "zh-Hans-CN");
    }
    if (state.sort === "name") return a.name.localeCompare(b.name, "zh-Hans-CN");
    if (state.sort === "rarity") {
      return b.rarity - a.rarity || a.rank - b.rank || a.name.localeCompare(b.name, "zh-Hans-CN");
    }
    return a.rank - b.rank || b.rarity - a.rarity || a.name.localeCompare(b.name, "zh-Hans-CN");
  }

  /* ---------- 渲染列表 ---------- */
  function renderList() {
    if (state.view === "sim") {
      renderSimulator();
      return;
    }
    if (state.view === "strat") {
      renderStrategies();
      return;
    }
    const isEquip = state.mode === "equip";
    const source = isEquip ? season.equipment || [] : season.operators;
    const list = source.filter(isEquip ? equipMatches : matches).sort(comparator);
    const total = source.length;
    const unit = isEquip ? "件装备" : "名干员";

    $("#resultCount").innerHTML = `<b>${list.length}</b> / ${total} ${unit}`;
    $("#listFoot").hidden = list.length === 0;
    $("#listFoot").innerHTML = `<span>已显示全部 ${list.length} ${unit}</span>`;
    $("#searchInput").placeholder = isEquip ? "搜索装备 / 效果 / 盟约…" : "搜索干员 / 盟约 / 特质描述…";

    $("#opList").innerHTML = list
      .map((item, i) => (isEquip ? equipCardHTML(item, i) : cardHTML(item, i)))
      .join("");

    $("#emptyState").hidden = list.length !== 0;
    $("#opList").hidden = list.length === 0;
    if (list.length === 0) $("#listFoot").hidden = true;

    $("#emptyState h3").textContent = isEquip ? "没有符合条件的装备" : "没有符合条件的干员";
    $("#emptyState p").textContent = isEquip ? "尝试减少等阶条件，或更换关键词。" : "尝试减少筛选条件，或更换关键词。";

    renderActiveFilters();
    syncHash();
  }

  function cardHTML(op, i) {
    const rk = RANK_COLOR[op.rank] || "#9aa8a1";
    const rgb = RARITY_COLOR[op.rarity] || "#ffd93d";
    return `<article class="op" data-id="${esc(op.id)}" tabindex="0" role="button"
        aria-label="查看 ${esc(op.name)} 的干员档案"
        style="--i:${Math.min(i, 24)};--rk:${rk};--rarity:${rgb}">
      <div class="op__id">
        <div class="portrait" data-rarity="${op.rarity}">
          <span class="rankbadge">${ROMAN[op.rank] || op.rank}</span>
          <img src="assets/img/ops/${esc(op.id)}.webp" alt="${esc(op.name)}" loading="lazy" decoding="async">
        </div>
        <div class="op__info">
          <div class="op__name">${esc(op.name)}</div>
          <div class="op__rarity" title="${op.rarity} 星">${stars(op.rarity)}</div>
          <div class="op__meta">
            <img src="assets/img/prof/${esc(op.profession)}.png" alt="" loading="lazy">
            <span>${esc(op.profession)}</span>
          </div>
        </div>
      </div>
      <div class="op__body">${op.tiers.map((t) => tierHTML(t)).join("")}</div>
      <span class="op__more">档案 →</span>
    </article>`;
  }

  function tierHTML(t) {
    const bonds = t.bonds.length
      ? t.bonds
          .map((id) => {
            const b = bondMap.get(id);
            const cls = b && b.type === "SEASON" ? "bond--core" : "bond--sub";
            return `<span class="bond ${cls}" title="${esc(b ? b.name : id)}">
              ${b ? `<img src="assets/img/bonds/${esc(id)}.png" alt="" loading="lazy">` : ""}
              <span>${esc(b ? b.name : id)}</span></span>`;
          })
          .join("")
      : `<span class="bond bond--none">无盟约</span>`;

    const traits = t.traits.length
      ? t.traits
          .map(
            (tr) => `<div class="trait-line">
              <span class="tpill" data-t="${esc(tr.t)}">
                ${traitIcon(tr.t) ? `<img src="${traitIcon(tr.t)}" alt="" loading="lazy">` : ""}${esc(tr.t)}
              </span>
              <span class="ttext">${rich(tr.d)}</span>
            </div>`
          )
          .join("")
      : `<div class="trait-line"><span class="ttext" style="color:var(--text-mute)">—</span></div>`;

    return `<div class="tier ${t.k === "elite" ? "tier--elite" : ""}">
      <span class="tier__label"><i></i>${esc(t.label)}${t.level ? `<em style="font-style:normal;opacity:.55">Lv.${t.level}</em>` : ""}</span>
      <div class="bonds">${bonds}</div>
      <div class="traits">${traits}</div>
    </div>`;
  }

  function traitIcon(key) {
    const t = (season.traitTypes || []).find((x) => x.key === key);
    return t && t.icon ? `assets/img/traits/${t.icon}.png` : "";
  }

  /* ---------- 策略视图 ---------- */
  const STRAT_CLASSES = ["增益类", "经济类", "节奏类"];
  const STRAT_CLASS_DESC = {
    增益类: "提升生命上限或干员属性",
    经济类: "提供资金、干员或装备",
    节奏类: "围绕精锐 / 特质 / 核心盟约的运营节奏",
  };
  const EFFECT_TYPES = ["干员获取", "干员增益", "装备获取", "资金"];

  function renderStratFilters() {
    const sts = season.strategies || [];
    const bonds = [...new Set(sts.flatMap((s) => s.bonds))].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
    $("#sbondChips").innerHTML =
      `<button class="chip" data-group="sbond" data-value="all" aria-pressed="${state.sbonds.size === 0}">全部</button>` +
      bonds
        .map((b) => {
          const bd = bondByName.get(b);
          return `<button class="chip" data-group="sbond" data-value="${esc(b)}" aria-pressed="${state.sbonds.has(b)}">
            ${bd ? `<img src="assets/img/bonds/${esc(bd.id)}.png" alt="" loading="lazy">` : ""}
            <span>${esc(b)}</span></button>`;
        })
        .join("");
    $("#seffChips").innerHTML =
      `<button class="chip" data-group="seff" data-value="all" aria-pressed="${state.seff.size === 0}">全部</button>` +
      EFFECT_TYPES.map(
        (e) =>
          `<button class="chip chip--eff" data-group="seff" data-value="${e}" aria-pressed="${state.seff.has(e)}">${e}</button>`
      ).join("");
  }

  function stratMatches(st) {
    if (state.sbonds.size && !st.bonds.some((b) => state.sbonds.has(b))) return false;
    if (state.seff.size && !st.effects.some((e) => state.seff.has(e))) return false;
    if (state.q) {
      const hay = [st.name, st.who, st.cls, plain(st.desc), ...st.bonds, ...st.effects]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(state.q.toLowerCase())) return false;
    }
    return true;
  }

  function stratCardHTML(st, i) {
    const bonds = st.bonds
      .map((name) => {
        const bd = bondByName.get(name);
        return bd
          ? `<span class="bond bond--core" title="${esc(name)}"><img src="assets/img/bonds/${esc(bd.id)}.png" alt="" loading="lazy"><span>${esc(name)}</span></span>`
          : `<span class="bond"><span>${esc(name)}</span></span>`;
      })
      .join("");
    const effs = st.effects.map((e) => `<span class="efftag" data-e="${esc(e)}">${esc(e)}</span>`).join("");
    return `<article class="strat" style="--i:${Math.min(i, 18)}">
      <div class="strat__who">
        <div class="strat__avatar">
          <img src="${esc(st.avatar || "")}" alt="${esc(st.who)}" loading="lazy">
        </div>
        <span>${esc(st.who)}</span>
      </div>
      <div class="strat__main">
        <div class="strat__head">
          <span class="strat__cls strat__cls--${esc(st.cls)}">${esc(st.cls.replace("类", ""))}</span>
          <h3 class="strat__name">${esc(st.name)}</h3>
          ${st.hp ? `<span class="strat__hp">初始生命 ${st.hp}</span>` : ""}
          ${st.unlock ? `<span class="strat__unlock">${esc(st.unlock)}</span>` : ""}
        </div>
        <div class="strat__desc">${rich(st.desc)}</div>
        <div class="strat__tags">${effs}${bonds}</div>
      </div>
    </article>`;
  }

  function renderStrategies() {
    const all = season.strategies || [];
    const list = all.filter(stratMatches);
    const total = all.length;

    $("#resultCount").innerHTML = `<b>${list.length}</b> / ${total} 条策略`;
    $("#listFoot").hidden = list.length === 0;
    $("#listFoot").innerHTML = `<span>已显示全部 ${list.length} 条策略</span>`;
    $("#searchInput").placeholder = "搜索策略 / 发起人 / 效果…";

    const sections = STRAT_CLASSES.map((cls) => ({ cls, items: list.filter((s) => s.cls === cls) })).filter(
      (g) => g.items.length
    );

    $("#opList").innerHTML = sections
      .map(
        (g) => `<section class="stratsec">
          <div class="stratsec__head">
            <h2>${esc(g.cls)}</h2>
            <em>${g.items.length}</em>
            <span>${esc(STRAT_CLASS_DESC[g.cls] || "")}</span>
          </div>
          <div class="stratsec__list">${g.items.map(stratCardHTML).join("")}</div>
        </section>`
      )
      .join("");

    $("#emptyState").hidden = list.length !== 0;
    $("#opList").hidden = list.length === 0;
    if (list.length === 0) $("#listFoot").hidden = true;
    $("#emptyState h3").textContent = "没有符合条件的策略";
    $("#emptyState p").textContent = "尝试减少盟约 / 效果条件，或更换关键词。";

    renderActiveFilters();
    syncHash();
  }

  /* ---------- 视图切换 ---------- */
  const VIEW_META = {
    ops: {
      eyebrow: "ALLIANCE · TRAIT ARCHIVE / 数据档案",
      title: '盟约 <i>·</i> 特质数据库',
      lede: "收录《明日方舟》卫戍协议全部可调配干员：所属核心盟约、附加盟约、卫戍特质与等阶档位。按条件组合筛选，快速比对普通 / 精锐两档的层数与词条差异。",
    },
    sim: {
      eyebrow: "SQUAD SIMULATOR / 阵容模拟",
      title: '阵容 <i>·</i> 模拟器',
      lede: "选择本局禁用的盟约，配置最多 9 名出战干员与 9 名备战席干员，实时统计各盟约人数（含投资人 / 奇迹 / 远见场下计数）、叠层来源与预计层数；可为出战干员装载两件装备（含变形同构体转职）。",
    },
    strat: {
      eyebrow: "S.W.E.E.P. · STRATEGY REPORT / 策略报告",
      title: '策略 <i>·</i> 数据统计',
      lede: "按增益 / 经济 / 节奏三类整理卫戍协议的初始策略：标注发起人、初始目标生命、所属盟约与增益效果，支持按盟约与效果类型筛选。",
    },
  };

  function applyView(view, opts = {}) {
    state.view = view;
    document.body.dataset.view = view;
    const meta = VIEW_META[view] || VIEW_META.ops;
    $("#heroEyebrow").innerHTML = `<span class="dot"></span> ${meta.eyebrow}`;
    $("#heroTitle").innerHTML = meta.title;
    $("#heroLede").textContent = meta.lede;
    $$(".viewswitch__btn").forEach((b) => {
      const on = b.dataset.view === view;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-selected", String(on));
    });
    $("#stratFilters").hidden = view !== "strat";
    $("#simFilters").hidden = view !== "sim";
    $$("#filterPanel > .fgroup").forEach((g) => (g.hidden = view !== "ops"));
    if (!opts.silent) {
      renderStats();
      renderFilters();
      renderList();
    }
  }

  /* ---------- 已选条件 ---------- */
  function renderActiveFilters() {
    const chips = [];
    const add = (label, group, value) =>
      chips.push(
        `<span class="tag">${esc(label)}<button data-remove-group="${group}" data-remove-value="${esc(
          value
        )}" aria-label="移除 ${esc(label)}">×</button></span>`
      );

    state.ranks.forEach((r) => add(`${r} 阶`, "rank", r));
    state.core.forEach((id) => add(bondMap.get(id)?.name || id, "core", id));
    state.sub.forEach((id) => add(bondMap.get(id)?.name || id, "sub", id));
    state.traits.forEach((t) => add(t, "trait", t));
    if (state.mode === "equip" && state.view === "ops") add("装备", "mode", "equip");
    state.sbonds.forEach((b) => add(b, "sbond", b));
    state.seff.forEach((e) => add(e, "seff", e));
    if (state.q) add(`“${state.q}”`, "q", state.q);

    $("#activeFilters").innerHTML = chips.join("");
  }

  /* ---------- 装备 ---------- */
  const EQ_COLOR = { 1: "#c5c5c5", 2: "#ffffff", 3: "#46efbc", 4: "#33c9da", 5: "#f6c60f", 6: "#e88c1a" };

  function bondTag(id) {
    const b = bondMap.get(id);
    if (!b) return "";
    return `<span class="bond ${b.type === "SEASON" ? "bond--core" : "bond--sub"}" title="${esc(b.name)}">
      <img src="assets/img/bonds/${esc(id)}.png" alt="" loading="lazy"><span>${esc(b.name)}</span></span>`;
  }

  function equipCardHTML(eq, i) {
    const c = EQ_COLOR[eq.level] || "#9aa8a1";
    return `<article class="eq" data-eq="${esc(eq.id)}" tabindex="0" role="button"
        aria-label="查看装备 ${esc(eq.name)}"
        style="--i:${Math.min(i, 24)};--ec:${c}">
      <div class="eq__icon">
        <img src="assets/img/equip/${esc(eq.id)}.png" alt="${esc(eq.name)}" loading="lazy" decoding="async">
        <span class="eq__rank">${ROMAN[eq.level] || eq.level}</span>
      </div>
      <div class="eq__main">
        <div class="eq__head">
          <h3 class="eq__name">${esc(eq.name)}</h3>
          ${eq.price != null ? `<span class="eq__price" title="售价">
            <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 4.6v6.8M6.2 6.2h3.2M6.2 9.4h3.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>
            ${eq.price}</span>` : ""}
          ${eq.bond ? bondTag(eq.bond) : ""}
        </div>
        <div class="eq__effect">${rich(eq.effect)}</div>
        <div class="eq__desc">${rich(eq.desc)}</div>
      </div>
    </article>`;
  }

  function openEquipModal(eq) {
    lastFocus = document.activeElement;
    const c = EQ_COLOR[eq.level] || "#9aa8a1";
    const b = bondMap.get(eq.bond);
    const bondCard = b
      ? `<div class="mbond ${b.type === "SEASON" ? "" : "mbond--sub"}">
          <div class="mbond__top">
            <img src="assets/img/bonds/${esc(b.id)}.png" alt="" loading="lazy">
            <b>${esc(b.name)}</b>
            <span>${b.type === "SEASON" ? "核心盟约" : "附加盟约"}${b.people ? ` · 需 ${b.people} 人` : ""}</span>
          </div>
          <div class="mbond__desc">${rich(b.desc) || "—"}</div>
        </div>`
      : `<div class="mbond mbond--sub"><div class="mbond__desc">通用装备，不隶属任何盟约。</div></div>`;

    $("#modalBody").innerHTML = `
      <div class="mop__head" style="--rk:${c};--rarity:${c}">
        <div class="mop__portrait mop__portrait--eq" style="--ec:${c}">
          <img src="assets/img/equip/${esc(eq.id)}.png" alt="${esc(eq.name)}">
        </div>
        <div class="mop__title">
          <h3 id="modalName">${esc(eq.name)}</h3>
          <div class="mop__sub">EQUIPMENT · ${esc(season.name)}</div>
          <div class="mop__badges">
            <span class="badge badge--rank">${ROMAN[eq.level] || eq.level} 阶</span>
            ${eq.price != null ? `<span class="badge">售价 ${eq.price}</span>` : ""}
            <span class="badge">装备</span>
            ${b ? `<span class="badge">${esc(b.name)}</span>` : `<span class="badge">通用</span>`}
          </div>
        </div>
      </div>

      <div class="mop__section">
        <h4>装备效果</h4>
        <div class="meffect">${rich(eq.effect)}</div>
      </div>

      <div class="mop__section">
        <h4>盟约归属</h4>
        <div class="mop__bonds">${bondCard}</div>
      </div>

      <div class="mop__section">
        <h4>描述</h4>
        <p class="mdesc">${rich(eq.desc) || "—"}</p>
      </div>

      <div class="mop__actions">
        <button class="btn" data-close type="button">关闭</button>
      </div>`;

    $("#modal").hidden = false;
    lockScroll();
    $("#modal .modal__panel").scrollTop = 0;
    setTimeout(() => $("#modal .modal__panel")?.focus({ preventScroll: true }), 30);
  }

  /* ---------- 【词条】悬浮预览 ---------- */
  let termPop = null;
  let termHideTimer = 0;

  function ensureTermPop() {
    if (termPop) return termPop;
    termPop = document.createElement("div");
    termPop.className = "termpop";
    termPop.id = "termPop";
    termPop.hidden = true;
    document.body.appendChild(termPop);
    termPop.addEventListener("mouseenter", () => clearTimeout(termHideTimer));
    termPop.addEventListener("mouseleave", () => (termHideTimer = setTimeout(hideTermPop, 160)));
    termPop.addEventListener("click", (e) => {
      const item = e.target.closest("[data-op]");
      if (!item) return;
      const op = season.operators.find((o) => o.id === item.dataset.op);
      hideTermPop();
      if (op) openModal(op);
    });
    return termPop;
  }

  function showTermPop(term, anchor) {
    const ops = bondOps.get(term) || [];
    const eqs = bondEquip.get(term) || [];
    if (!ops.length && !eqs.length) return;

    const pop = ensureTermPop();
    const items = ops
      .slice(0, 12)
      .map(
        (o) => `<button class="termpop__item" data-op="${esc(o.id)}" type="button">
          <img src="assets/img/ops/${esc(o.id)}.webp" alt="" loading="lazy">
          <span>${esc(o.name)}</span><em class="rankbadge-mini" style="--rk:${RANK_COLOR[o.rank] || "#9aa8a1"}">${ROMAN[o.rank] || o.rank}</em>
        </button>`
      )
      .join("");

    pop.innerHTML = `<div class="termpop__head">
        <b>【${esc(term)}】</b>
        <span>${ops.length} 名干员${eqs.length ? ` · ${eqs.length} 件装备` : ""}</span>
      </div>
      <div class="termpop__list">${items || '<div class="termpop__empty">暂无干员</div>'}</div>
      ${ops.length > 12 ? `<div class="termpop__more">仅显示前 12 名</div>` : ""}`;

    pop.hidden = false;
    const r = anchor.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    let left = r.left + r.width / 2 - pr.width / 2;
    left = Math.max(10, Math.min(left, window.innerWidth - pr.width - 10));
    let top = r.bottom + 8;
    if (top + pr.height > window.innerHeight - 10) top = Math.max(10, r.top - pr.height - 8);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function hideTermPop() {
    if (termPop) termPop.hidden = true;
  }

  /* ---------- 弹窗 ---------- */
  let lastFocus = null;

  function openModal(op) {
    lastFocus = document.activeElement;
    const rk = RANK_COLOR[op.rank] || "#9aa8a1";
    const rgb = RARITY_COLOR[op.rarity] || "#ffd93d";
    const bonds = op.bonds.map((id) => bondMap.get(id)).filter(Boolean);

    const bondCards = bonds.length
      ? bonds
          .map(
            (b) => `<div class="mbond ${b.type === "SEASON" ? "" : "mbond--sub"}">
              <div class="mbond__top">
                <img src="assets/img/bonds/${esc(b.id)}.png" alt="" loading="lazy">
                <b>${esc(b.name)}</b>
                <span>${b.type === "SEASON" ? "核心盟约" : "附加盟约"}${b.people ? ` · 需 ${b.people} 人` : ""}</span>
              </div>
              <div class="mbond__desc">${rich(b.desc) || "—"}</div>
            </div>`
          )
          .join("")
      : '<div class="mbond"><div class="mbond__desc">无盟约</div></div>';

    const tiers = op.tiers
      .map((t) => {
        const traits = t.traits.length
          ? t.traits
              .map(
                (tr) => `<div class="mtrait">
                  <div><span class="tpill" data-t="${esc(tr.t)}">
                    ${traitIcon(tr.t) ? `<img src="${traitIcon(tr.t)}" alt="">` : ""}${esc(tr.t)}
                  </span></div>
                  <div class="ttext">${rich(tr.d)}</div>
                </div>`
              )
              .join("")
          : '<div class="ttext" style="color:var(--text-mute)">—</div>';
        const tone = t.k === "elite" ? "mtier--elite" : "";
        return `<div class="mtier ${tone}">
          <div class="mtier__head"><b>${esc(t.label)}</b><span>Lv.${t.level ?? "—"}</span></div>
          ${traits}
        </div>`;
      })
      .join("");

    $("#modalBody").innerHTML = `
      <div class="mop__head" style="--rk:${rk};--rarity:${rgb}">
        <div class="mop__portrait">
          <img src="assets/img/ops/${esc(op.id)}.webp" alt="${esc(op.name)}">
        </div>
        <div class="mop__title">
          <h3 id="modalName">${esc(op.name)}</h3>
          <div class="mop__sub">${esc(op.id.toUpperCase())} · ${esc(season.name)}</div>
          <div class="mop__badges">
            <span class="badge badge--rank">${ROMAN[op.rank] || op.rank} 阶</span>
            <span class="badge badge--rarity">${stars(op.rarity)}</span>
            <span class="badge">${esc(op.profession)}</span>
            <span class="badge">${esc(op.tiers[0]?.label || "")} Lv.${op.tiers[0]?.level ?? "—"} / ${esc(
      op.tiers[1]?.label || ""
    )} Lv.${op.tiers[1]?.level ?? "—"}</span>
          </div>
        </div>
      </div>

      <div class="mop__section">
        <h4>盟约归属</h4>
        <div class="mop__bonds">${bondCards}</div>
      </div>

      <div class="mop__section">
        <h4>卫戍特质</h4>
        <div class="mtiers">${tiers}</div>
      </div>

      <div class="mop__actions">
        <button class="btn btn--primary" id="copyLinkBtn" type="button">复制该干员链接</button>
        <button class="btn" data-close type="button">关闭</button>
      </div>`;

    $("#modal").hidden = false;
    lockScroll();
    $("#modal .modal__panel").scrollTop = 0;
    $("#copyLinkBtn").addEventListener("click", () => {
      const url = new URL(location.href);
      url.hash = `op=${op.id}`;
      const text = url.toString();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard
          .writeText(text)
          .then(() => toast("链接已复制"))
          .catch(() => toast("复制失败：" + text));
      } else {
        toast(text);
      }
    });
    setTimeout(() => $("#modal .modal__panel")?.focus({ preventScroll: true }), 30);
  }

  /* ---------- 滚动锁定 / 移动端抽屉 ---------- */
  function lockScroll() {
    const drawerOpen = $("#filterPanel").dataset.open === "true";
    const modalOpen = !$("#modal").hidden;
    document.body.style.overflow = drawerOpen || modalOpen ? "hidden" : "";
  }

  function setDrawer(open) {
    $("#filterPanel").dataset.open = String(open);
    const scrim = $("#filterScrim");
    if (scrim) scrim.dataset.open = String(open);
    lockScroll();
  }

  function closeModal() {
    const m = $("#modal");
    if (m.hidden) return;
    m.hidden = true;
    lockScroll();
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  /* ---------- 关于 ---------- */
  function openAbout() {
    lastFocus = document.activeElement;
    const rows = DATA.seasons
      .map(
        (s) => `<div class="about-row">
          <span class="about-row__name">${esc(s.name)}</span>
          <span class="about-row__sub">${esc(s.subtitle)}</span>
          <span class="about-row__num">${s.operators.length} 名干员</span>
        </div>`
      )
      .join("");

    $("#modalBody").innerHTML = `
      <div class="about">
        <p class="eyebrow" style="margin-bottom:14px"><span class="dot"></span> ABOUT THIS ARCHIVE</p>
        <h3 id="modalName" style="font-size:26px;margin-bottom:12px">卫戍协议 · 盟约与特质数据库</h3>
        <p class="about__lede">一个纯静态的《明日方舟》卫戍协议数据查询站。干员视图收录可调配干员的盟约、特质、等阶与普通 / 精锐数值；策略视图按增益 / 经济 / 节奏三类整理 S.W.E.E.P. 初始策略，二者均可组合筛选与搜索。</p>

        <div class="mop__section">
          <h4>数据版本</h4>
          <div class="about-list">${rows}</div>
        </div>

        <div class="mop__section">
          <h4>数据来源</h4>
          <div class="about__meta">
            <p>游戏数据与图片素材来自 <a href="https://prts.wiki" target="_blank" rel="noopener">PRTS.WIKI</a>（玩家共同构筑的明日方舟中文 Wiki），
            原始接口为 <code>torappu.prts.wiki/gamedata</code>、<code>static.prts.wiki/app/spdatabase</code> 与 <code>media.prts.wiki</code>。</p>
            <p>本项目仅做结构化整理与可视化，不含任何游戏内购或破解内容。数据更新于 <b>${esc(DATA.generated)}</b>。</p>
          </div>
        </div>

        <div class="mop__section">
          <h4>构建</h4>
          <div class="about__meta">
            <p>纯静态站点：原生 HTML / CSS / JavaScript，无运行时依赖；数据由 <code>scripts/build_data.py</code> 预生成。
            可直接部署到 GitHub Pages / Cloudflare Pages / Netlify。</p>
          </div>
        </div>

        <div class="mop__actions">
          <button class="btn btn--primary" data-close type="button">知道了</button>
        </div>
      </div>`;

    $("#modal").hidden = false;
    lockScroll();
    $("#modal .modal__panel").scrollTop = 0;
    setTimeout(() => $("#modal .modal__panel")?.focus({ preventScroll: true }), 30);
  }

  /* ---------- URL 同步 ---------- */
  function syncHash() {
    const p = new URLSearchParams();
    if (state.view !== "ops") p.set("view", state.view);
    if (state.mode === "equip") p.set("type", "equip");
    if (state.sbonds.size) p.set("sb", [...state.sbonds].join(","));
    if (state.seff.size) p.set("se", [...state.seff].join(","));
    if (state.ranks.size) p.set("rank", [...state.ranks].join(","));
    if (state.core.size) p.set("core", [...state.core].join(","));
    if (state.sub.size) p.set("sub", [...state.sub].join(","));
    if (state.traits.size) p.set("trait", [...state.traits].join(","));
    if (state.q) p.set("q", state.q);
    if (state.sort !== "rank") p.set("sort", state.sort);
    const hash = "#" + p.toString();
    if (location.hash === hash) return;
    try {
      history.replaceState(null, "", hash);
    } catch (e) {
      /* file:// 等环境下可能被拒绝，忽略即可 */
    }
  }

  function parseHash() {
    const raw = location.hash.replace(/^#/, "");
    if (!raw) return;
    const p = new URLSearchParams(raw);

    const set = (key, target) => {
      const v = p.get(key);
      if (!v) return;
      v.split(",").filter(Boolean).forEach((x) => target.add(key === "rank" ? Number(x) : x));
    };
    set("rank", state.ranks);
    set("core", state.core);
    set("sub", state.sub);
    set("trait", state.traits);
    if (p.get("type") === "equip") state.mode = "equip";
    if (["strat", "sim"].includes(p.get("view"))) state.view = p.get("view");
    set("sb", state.sbonds);
    set("se", state.seff);
    if (p.get("q")) state.q = p.get("q");
    if (p.get("sort")) state.sort = p.get("sort");
    const opId = p.get("op");
    if (opId) setTimeout(() => {
      const op = season.operators.find((o) => o.id === opId);
      if (op) openModal(op);
    }, 120);
    const eqId = p.get("eq");
    if (eqId) setTimeout(() => {
      const eq = (season.equipment || []).find((x) => x.id === eqId);
      if (eq) openEquipModal(eq);
    }, 120);
  }

  /* ---------- 阵容模拟器 ---------- */
  const SIM_MAX = 9;
  const BENCH_MAX = 9;

  function sim() {
    if (!state.sim) {
      state.sim = {
        banned: new Set(),
        picks: [],
        bench: [],
        target: "picks",
        active: null,
        equip: {},
        rank: "",
        core: "",
        sub: "",
      };
    }
    return state.sim;
  }

  function bondName(id) {
    const b = bondMap.get(id);
    return b ? b.name : id;
  }

  function coreBondOf(op) {
    return (op.bonds || []).find((id) => bondMap.get(id)?.type === "SEASON") || null;
  }

  function coreBondsOf(op) {
    return [...allBondsOf(op)].filter((id) => bondMap.get(id)?.type === "SEASON");
  }

  function simEquipOf(opId) {
    const s = sim();
    if (!s.equip[opId]) s.equip[opId] = [null, null];
    return s.equip[opId];
  }

  function allBondsOf(op) {
    const t = op.tiers[1] || op.tiers[0];
    return new Set([...(t.bonds || []), ...(op.bonds || [])]);
  }

  /**
   * 干员是否可购买：
   * 1) 拥有核心盟约（阵营类）：单阵营一经禁用即不可选；多阵营只要仍有至少一个未禁用阵营即可购买。
   * 2) 无核心盟约（纯附加盟约）：采用交叉禁用，只要仍有至少一个未禁用附加盟约即可购买，全部被禁才吃 Ban。
   * 注：Ban 选只影响干员池，不剥离存活干员身上的盟约；若存活干员仍能凑够激活人数，对应盟约照常激活与叠层。
   */
  function simOpAvailable(op) {
    const s = sim();
    if (!s.banned.size) return true;
    const bonds = [...allBondsOf(op)];
    const cores = bonds.filter((b) => bondMap.get(b)?.type === "SEASON");
    if (cores.length) return cores.some((b) => !s.banned.has(b));
    return bonds.some((b) => !s.banned.has(b));
  }

  /** 无论变形同构体装在槽位 1 还是槽位 2，都取另一件装备提供的盟约 */
  function simMorphBond(opId, eqById) {
    const slots = simEquipOf(opId);
    const items = slots.map((id) => (id ? eqById.get(id) : null));
    const morphIdx = items.findIndex((e) => e && (e.grantBond || e.name === "变形同构体"));
    if (morphIdx < 0) return null;
    const other = items[1 - morphIdx];
    return other && other.bond ? other.bond : null;
  }

  function rankBadge(n) {
    return `<i class="rankbadge-mini" style="--rk:${RANK_COLOR[n] || "#9aa8a1"}">${ROMAN[n] || n}</i>`;
  }

  function simAddOp(id) {
    const s = sim();
    if (s.picks.includes(id) || s.bench.includes(id)) return;
    if (s.target === "bench") {
      if (s.bench.length >= BENCH_MAX) {
        toast(`备战席已满（${BENCH_MAX}/${BENCH_MAX}）`);
        return;
      }
      s.bench.push(id);
    } else {
      if (s.picks.length >= SIM_MAX) {
        toast(`出战阵容已满（${SIM_MAX}/${SIM_MAX}）`);
        return;
      }
      s.picks.push(id);
      s.active = id;
    }
    renderSimulator();
  }

  function simRemoveOp(id, zone) {
    const s = sim();
    if (zone === "bench") {
      const i = s.bench.indexOf(id);
      if (i >= 0) s.bench.splice(i, 1);
    } else {
      const i = s.picks.indexOf(id);
      if (i >= 0) {
        s.picks.splice(i, 1);
        if (s.active === id) s.active = s.picks[0] || null;
        delete s.equip[id];
      }
    }
    renderSimulator();
  }

  function simMoveOp(id, toZone) {
    const s = sim();
    if (toZone === "bench") {
      if (s.bench.length >= BENCH_MAX) {
        toast(`备战席已满（${BENCH_MAX}/${BENCH_MAX}）`);
        return;
      }
      const i = s.picks.indexOf(id);
      if (i < 0) return;
      s.picks.splice(i, 1);
      if (s.active === id) s.active = s.picks[0] || null;
      delete s.equip[id];
      s.bench.push(id);
    } else {
      if (s.picks.length >= SIM_MAX) {
        toast(`出战阵容已满（${SIM_MAX}/${SIM_MAX}）`);
        return;
      }
      const i = s.bench.indexOf(id);
      if (i < 0) return;
      s.bench.splice(i, 1);
      s.picks.push(id);
      s.active = id;
    }
    renderSimulator();
  }

  function renderBanChips() {
    const s = sim();
    const core = season.bonds.filter((b) => b.type === "SEASON");
    const sub = season.bonds.filter(
      (b) => b.type !== "SEASON" && !HIDDEN_BONDS.has(b.id) && !HIDDEN_BONDS.has(b.name)
    );
    const chip = (b) =>
      `<button class="chip chip--ban" data-group="simban" data-value="${esc(b.id)}" aria-pressed="${s.banned.has(
        b.id
      )}">${esc(b.name)}</button>`;
    $("#banCoreChips").innerHTML = core.map(chip).join("");
    $("#banSubChips").innerHTML = sub.map(chip).join("");
  }

  function showCovPop(name, anchor) {
    const b = bondByName.get(name);
    if (!b) return;
    const pop = ensureTermPop();
    pop.innerHTML = `<div class="termpop__head">
        <b>【${esc(name)}】</b>
        <span>${b.type === "SEASON" ? "核心盟约" : "附加盟约"}${b.people ? ` · 需 ${b.people} 人` : ""}</span>
      </div>
      <div class="covpop__desc">${rich(b.desc) || "—"}</div>`;
    pop.hidden = false;
    const r = anchor.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    let left = r.left + r.width / 2 - pr.width / 2;
    left = Math.max(10, Math.min(left, window.innerWidth - pr.width - 10));
    let top = r.bottom + 8;
    if (top + pr.height > window.innerHeight - 10) top = Math.max(10, r.top - pr.height - 8);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function simSelect(id, value, options, label) {
    return `<label class="simsel"><span>${label}</span>
      <select data-simfilter="${id}">
        <option value="">全部</option>
        ${options
          .map(
            (o) =>
              `<option value="${esc(o.value)}" ${String(o.value) === String(value) ? "selected" : ""}>${esc(
                o.label
              )}</option>`
          )
          .join("")}
      </select></label>`;
  }

  function renderSimulator() {
    const s = sim();
    const ops = season.operators;
    const equip = season.equipment || [];
    const eqById = new Map(equip.map((e) => [e.id, e]));
    const byId = new Map(ops.map((o) => [o.id, o]));

    // 清除被禁用盟约影响的选择（出战与备战席同步清理）
    s.picks = s.picks.filter((id) => {
      const op = byId.get(id);
      const ok = op && simOpAvailable(op);
      if (!ok) delete s.equip[id];
      return ok;
    });
    s.bench = s.bench.filter((id) => {
      const op = byId.get(id);
      return op && simOpAvailable(op) && !s.picks.includes(id);
    });
    if (s.active && !s.picks.includes(s.active)) s.active = s.picks[0] || null;
    renderStats();

    // 出战干员生效的盟约集合（含变形同构体转职；存活干员保留全部盟约，不被 Ban 剥离）
    const bondsOf = new Map();
    s.picks.forEach((id) => {
      const op = byId.get(id);
      if (!op) return;
      const set = allBondsOf(op);
      const mb = simMorphBond(id, eqById);
      if (mb) set.add(mb);
      bondsOf.set(id, set);
    });

    // 人数与激活状态（备战席仅 activeType === "ALL" 的盟约计人数：投资人 / 奇迹 / 远见）
    const counts = new Map();
    const benchCounts = new Map();
    bondsOf.forEach((set) =>
      set.forEach((bid) => {
        const nm = bondName(bid);
        counts.set(nm, (counts.get(nm) || 0) + 1);
      })
    );
    s.bench.forEach((id) => {
      const op = byId.get(id);
      if (!op) return;
      allBondsOf(op).forEach((bid) => {
        if (bondMap.get(bid)?.activeType !== "ALL") return;
        const nm = bondName(bid);
        counts.set(nm, (counts.get(nm) || 0) + 1);
        benchCounts.set(nm, (benchCounts.get(nm) || 0) + 1);
      });
    });

    // 调和：激活时使所有核心盟约的激活人数 +1（仅在场生效）
    const maniBond = bondByName.get("调和");
    const maniOn = (counts.get("调和") || 0) >= (maniBond && maniBond.people ? maniBond.people : 1);
    const effCount = (nm) => {
      const base = counts.get(nm) || 0;
      const b = bondByName.get(nm);
      return maniOn && b && b.type === "SEASON" ? base + 1 : base;
    };
    const activated = (nm) => {
      const b = bondByName.get(nm);
      const need = b && b.people ? b.people : 1;
      if (nm === "独行") return effCount(nm) === 1;
      return effCount(nm) >= need;
    };
    const invOn = activated("投资人");

    // 叠层汇总
    const cov = new Map();
    const touch = (nm) => {
      if (!cov.has(nm)) cov.set(nm, { layers: [], permB: 0, permR: 0, once: 0, tempB: 0, tempR: 0, converts: [] });
      return cov.get(nm);
    };
    counts.forEach((_c, nm) => touch(nm));

    const isRestPhase = (trig) => ["休整期结束时", "进入休整期时", "休整期开始时", "刷新时"].includes(trig);
    const isOncePhase = (trig) => ["获得时", "装备时"].includes(trig);
    const addLayerNum = (c, n, trig, temp) => {
      if (!n) return;
      if (temp) {
        if (isRestPhase(trig)) c.tempR += n;
        else c.tempB += n;
      } else if (isOncePhase(trig)) {
        c.once += n;
      } else if (isRestPhase(trig)) {
        c.permR += n;
      } else {
        c.permB += n;
      }
    };

    // 「层数最多」规则需等其它来源结算完才能确定目标，先收集、延后处理
    const deferredHighest = [];

    // 1) 出战阵容叠层与装备叠层
    s.picks.forEach((id) => {
      const op = byId.get(id);
      if (!op) return;
      const tier = op.tiers[1] || op.tiers[0];
      const coreNm = bondName(coreBondOf(op) || op.bonds[0]);
      const mine = [...bondsOf.get(id)].map(bondName);
      (tier.stacks || []).forEach((st) => {
        if (st.mode === "highest") {
          deferredHighest.push({ who: op.name, op, st, fromBench: false });
          return;
        }
        // 焰尾：整备区每有一名干员，使已激活的【卡西米尔】【迅捷】+N
        if (st.benchCount) {
          const bLen = s.bench.length;
          const targets = (st.cvs && st.cvs.length ? st.cvs : [st.cv]).filter(Boolean);
          targets.forEach((t) => {
            const c = touch(t);
            const on = activated(t) && bLen > 0;
            const amt = st.n * bLen;
            c.layers.push({
              who: op.name,
              n: amt,
              note: bLen === 0 ? "备战席 0 人" : "",
              trig: st.trig,
              cap: st.cap,
              benchMul: bLen > 0 ? bLen : 0,
              inactive: !on,
              offLabel: !activated(t) ? "未激活" : bLen === 0 ? "备战席为空" : "",
            });
            if (on) addLayerNum(c, amt, st.trig, !!st.temp);
          });
          return;
        }
        // 淬羽赫默：使整备区每名干员已激活的盟约层数 +N
        if (st.benchMembers) {
          const hitByBond = new Map();
          s.bench.forEach((bid) => {
            const bop = byId.get(bid);
            if (!bop) return;
            allBondsOf(bop).forEach((b) => {
              const nm = bondName(b);
              if (activated(nm)) hitByBond.set(nm, (hitByBond.get(nm) || 0) + 1);
            });
          });
          if (!hitByBond.size) {
            const c = touch(coreNm);
            c.layers.push({
              who: op.name,
              n: st.n,
              trig: st.trig,
              inactive: true,
              offLabel: s.bench.length ? "备战席无已激活盟约" : "备战席为空",
            });
            return;
          }
          hitByBond.forEach((cnt, nm) => {
            const c = touch(nm);
            const amt = st.n * cnt;
            c.layers.push({
              who: op.name,
              n: amt,
              trig: st.trig,
              benchMul: cnt,
              inactive: false,
            });
            addLayerNum(c, amt, st.trig, !!st.temp);
          });
          return;
        }
        let targets = [];
        let forceInactive = false;
        let offLabel = "";
        if (st.mode === "covenant") {
          targets = (st.cvs && st.cvs.length ? st.cvs : [st.cv]).filter(Boolean);
        } else if (st.mode === "coreAll") {
          targets = [...counts.keys()].filter((n) => {
            const b = bondByName.get(n);
            return b && b.type === "SEASON" && activated(n);
          });
          if (!targets.length) {
            // 场上暂无已激活的核心盟约：绝不误加到附加盟约，仅在干员自身盟约下做未激活提示
            targets = [coreNm].filter(Boolean);
            forceInactive = true;
            offLabel = "需激活核心盟约";
          }
        } else if (st.mode === "subAll") {
          targets = [...counts.keys()].filter((n) => {
            const b = bondByName.get(n);
            return b && b.type !== "SEASON" && activated(n);
          });
          if (!targets.length) {
            targets = [coreNm].filter(Boolean);
            forceInactive = true;
            offLabel = "需激活附加盟约";
          }
        } else if (st.mode === "all") {
          if (!st.needActive) {
            targets = mine.length ? mine : [coreNm].filter(Boolean);
          } else {
            targets = mine.filter(activated);
            if (!targets.length) {
              targets = mine.length ? mine : [coreNm].filter(Boolean);
              forceInactive = true;
            }
          }
        } else {
          targets = [coreNm].filter(Boolean);
        }
        const invBoost = invOn && st.trig === "获得时";
        targets.forEach((t) => {
          const c = touch(t);
          const on = !forceInactive && (activated(t) || !st.needActive);
          if (st.mode === "convert") {
            c.converts.push({ who: op.name, n: st.n, perMember: !!st.perMember, trig: st.trig, inactive: !on });
            return;
          }
          c.layers.push({
            who: op.name,
            n: st.n,
            note: st.note || "",
            trig: st.trig,
            cap: st.cap,
            skill: st.trig === "每次开启技能",
            temp: !!st.temp,
            invBoost,
            inactive: !on,
            offLabel: !on ? offLabel : "",
          });
          if (on) addLayerNum(c, st.n, st.trig, !!st.temp);
        });
      });
      simEquipOf(id).forEach((eid) => {
        const e = eid ? eqById.get(eid) : null;
        if (!e || !e.layers || !e.layers.length) return;
        const eqTargets = mine.length ? mine : [coreNm].filter(Boolean);
        e.layers.forEach((l) => {
          const needActive = l.needActive !== false;
          eqTargets.forEach((t) => {
            const c = touch(t);
            const on = activated(t) || !needActive;
            c.layers.push({
              who: op.name,
              n: l.n,
              trig: l.trig,
              cap: l.cap,
              temp: !!l.temp,
              eq: e.name,
              inactive: !on,
            });
            if (on) addLayerNum(c, l.n, l.trig, !!l.temp);
          });
        });
      });
    });

    // 2) 备战席干员叠层：仅结算「此干员在整备区也生效」（夏栎 / 星源 / 复奏 / 镜匠）与「获得时」单次叠加；
    // 远见 / 奇迹 / 投资人等干员的非场下特质（如寒檀、渡桥、空弦、可露希尔）与盟约激活人数独立，不在备战席触发叠层。
    s.bench.forEach((id) => {
      const op = byId.get(id);
      if (!op) return;
      const tier = op.tiers[1] || op.tiers[0];
      const coreNm = bondName(coreBondOf(op) || op.bonds[0]);
      const mine = [...allBondsOf(op)].map(bondName);
      (tier.stacks || []).forEach((st) => {
        const canBench = !!st.bench || st.trig === "获得时";
        if (!canBench) return;
        if (st.mode === "highest") {
          deferredHighest.push({ who: op.name, op, st, fromBench: true });
          return;
        }
        let targets = [];
        let forceInactive = false;
        let offLabel = "";
        if (st.mode === "covenant") {
          targets = (st.cvs && st.cvs.length ? st.cvs : [st.cv]).filter(Boolean);
        } else if (st.mode === "subAll") {
          targets = [...counts.keys()].filter((n) => {
            const b = bondByName.get(n);
            return b && b.type !== "SEASON" && activated(n);
          });
          if (!targets.length) {
            targets = [coreNm].filter(Boolean);
            forceInactive = true;
            offLabel = "需激活附加盟约";
          }
        } else if (st.mode === "all") {
          targets = st.needActive ? mine.filter(activated) : mine;
          if (!targets.length) {
            targets = mine.length ? mine : [coreNm].filter(Boolean);
            forceInactive = true;
          }
        } else {
          targets = [coreNm].filter(Boolean);
        }
        const invBoost = invOn && st.trig === "获得时";
        targets.forEach((t) => {
          const c = touch(t);
          const on = !forceInactive && (activated(t) || !st.needActive);
          c.layers.push({
            who: op.name,
            n: st.n,
            note: st.note || "",
            trig: st.trig,
            cap: st.cap,
            temp: !!st.temp,
            fromBench: true,
            invBoost,
            inactive: !on,
            offLabel: !on ? offLabel : "",
          });
          if (on) addLayerNum(c, st.n, st.trig, !!st.temp);
        });
      });
    });

    // 二阶段：结算「使当前已激活且层数最多的盟约 +N」
    // 此时其它来源已结算完毕，可以确定哪个盟约层数最高
    deferredHighest.forEach(({ who, op, st, fromBench }) => {
      const layerTotal = (nm) => {
        const c = cov.get(nm);
        if (!c) return 0;
        const base = counts.get(nm) || 0;
        const cap = c.converts.reduce((s, cv) => s + cv.n * (cv.perMember ? base : 1), 0);
        return c.permB + c.permR + c.once + Math.min(c.tempB + c.tempR, cap);
      };
      let best = null;
      let bestN = -1;
      counts.forEach((_c, nm) => {
        if (!activated(nm)) return;
        const v = layerTotal(nm);
        if (v > bestN) {
          bestN = v;
          best = nm;
        }
      });
      if (!best) {
        // 没有任何已激活的盟约：规则不生效，挂到该干员的核心/首个盟约上做红字提示
        const nm = bondName(coreBondOf(op) || op?.bonds?.[0] || "");
        if (!nm) return;
        const c = touch(nm);
        c.layers.push({ who, n: st.n, trig: st.trig, cap: st.cap, highest: true, fromBench: !!fromBench, inactive: true });
        return;
      }
      const c = touch(best);
      c.layers.push({
        who,
        n: st.n,
        trig: st.trig,
        cap: st.cap,
        highest: true,
        target: best,
        fromBench: !!fromBench,
        inactive: false,
      });
      addLayerNum(c, st.n, st.trig, !!st.temp);
    });

    // 出战阵容槽
    const slots = [];
    for (let i = 0; i < SIM_MAX; i++) {
      const id = s.picks[i];
      const op = id ? byId.get(id) : null;
      if (op) {
        const cores = coreBondsOf(op).map(bondName);
        slots.push(`<button class="simslot ${s.active === id ? "is-active" : ""}" data-simslot="${id}" type="button" title="${esc(
          op.name
        )}">
          ${rankBadge(op.rank)}
          <img src="assets/img/ops/${esc(op.id)}.webp" alt="${esc(op.name)}">
          <span>${esc(op.name)}</span>
          <i class="simslot__mv" data-simmove="bench" data-opid="${id}" title="移至备战席">↓</i>
          <i class="simslot__x" data-simremove="${id}" data-zone="picks" title="移出阵容">×</i>
          ${cores.length ? `<em>${esc(cores.join(" / "))}</em>` : ""}
        </button>`);
      } else {
        slots.push(`<button class="simslot simslot--empty" data-simtarget="picks" type="button" title="点击切换到添加到出战阵容"><span>空位</span></button>`);
      }
    }

    // 备战席槽（9 格，无装备）
    const benchSlots = [];
    for (let i = 0; i < BENCH_MAX; i++) {
      const id = s.bench[i];
      const op = id ? byId.get(id) : null;
      if (op) {
        const allTags = [...allBondsOf(op)]
          .filter((b) => bondMap.get(b)?.activeType === "ALL")
          .map(bondName);
        benchSlots.push(`<div class="simslot simslot--bench" title="${esc(op.name)}">
          ${rankBadge(op.rank)}
          <img src="assets/img/ops/${esc(op.id)}.webp" alt="${esc(op.name)}">
          <span>${esc(op.name)}</span>
          <i class="simslot__mv" data-simmove="picks" data-opid="${id}" title="移至出战阵容">↑</i>
          <i class="simslot__x" data-simremove="${id}" data-zone="bench" title="移出备战席">×</i>
          ${allTags.length ? `<em>${esc(allTags.join(" / "))}</em>` : ""}
        </div>`);
      } else {
        benchSlots.push(`<button class="simslot simslot--empty" data-simtarget="bench" type="button" title="点击切换到添加到备战席"><span>备战</span></button>`);
      }
    }

    // 装备槽（仅出战干员）
    const activeOp = s.active ? byId.get(s.active) : null;
    let equipHTML = "";
    if (activeOp) {
      const [a, b] = simEquipOf(s.active);
      const slot = (eid, idx) => {
        const e = eid ? eqById.get(eid) : null;
        return `<button class="simeq ${e ? "is-on" : ""}" data-eqslot="${idx}" type="button">
          <span class="simeq__icon">${
            e
              ? `<img src="assets/img/equip/${esc(e.id)}.png" alt="">`
              : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'
          }</span>
          <span class="simeq__name">${e ? esc(e.name) : "点击选择装备"}</span>
          ${e ? rankBadge(e.level) : ""}
        </button>`;
      };
      equipHTML = `<div class="simequip">
        <div class="simequip__head">为 <b>${esc(activeOp.name)}</b> 装载装备 <em>（变形同构体放任一槽位均可，需与另一件带盟约的装备搭配）</em></div>
        <div class="simequip__slots">${slot(a, 0)}${slot(b, 1)}</div>
      </div>`;
    }

    // 盟约面板
    const names = [...cov.keys()].sort((x, y) => {
      const ax = activated(x) ? 1 : 0;
      const ay = activated(y) ? 1 : 0;
      return ay - ax || (counts.get(y) || 0) - (counts.get(x) || 0) || x.localeCompare(y, "zh-Hans-CN");
    });
    const covRows = names
      .map((name) => {
        const c = cov.get(name);
        const on = activated(name);
        const baseCount = counts.get(name) || 0;
        const bCnt = benchCounts.get(name) || 0;
        const convCap = c.converts.reduce((s, cv) => s + cv.n * (cv.perMember ? baseCount : 1), 0);
        const temp = c.tempB + c.tempR;
        const converted = Math.min(temp, convCap);
        const total = c.permB + c.permR + c.once + converted;
        const rows =
          c.layers
            .map(
              (l) => `<li class="${l.inactive ? "is-off" : ""}">
              <b>${esc(l.who)}</b>
              <span>${esc(l.trig || "生效")}</span>
              <em>${l.note ? esc(l.note) : `+${l.n}`}</em>
              ${l.note ? '<i class="simtag simtag--note">动态</i>' : ""}
              ${l.fromBench ? '<i class="simtag simtag--bench">备战席</i>' : ""}
              ${l.benchMul ? `<i class="simtag simtag--bench">×${l.benchMul} 备战</i>` : ""}
              ${l.invBoost ? '<i class="simtag simtag--inv">可能受投资人影响</i>' : ""}
              ${l.skill ? '<i class="simtag simtag--skill">技能×1</i>' : ""}
              ${l.cap ? `<i class="simtag">上限 ${l.cap}</i>` : ""}
              ${l.temp ? '<i class="simtag simtag--temp">临时</i>' : ""}
              ${l.eq ? `<i class="simtag simtag--eq">${esc(l.eq)}</i>` : ""}
              ${l.highest ? `<i class="simtag simtag--high">层数最多${l.target ? ` → ${esc(l.target)}` : ""}</i>` : ""}
              ${l.inactive ? `<i class="simtag simtag--off">${esc(l.offLabel || "未激活")}</i>` : ""}
            </li>`
            )
            .join("") +
          c.converts
            .map((cv) => {
              const amt = cv.n * (cv.perMember ? baseCount : 1);
              return `<li class="is-conv ${cv.inactive ? "is-off" : ""}">
              <b>${esc(cv.who)}</b>
              <span>${esc(cv.trig || "休整期")} · 转化为固定</span>
              <em>可转化 ${amt}</em>
              <i class="simtag simtag--conv">转化</i>
              ${cv.perMember ? `<i class="simtag">×${baseCount} 人</i>` : ""}
            </li>`;
            })
            .join("");
        const split = `战斗 ${c.permB} · 整备 ${c.permR}${c.once ? ` · 单次 ${c.once}` : ""}${
          temp ? ` · 临时 ${temp} → 转化 ${converted}` : ""
        }`;
        const countExtra = [
          maniOn && bondByName.get(name)?.type === "SEASON" ? "调和 +1" : "",
          bCnt ? `含备战 ${bCnt}` : "",
          name === "独行" && baseCount >= 2 ? "≥2人失效" : "",
        ]
          .filter(Boolean)
          .join("，");
        return `<div class="covrow ${on ? "" : "is-off"}">
          <div class="covrow__head">
            <span class="covrow__name" data-cov="${esc(name)}">${esc(name)}</span>
            <span class="covrow__count">${effCount(name)} 人${countExtra ? `（${countExtra}）` : ""}</span>
            <i class="simtag ${on ? "simtag--on" : "simtag--off"}">${on ? "已激活" : "未激活"}</i>
            <span class="covrow__sum">≈ ${total} 层</span>
          </div>
          <div class="covrow__split">${split}</div>
          <ul class="covrow__layers">${rows || '<li class="is-empty">暂无叠层来源</li>'}</ul>
        </div>`;
      })
      .join("");

    // 可选干员（排除已在出战阵容或备战席的干员）
    const picked = new Set([...s.picks, ...s.bench]);
    const rankOptions = [...new Set(ops.map((o) => o.rank))].sort((a, b) => a - b).map((r) => ({ value: r, label: `${r} 阶` }));
    const coreOptions = season.bonds.filter((b) => b.type === "SEASON").map((b) => ({ value: b.id, label: b.name }));
    const subOptions = season.bonds
      .filter((b) => b.type !== "SEASON" && !HIDDEN_BONDS.has(b.id) && !HIDDEN_BONDS.has(b.name))
      .map((b) => ({ value: b.id, label: b.name }));

    const qLower = state.q.toLowerCase();
    const list = ops
      .filter((op) => simOpAvailable(op) && !picked.has(op.id))
      .filter((op) => !s.rank || op.rank === Number(s.rank))
      .filter((op) => !s.core || allBondsOf(op).has(s.core))
      .filter((op) => !s.sub || allBondsOf(op).has(s.sub))
      .filter((op) => !qLower || op.name.toLowerCase().includes(qLower));

    const pickHtml = list
      .map(
        (op) => `<button class="simpick" data-simpick="${op.id}" type="button" title="${esc(op.name)}">
          ${rankBadge(op.rank)}
          <img src="assets/img/ops/${esc(op.id)}.webp" alt="" loading="lazy">
          <span>${esc(op.name)}</span>
        </button>`
      )
      .join("");

    $("#resultCount").innerHTML = `<b>${s.picks.length}</b> / ${SIM_MAX} 出战 · <b>${s.bench.length}</b> / ${BENCH_MAX} 备战`;
    $("#listFoot").hidden = true;
    $("#searchInput").placeholder = "搜索干员名…";

    $("#opList").innerHTML = `<div class="sim">
      <div class="sim__main">
        <section class="sim__lineup ${s.target === "picks" ? "is-target" : ""}">
          <div class="sim__head">
            <h2>出战阵容</h2>
            <button class="simtarget ${s.target === "picks" ? "is-on" : ""}" data-simtarget="picks" type="button">${
              s.target === "picks" ? "● 当前添加到出战" : "添加到出战"
            }</button>
            <span>点击头像装装备，↓ 移至备战席，× 移除（${s.picks.length}/${SIM_MAX}）</span>
          </div>
          <div class="sim__slots">${slots.join("")}</div>
          ${equipHTML}
        </section>
        <section class="sim__bench ${s.target === "bench" ? "is-target" : ""}">
          <div class="sim__head">
            <h2>备战席</h2>
            <button class="simtarget ${s.target === "bench" ? "is-on" : ""}" data-simtarget="bench" type="button">${
              s.target === "bench" ? "● 当前添加到备战席" : "添加到备战席"
            }</button>
            <span>投资人 / 奇迹 / 远见场下计人数；夏栎 / 星源 / 复奏 / 镜匠及获得时场下生效（${s.bench.length}/${BENCH_MAX}）</span>
          </div>
          <div class="sim__slots">${benchSlots.join("")}</div>
        </section>
        <section class="sim__picker">
          <div class="sim__head"><h3>可选干员</h3><span>点击加入<b>${
            s.target === "bench" ? "备战席" : "出战阵容"
          }</b> · ${list.length} 名可选</span></div>
          <div class="sim__filters">
            ${simSelect("rank", s.rank, rankOptions, "等级")}
            ${simSelect("core", s.core, coreOptions, "核心盟约")}
            ${simSelect("sub", s.sub, subOptions, "附加盟约")}
          </div>
          <div class="sim__grid">${pickHtml || '<div class="sim__empty">没有符合条件的干员</div>'}</div>
        </section>
      </div>
      <aside class="sim__panel">
        <div class="sim__head"><h2>盟约与叠层</h2><span>悬停盟约名查看效果</span></div>
        ${covRows || '<div class="sim__empty">先选择干员，这里会列出盟约人数与预计叠层</div>'}
      </aside>
    </div>`;

    $("#emptyState").hidden = true;
    $("#opList").hidden = false;
    renderActiveFilters();
    syncHash();
  }

  let equipPickSlot = 0;
  function renderEquipPicker(rank) {
    const s = sim();
    const curId = s.active ? simEquipOf(s.active)[equipPickSlot] : null;
    const eqs = (season.equipment || []).filter((e) => !rank || e.level === Number(rank));
    return `<div class="mop__section" style="padding-top:0">
      <h4>选择装备 · 槽位 ${equipPickSlot + 1}</h4>
      <div class="sim__filters" style="margin-bottom:12px">
        <label class="simsel"><span>等级</span>
          <select data-eqrank>
            <option value="">全部</option>
            ${[1, 2, 3, 4, 5, 6]
              .map((r) => `<option value="${r}" ${String(r) === String(rank) ? "selected" : ""}>${ROMAN[r]} 阶</option>`)
              .join("")}
          </select>
        </label>
        ${curId ? '<button class="eqpick__clear" data-cleareq type="button">卸下当前装备</button>' : ""}
      </div>
      <div class="eqpick">${eqs
        .map(
          (e) => `<button class="eqpick__item" data-pickeq="${e.id}" type="button">
            <img src="assets/img/equip/${esc(e.id)}.png" alt="" loading="lazy">
            <span>${esc(e.name)}</span>
            ${rankBadge(e.level)}
          </button>`
        )
        .join("")}</div>
    </div>`;
  }

  let equipRankFilter = "";
  function openEquipPicker(slot) {
    const s = sim();
    if (!s.active) return;
    equipPickSlot = slot;
    equipRankFilter = "";
    lastFocus = document.activeElement;
    $("#modalBody").innerHTML = renderEquipPicker(equipRankFilter);
    $("#modal").hidden = false;
    lockScroll();
    setTimeout(() => $("#modal .modal__panel")?.focus({ preventScroll: true }), 30);
  }

  function onEquipRankChange(value) {
    equipRankFilter = value;
    $("#modalBody").innerHTML = renderEquipPicker(equipRankFilter);
  }

  /* ---------- 事件 ---------- */
  /* ---------- 事件 ---------- */
  function bindUI() {
    // 筛选 chip
    $("#filterPanel").addEventListener("click", (e) => {
      const chip = e.target.closest(".chip");
      if (chip) {
        const group = chip.dataset.group;
        const value = chip.dataset.value;
        if (group === "sbond" || group === "seff") {
          const set = group === "sbond" ? state.sbonds : state.seff;
          if (value === "all") set.clear();
          else if (set.has(value)) set.delete(value);
          else set.add(value);
          renderFilters();
          renderList();
          return;
        }
        if (group === "mode") {
          state.mode = state.mode === "equip" ? "ops" : "equip";
          if (state.mode === "equip") state.traits.clear();
          renderFilters();
          renderList();
          return;
        }
        // 模拟器的「禁用盟约」chip 由下方专用监听器处理，此处必须提前退出，
        // 否则会把盟约 id 兜底塞进 state.traits，污染干员视图的筛选结果
        if (group === "simban") return;
        const target =
          group === "rank"
            ? state.ranks
            : group === "core"
              ? state.core
              : group === "sub"
                ? state.sub
                : group === "trait"
                  ? state.traits
                  : null;
        if (!target) return;
        if (value === "all") target.clear();
        else {
          const key = group === "rank" ? Number(value) : value;
          target.has(key) ? target.delete(key) : target.add(key);
        }
        renderFilters();
        renderList();
        return;
      }
    });

    // 已选条件标签：点击 × 取消对应筛选（含搜索词）
    $("#activeFilters").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-remove-group]");
      if (!btn) return;
      const g = btn.dataset.removeGroup;
      const v = btn.dataset.removeValue;
      if (g === "rank") state.ranks.delete(Number(v));
      else if (g === "core") state.core.delete(v);
      else if (g === "sub") state.sub.delete(v);
      else if (g === "trait") state.traits.delete(v);
      else if (g === "sbond") state.sbonds.delete(v);
      else if (g === "seff") state.seff.delete(v);
      else if (g === "mode") state.mode = "ops";
      else if (g === "q") {
        state.q = "";
        $("#searchInput").value = "";
      }
      renderFilters();
      renderList();
    });

    // 重置
    const reset = () => {
      if (state.view === "sim") {
        state.sim = {
          banned: new Set(),
          picks: [],
          bench: [],
          target: "picks",
          active: null,
          equip: {},
          rank: "",
          core: "",
          sub: "",
        };
        state.q = "";
        $("#searchInput").value = "";
        renderFilters();
        renderList();
        toast("已重置模拟器");
        return;
      }
      state.mode = "ops";
      state.sbonds.clear();
      state.seff.clear();
      state.ranks.clear();
      state.core.clear();
      state.sub.clear();
      state.traits.clear();
      state.q = "";
      $("#searchInput").value = "";
      renderFilters();
      renderList();
      toast("已清空筛选条件");
    };
    $("#resetBtn").addEventListener("click", reset);
    $("#emptyReset").addEventListener("click", reset);

    // 搜索
    const onSearch = debounce((v) => {
      state.q = v.trim();
      renderList();
    }, 140);
    $("#searchInput").addEventListener("input", (e) => onSearch(e.target.value));
    $("#searchInput").addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.target.value = "";
        state.q = "";
        renderList();
        e.target.blur();
      }
    });

    // 排序
    $("#sortSelect").value = state.sort;
    $("#sortSelect").addEventListener("change", (e) => {
      state.sort = e.target.value;
      savePrefs();
      renderList();
    });

    // 主题
    $("#themeBtn").addEventListener("click", () => {
      state.theme = state.theme === "dark" ? "light" : "dark";
      applyTheme();
      savePrefs();
    });

    $("#aboutBtn").addEventListener("click", openAbout);

    // 干员 / 策略 视图切换
    $$(".viewswitch__btn").forEach((btn) =>
      btn.addEventListener("click", () => {
        if (btn.dataset.view === state.view) return;
        state.q = "";
        $("#searchInput").value = "";
        state.sbonds.clear();
        state.seff.clear();
        applyView(btn.dataset.view);
        syncHash();
      })
    );

    // 模拟器：禁用盟约
    $("#filterPanel").addEventListener("click", (e) => {
      const chip = e.target.closest('[data-group="simban"]');
      if (!chip) return;
      const s = sim();
      const v = chip.dataset.value;
      if (s.banned.has(v)) s.banned.delete(v);
      else s.banned.add(v);
      renderFilters();
      renderList();
    });

    // 模拟器：选人 / 切换目标 / 上下场 / 装备槽 / 移除
    $("#opList").addEventListener("click", (e) => {
      const rm = e.target.closest("[data-simremove]");
      if (rm) {
        e.stopPropagation();
        simRemoveOp(rm.dataset.simremove, rm.dataset.zone || "picks");
        return;
      }
      const mv = e.target.closest("[data-simmove]");
      if (mv) {
        e.stopPropagation();
        simMoveOp(mv.dataset.opid, mv.dataset.simmove);
        return;
      }
      const tgt = e.target.closest("[data-simtarget]");
      if (tgt) {
        sim().target = tgt.dataset.simtarget === "bench" ? "bench" : "picks";
        renderSimulator();
        return;
      }
      const pick = e.target.closest("[data-simpick]");
      if (pick) {
        simAddOp(pick.dataset.simpick);
        return;
      }
      const slot = e.target.closest("[data-simslot]");
      if (slot) {
        sim().active = slot.dataset.simslot;
        renderSimulator();
        return;
      }
      const eqs = e.target.closest("[data-eqslot]");
      if (eqs) {
        openEquipPicker(Number(eqs.dataset.eqslot));
      }
    });

    // 模拟器：盟约悬浮说明
    document.addEventListener("mouseover", (e) => {
      const n = e.target.closest(".covrow__name");
      if (!n) return;
      clearTimeout(termHideTimer);
      showCovPop(n.dataset.cov, n);
    });
    document.addEventListener("mouseout", (e) => {
      const n = e.target.closest(".covrow__name");
      if (!n) return;
      const to = e.relatedTarget;
      if (to && to.closest && to.closest(".termpop")) return;
      termHideTimer = setTimeout(hideTermPop, 180);
    });

    // 模拟器：可选干员筛选
    $("#opList").addEventListener("change", (e) => {
      const sel = e.target.closest("[data-simfilter]");
      if (!sel) return;
      sim()[sel.dataset.simfilter] = sel.value;
      renderSimulator();
    });

    // 模拟器：装备等级筛选
    $("#modalBody").addEventListener("change", (e) => {
      const sel = e.target.closest("[data-eqrank]");
      if (!sel) return;
      onEquipRankChange(sel.value);
    });

    // 模拟器：装备选择 / 卸下
    $("#modalBody").addEventListener("click", (e) => {
      if (e.target.closest("[data-cleareq]")) {
        const s = sim();
        if (!s.active) return;
        simEquipOf(s.active)[equipPickSlot] = null;
        closeModal();
        renderSimulator();
        return;
      }
      const item = e.target.closest("[data-pickeq]");
      if (!item) return;
      const s = sim();
      if (!s.active) return;
      const arr = simEquipOf(s.active);
      arr[equipPickSlot] = item.dataset.pickeq;
      closeModal();
      renderSimulator();
    });


    // 卡片点击 / 键盘
    $("#opList").addEventListener("click", (e) => {
      if (e.target.closest(".term")) return; // 【词条】交给悬浮预览
      const eqCard = e.target.closest(".eq");
      if (eqCard) {
        const eq = (season.equipment || []).find((x) => x.id === eqCard.dataset.eq);
        if (eq) openEquipModal(eq);
        return;
      }
      const card = e.target.closest(".op");
      if (!card) return;
      const op = season.operators.find((o) => o.id === card.dataset.id);
      if (op) openModal(op);
    });
    $("#opList").addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const eqCard = e.target.closest(".eq");
      if (eqCard) {
        e.preventDefault();
        const eq = (season.equipment || []).find((x) => x.id === eqCard.dataset.eq);
        if (eq) openEquipModal(eq);
        return;
      }
      const card = e.target.closest(".op");
      if (!card) return;
      e.preventDefault();
      const op = season.operators.find((o) => o.id === card.dataset.id);
      if (op) openModal(op);
    });

    // 【词条】悬浮预览
    document.addEventListener("mouseover", (e) => {
      const t = e.target.closest(".term");
      if (!t) return;
      clearTimeout(termHideTimer);
      showTermPop(t.dataset.term, t);
    });
    document.addEventListener("mouseout", (e) => {
      const t = e.target.closest(".term");
      if (!t) return;
      const to = e.relatedTarget;
      if (to && to.closest && to.closest(".termpop")) return;
      termHideTimer = setTimeout(hideTermPop, 180);
    });
    document.addEventListener("focusin", (e) => {
      const t = e.target.closest(".term");
      if (t) showTermPop(t.dataset.term, t);
    });
    document.addEventListener("click", (e) => {
      const t = e.target.closest(".term");
      if (t) {
        e.preventDefault();
        e.stopPropagation();
        clearTimeout(termHideTimer);
        showTermPop(t.dataset.term, t);
        return;
      }
      if (!e.target.closest(".termpop")) hideTermPop();
    });

    // 弹窗关闭
    $("#modal").addEventListener("click", (e) => {
      if (e.target.closest("[data-close]")) closeModal();
    });

    // 移动端筛选抽屉
    $("#mobFilterBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      setDrawer($("#filterPanel").dataset.open !== "true");
    });
    $("#filterScrim")?.addEventListener("click", () => setDrawer(false));
    $("#closeFilterBtn")?.addEventListener("click", () => setDrawer(false));

    // 全局快捷键
    document.addEventListener("keydown", (e) => {
      const tag = (e.target.tagName || "").toLowerCase();
      const typing = tag === "input" || tag === "textarea" || tag === "select";
      if (e.key === "Escape") {
        hideTermPop();
        closeModal();
        setDrawer(false);
      }
      if (e.key === "/" && !typing) {
        e.preventDefault();
        $("#searchInput").focus();
      }
    });

    // 视口变宽（回到桌面布局）时自动收起抽屉
    window.addEventListener("resize", () => {
      if (window.innerWidth > 1180 && $("#filterPanel").dataset.open === "true") setDrawer(false);
    });

    // 图片加载失败兜底
    document.addEventListener(
      "error",
      (e) => {
        const t = e.target;
        if (t && t.tagName === "IMG") {
          t.style.visibility = "hidden";
          const box = t.closest(".portrait, .mop__portrait");
          if (box) box.classList.add("portrait--empty");
        }
      },
      true
    );
  }

  /* ---------- 启动 ---------- */
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
