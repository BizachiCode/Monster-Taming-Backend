// src/modules/admin/panel/ui/widgets.ts
//
// Client widgets layered on window.Admin (runs after the core, ui/core.ts):
//   Admin.chart.line / bars / donut / spark  — hand-rolled inline SVG charts
//       (hairline grid, 2px lines, <=24px bars with 4px rounded caps and 2px
//       surface gaps, legend for >=2 series, crosshair/band tooltips,
//       keyboard arrows, empty states, re-render on resize + theme change).
//       Single y-axis only: two measures of different units go in two charts.
//   Admin.table      — client-side sortable + paginated table
//   Admin.pager      — pager bar for server-paginated lists
//   Admin.segmented  — segmented control (period selectors)
//   Admin.catalog    — game catalog (GET /admin/api/catalog: items, monsters, maps, quests, reward types)
//   Admin.pickItem   — searchable visual item grid (icon + name + rarity)
//   Admin.rewardEditor / Admin.rewardChips — reward list editor + read-only chips
//
// English by default, Portuguese via Admin.L(en, pt).
// NOTE: TS template string — no backticks / dollar-brace in the client code.

export const ADMIN_UI_WIDGETS_JS = /* js */ `
(function (A) {
  function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  function palette() { var out = []; for (var i = 1; i <= 8; i++) out.push(cssVar("--c" + i)); return out; }
  function num(v) { var x = Number(v); return Number.isFinite(x) ? x : 0; }
  var esc = A.esc, L = A.L;

  // ── tooltip ──
  var tipNode = null;
  function tipEl() {
    if (!tipNode) {
      tipNode = document.getElementById("tip");
      if (!tipNode) { tipNode = document.createElement("div"); tipNode.id = "tip"; document.body.appendChild(tipNode); }
      tipNode.setAttribute("role", "tooltip");
    }
    return tipNode;
  }
  function showTip(html, x, y) {
    var t = tipEl();
    t.innerHTML = html; t.hidden = false;
    var r = t.getBoundingClientRect();
    var px = x + 14, py = y + 14;
    if (px + r.width > window.innerWidth - 8) px = x - r.width - 14;
    if (py + r.height > window.innerHeight - 8) py = y - r.height - 14;
    t.style.left = Math.max(8, px) + "px"; t.style.top = Math.max(8, py) + "px";
  }
  function hideTip() { if (tipNode) tipNode.hidden = true; }
  function tipRow(color, name, value, cls) {
    return '<div class="tr' + (cls ? " " + cls : "") + '">' + (color ? '<span class="sw" style="background:' + color + '"></span>' : "") +
      "<span>" + esc(name) + '</span><span class="v">' + esc(value) + "</span></div>";
  }

  // ── registry: re-render on resize / theme ──
  var charts = new Set();
  var ro = typeof ResizeObserver === "function" ? new ResizeObserver(function (entries) {
    entries.forEach(function (en) {
      var el = en.target;
      var w = Math.round(en.contentRect.width);
      if (el.__w !== w && el.__chart) { el.__w = w; el.__chart(); }
    });
  }) : null;
  function register(el, fn) {
    if (!el) return;
    el.__chart = fn;
    if (!charts.has(el)) { charts.add(el); if (ro) ro.observe(el); }
    el.__w = Math.round(el.clientWidth);
    fn();
  }
  document.addEventListener("admin:theme", function () { charts.forEach(function (el) { if (el.isConnected && el.__chart) el.__chart(); }); });

  function niceScale(maxV, count, integer) {
    if (!(maxV > 0)) return { max: integer ? 4 : 1, step: integer ? 1 : 0.25 };
    var raw = maxV / Math.max(1, count);
    var mag = Math.pow(10, Math.floor(Math.log10(raw)));
    var norm = raw / mag;
    var step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
    if (integer && step < 1) step = 1;
    return { max: Math.ceil(maxV / step - 1e-9) * step, step: step };
  }
  function textW(s) { return String(s).length * 6.3; }
  function emptyHtml(h, text) {
    return '<div class="chart-empty" style="height:' + h + 'px">' + A.svg("insights", 22) + "<span>" + esc(text || L("No data in the period", "Sem dados no período")) + "</span></div>";
  }
  function legendHtml(series, pal, kind) {
    if (series.length < 2) return "";
    return '<div class="legend">' + series.map(function (s, i) {
      return '<span class="k"><span class="' + (kind === "line" ? "ln" : "sw") + '" style="background:' + (s.color || pal[i % 8]) + '"></span>' + esc(s.name) + "</span>";
    }).join("") + "</div>";
  }
  function xLabelStep(n, plotW) { return Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 64)))); }

  // ── line / area ──
  function drawLine(el, cfg) {
    var labels = cfg.labels || [];
    var series = (cfg.series || []).filter(Boolean);
    var H = cfg.height || 240;
    var pal = palette();
    var any = series.some(function (s) { return (s.values || []).some(function (v) { return num(v) !== 0; }); });
    if (!labels.length || !any) { el.innerHTML = emptyHtml(H, cfg.emptyText); return; }
    var yFmt = cfg.yFmt || A.fmtCompact;
    var xFmt = cfg.xFmt || function (l) { return A.fmtDay(l); };
    var tFmt = cfg.tipTitle || function (l) { return A.fmtDay(l, true); };
    var vFmt = cfg.valueFmt || (cfg.yFmt ? cfg.yFmt : A.fmtInt);
    var maxV = 0;
    series.forEach(function (s) { (s.values || []).forEach(function (v) { maxV = Math.max(maxV, num(v)); }); });
    var sc = niceScale(maxV, 4, cfg.integer !== false && !cfg.yFmt);
    var ticks = []; for (var t = 0; t <= sc.max + 1e-9; t += sc.step) ticks.push(t);
    var legend = legendHtml(series, pal, "line");
    var W = Math.max(260, el.clientWidth || 600);
    var mL = Math.max(28, Math.max.apply(null, ticks.map(function (v) { return textW(yFmt(v)); })) + 12);
    var single = series.length === 1;
    var lastVals = series.map(function (s) { return num((s.values || [])[labels.length - 1]); });
    var mR = single ? Math.max(16, textW(vFmt(lastVals[0])) + 14) : 14;
    var mT = 10, mB = 24;
    var plotH = H - (legend ? 28 : 0);
    var pw = W - mL - mR, ph = plotH - mT - mB;
    var nPts = labels.length;
    function x(i) { return mL + (nPts === 1 ? pw / 2 : (i * pw) / (nPts - 1)); }
    function y(v) { return mT + ph - (num(v) / sc.max) * ph; }
    var grid = cssVar("--grid"), axis = cssVar("--axis"), surf = cssVar("--surface");
    var p = [];
    p.push('<svg width="' + W + '" height="' + plotH + '" viewBox="0 0 ' + W + " " + plotH + '" role="img" aria-label="' + esc(cfg.ariaLabel || series.map(function (s) { return s.name; }).join(", ")) + '">');
    ticks.forEach(function (v, i) {
      var yy = Math.round(y(v)) + 0.5;
      p.push('<line x1="' + mL + '" x2="' + (W - mR) + '" y1="' + yy + '" y2="' + yy + '" stroke="' + (i === 0 ? axis : grid) + '" stroke-width="1"/>');
      p.push('<text x="' + (mL - 8) + '" y="' + (yy + 3.5) + '" text-anchor="end">' + esc(yFmt(v)) + "</text>");
    });
    var stepX = xLabelStep(nPts, pw);
    for (var i = 0; i < nPts; i += stepX) {
      p.push('<text x="' + x(i) + '" y="' + (plotH - 6) + '" text-anchor="middle">' + esc(xFmt(labels[i])) + "</text>");
    }
    series.forEach(function (s, si) {
      var c = s.color || pal[si % 8];
      var pts = labels.map(function (_, i) { return x(i).toFixed(1) + "," + y((s.values || [])[i]).toFixed(1); });
      if (cfg.area !== false) {
        p.push('<path d="M' + x(0).toFixed(1) + "," + y(0).toFixed(1) + " L" + pts.join(" L") + " L" + x(nPts - 1).toFixed(1) + "," + y(0).toFixed(1) + ' Z" fill="' + c + '" fill-opacity="' + (single ? 0.1 : 0.05) + '" stroke="none"/>');
      }
      p.push('<path d="M' + pts.join(" L") + '" fill="none" stroke="' + c + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>');
      var lx = x(nPts - 1), ly = y((s.values || [])[nPts - 1]);
      p.push('<circle cx="' + lx + '" cy="' + ly + '" r="4" fill="' + c + '" stroke="' + surf + '" stroke-width="2"/>');
      if (single) p.push('<text class="lbl-strong" x="' + (lx + 8) + '" y="' + (ly + 4) + '">' + esc(vFmt(lastVals[0])) + "</text>");
    });
    p.push('<line class="xh" x1="0" x2="0" y1="' + mT + '" y2="' + (mT + ph) + '" stroke="' + axis + '" stroke-width="1" visibility="hidden"/>');
    series.forEach(function (s, si) {
      p.push('<circle class="hd" data-s="' + si + '" r="4" fill="' + (s.color || pal[si % 8]) + '" stroke="' + surf + '" stroke-width="2" visibility="hidden"/>');
    });
    p.push('<rect class="hit" x="' + mL + '" y="' + mT + '" width="' + Math.max(1, pw) + '" height="' + Math.max(1, ph) + '" fill="transparent" tabindex="0" aria-label="' + esc(L("Use the arrow keys to move between points", "Use as setas para navegar pelos pontos")) + '"/>');
    p.push("</svg>");
    el.innerHTML = legend + p.join("");
    var svgEl = el.querySelector("svg"), hit = el.querySelector(".hit"), xh = el.querySelector(".xh");
    var dots = el.querySelectorAll(".hd");
    var cur = -1;
    function show(i, cx, cy) {
      cur = Math.max(0, Math.min(nPts - 1, i));
      var xx = x(cur);
      xh.setAttribute("x1", xx); xh.setAttribute("x2", xx); xh.setAttribute("visibility", "visible");
      dots.forEach(function (d) {
        var s = series[Number(d.dataset.s)];
        d.setAttribute("cx", xx); d.setAttribute("cy", y((s.values || [])[cur])); d.setAttribute("visibility", "visible");
      });
      var html = '<div class="tt">' + esc(tFmt(labels[cur])) + "</div>" + series.map(function (s, si) {
        return tipRow(s.color || pal[si % 8], s.name, vFmt((s.values || [])[cur]));
      }).join("");
      if (cx == null) { var r = svgEl.getBoundingClientRect(); cx = r.left + xx; cy = r.top + mT + 10; }
      showTip(html, cx, cy);
    }
    function hide() { xh.setAttribute("visibility", "hidden"); dots.forEach(function (d) { d.setAttribute("visibility", "hidden"); }); hideTip(); }
    hit.addEventListener("mousemove", function (ev) {
      var r = svgEl.getBoundingClientRect();
      var mx = (ev.clientX - r.left) * (W / r.width);
      show(nPts === 1 ? 0 : Math.round(((mx - mL) / pw) * (nPts - 1)), ev.clientX, ev.clientY);
    });
    hit.addEventListener("mouseleave", hide);
    hit.addEventListener("blur", hide);
    hit.addEventListener("focus", function () { show(nPts - 1); });
    hit.addEventListener("keydown", function (ev) {
      if (ev.key === "ArrowLeft") { ev.preventDefault(); show(cur - 1); }
      if (ev.key === "ArrowRight") { ev.preventDefault(); show(cur + 1); }
    });
  }

  // ── bars (single or stacked) ──
  function roundedTop(x, yTop, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h));
    var yb = yTop + h;
    return "M" + x + "," + yb + " L" + x + "," + (yTop + r) + " Q" + x + "," + yTop + " " + (x + r) + "," + yTop +
      " L" + (x + w - r) + "," + yTop + " Q" + (x + w) + "," + yTop + " " + (x + w) + "," + (yTop + r) + " L" + (x + w) + "," + yb + " Z";
  }
  function drawBars(el, cfg) {
    var labels = cfg.labels || [];
    var series = (cfg.series || []).filter(Boolean);
    var H = cfg.height || 240;
    var pal = palette();
    var n = labels.length;
    var totals = labels.map(function (_, i) { return series.reduce(function (a, s) { return a + Math.max(0, num((s.values || [])[i])); }, 0); });
    if (!n || !totals.some(function (v) { return v > 0; })) { el.innerHTML = emptyHtml(H, cfg.emptyText); return; }
    var yFmt = cfg.yFmt || A.fmtCompact;
    var xFmt = cfg.xFmt || function (l) { return A.fmtDay(l); };
    var tFmt = cfg.tipTitle || function (l) { return A.fmtDay(l, true); };
    var vFmt = cfg.valueFmt || (cfg.yFmt ? cfg.yFmt : A.fmtInt);
    var sc = niceScale(Math.max.apply(null, totals), 4, cfg.integer !== false && !cfg.yFmt);
    var ticks = []; for (var t = 0; t <= sc.max + 1e-9; t += sc.step) ticks.push(t);
    var legend = legendHtml(series, pal, "bar");
    var W = Math.max(260, el.clientWidth || 600);
    var mL = Math.max(28, Math.max.apply(null, ticks.map(function (v) { return textW(yFmt(v)); })) + 12);
    var mR = 10, mT = 10, mB = 24;
    var plotH = H - (legend ? 28 : 0);
    var pw = W - mL - mR, ph = plotH - mT - mB;
    var band = pw / n;
    var bw = Math.max(2, Math.min(24, band * 0.66));
    var gap = band - bw < 2 ? 0 : 2;
    function y(v) { return mT + ph - (v / sc.max) * ph; }
    var grid = cssVar("--grid"), axis = cssVar("--axis"), hl = cssVar("--surface-3");
    var p = [];
    p.push('<svg width="' + W + '" height="' + plotH + '" viewBox="0 0 ' + W + " " + plotH + '" role="img" aria-label="' + esc(cfg.ariaLabel || series.map(function (s) { return s.name; }).join(", ")) + '">');
    p.push('<rect class="band-hl" x="0" y="' + mT + '" width="' + band + '" height="' + ph + '" fill="' + hl + '" visibility="hidden"/>');
    ticks.forEach(function (v, i) {
      var yy = Math.round(y(v)) + 0.5;
      p.push('<line x1="' + mL + '" x2="' + (W - mR) + '" y1="' + yy + '" y2="' + yy + '" stroke="' + (i === 0 ? axis : grid) + '" stroke-width="1"/>');
      p.push('<text x="' + (mL - 8) + '" y="' + (yy + 3.5) + '" text-anchor="end">' + esc(yFmt(v)) + "</text>");
    });
    var stepX = xLabelStep(n, pw);
    for (var i = 0; i < n; i++) {
      var x0 = mL + i * band + (band - bw) / 2;
      var base = y(0);
      var segs = [];
      series.forEach(function (s, si) {
        var v = Math.max(0, num((s.values || [])[i]));
        if (v > 0) segs.push({ v: v, c: s.color || pal[si % 8] });
      });
      segs.forEach(function (sg, k) {
        var h = (sg.v / sc.max) * ph;
        var top = base - h;
        var isTop = k === segs.length - 1;
        var hh = Math.max(0.5, h - (isTop ? 0 : gap));
        if (isTop) p.push('<path d="' + roundedTop(x0, top, bw, hh, 4) + '" fill="' + sg.c + '"/>');
        else p.push('<rect x="' + x0 + '" y="' + (top + gap) + '" width="' + bw + '" height="' + hh + '" fill="' + sg.c + '"/>');
        base = top;
      });
      if (i % stepX === 0) p.push('<text x="' + (mL + i * band + band / 2) + '" y="' + (plotH - 6) + '" text-anchor="middle">' + esc(xFmt(labels[i])) + "</text>");
    }
    p.push('<rect class="hit" x="' + mL + '" y="' + mT + '" width="' + Math.max(1, pw) + '" height="' + Math.max(1, ph) + '" fill="transparent" tabindex="0" aria-label="' + esc(L("Use the arrow keys to move between columns", "Use as setas para navegar pelas colunas")) + '"/>');
    p.push("</svg>");
    el.innerHTML = legend + p.join("");
    var svgEl = el.querySelector("svg"), hit = el.querySelector(".hit"), bandHl = el.querySelector(".band-hl");
    var cur = -1;
    function show(i, cx, cy) {
      cur = Math.max(0, Math.min(n - 1, i));
      bandHl.setAttribute("x", mL + cur * band); bandHl.setAttribute("visibility", "visible");
      var rows = series.map(function (s, si) { return tipRow(s.color || pal[si % 8], s.name, vFmt((s.values || [])[cur])); });
      if (series.length > 1) rows.push(tipRow("", cfg.totalLabel || "Total", vFmt(totals[cur]), "tot"));
      if (cx == null) { var r = svgEl.getBoundingClientRect(); cx = r.left + mL + cur * band + band / 2; cy = r.top + mT + 10; }
      showTip('<div class="tt">' + esc(tFmt(labels[cur])) + "</div>" + rows.join(""), cx, cy);
    }
    function hide() { bandHl.setAttribute("visibility", "hidden"); hideTip(); }
    hit.addEventListener("mousemove", function (ev) {
      var r = svgEl.getBoundingClientRect();
      var mx = (ev.clientX - r.left) * (W / r.width);
      show(Math.floor((mx - mL) / band), ev.clientX, ev.clientY);
    });
    hit.addEventListener("mouseleave", hide);
    hit.addEventListener("blur", hide);
    hit.addEventListener("focus", function () { show(n - 1); });
    hit.addEventListener("keydown", function (ev) {
      if (ev.key === "ArrowLeft") { ev.preventDefault(); show(cur - 1); }
      if (ev.key === "ArrowRight") { ev.preventDefault(); show(cur + 1); }
    });
  }

  // ── donut (share of a whole; folds the tail into "Other") ──
  function arcPath(cx, cy, r0, r1, a0, a1) {
    var la = a1 - a0 > Math.PI ? 1 : 0;
    function pt(r, a) { return (cx + r * Math.cos(a)).toFixed(2) + "," + (cy + r * Math.sin(a)).toFixed(2); }
    return "M" + pt(r1, a0) + " A" + r1 + "," + r1 + " 0 " + la + " 1 " + pt(r1, a1) +
      " L" + pt(r0, a1) + " A" + r0 + "," + r0 + " 0 " + la + " 0 " + pt(r0, a0) + " Z";
  }
  function drawDonut(el, cfg) {
    var maxSlices = cfg.max || 6;
    var items = (cfg.items || []).filter(function (it) { return num(it.value) > 0; })
      .sort(function (a, b) { return num(b.value) - num(a.value); });
    var size = cfg.size || 180;
    if (!items.length) { el.innerHTML = emptyHtml(size, cfg.emptyText); return; }
    if (items.length > maxSlices) {
      var rest = items.slice(maxSlices - 1);
      items = items.slice(0, maxSlices - 1);
      items.push({ label: L("Other", "Outros"), value: rest.reduce(function (a, it) { return a + num(it.value); }, 0), other: rest.length });
    }
    var pal = palette();
    var total = items.reduce(function (a, it) { return a + num(it.value); }, 0);
    var vFmt = cfg.valueFmt || A.fmtInt;
    var cx = size / 2, cy = size / 2, r1 = size / 2 - 2, r0 = r1 * 0.64;
    var surf = cssVar("--surface");
    var a = -Math.PI / 2;
    var paths = items.map(function (it, i) {
      var c = it.color || (it.other ? cssVar("--text-3") : pal[i % 8]);
      it._c = c;
      var frac = num(it.value) / total;
      if (frac >= 0.9999) {
        return '<g data-i="' + i + '"><circle cx="' + cx + '" cy="' + cy + '" r="' + ((r0 + r1) / 2) + '" fill="none" stroke="' + c + '" stroke-width="' + (r1 - r0) + '"/></g>';
      }
      var a1 = a + frac * Math.PI * 2;
      var d = arcPath(cx, cy, r0, r1, a, a1);
      a = a1;
      return '<path data-i="' + i + '" d="' + d + '" fill="' + c + '" stroke="' + surf + '" stroke-width="2"/>';
    });
    var centerV = cfg.centerValue != null ? cfg.centerValue : vFmt(total);
    var svgHtml = '<svg width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + " " + size + '" role="img" aria-label="' + esc(cfg.ariaLabel || L("Distribution", "Distribuição")) + '">' +
      paths.join("") +
      '<text class="lbl-strong" x="' + cx + '" y="' + (cy + 2) + '" text-anchor="middle" style="font-size:18px">' + esc(centerV) + "</text>" +
      '<text x="' + cx + '" y="' + (cy + 19) + '" text-anchor="middle">' + esc(cfg.centerLabel || "total") + "</text></svg>";
    var legend = '<div class="donut-legend">' + items.map(function (it, i) {
      return '<div class="k" data-i="' + i + '"><span class="sw" style="background:' + it._c + '"></span>' +
        (cfg.iconFor && !it.other ? cfg.iconFor(it) : "<span></span>") +
        '<span class="nm" title="' + esc(it.label) + '">' + esc(it.label) + (it.other ? ' <span class="dim">(' + it.other + ")</span>" : "") + "</span>" +
        '<span class="v">' + esc(vFmt(it.value)) + '</span><span class="p">' + A.fmtRatioPct(num(it.value) / total, 0) + "</span></div>";
    }).join("") + "</div>";
    el.innerHTML = '<div class="donut-wrap">' + svgHtml + legend + "</div>";
    function focus(i, ev) {
      el.querySelectorAll("svg [data-i]").forEach(function (s) { s.style.opacity = i < 0 || Number(s.getAttribute("data-i")) === i ? "1" : ".35"; });
      if (i < 0) { hideTip(); return; }
      var it = items[i];
      if (ev) showTip('<div class="tt">' + esc(it.label) + "</div>" + tipRow(it._c, vFmt(it.value), A.fmtRatioPct(num(it.value) / total, 1)), ev.clientX, ev.clientY);
    }
    el.querySelectorAll("[data-i]").forEach(function (node) {
      node.addEventListener("mousemove", function (ev) { focus(Number(node.getAttribute("data-i")), ev); });
      node.addEventListener("mouseleave", function () { focus(-1); });
    });
  }

  // ── sparkline (string; for KPI tiles) ──
  function spark(values, opts) {
    var o = opts || {};
    var w = o.w || 88, h = o.h || 26;
    var vals = (values || []).map(num);
    if (vals.length < 2 || !vals.some(function (v) { return v !== 0; })) return "";
    var max = Math.max.apply(null, vals), min = Math.min(0, Math.min.apply(null, vals));
    var rng = max - min || 1;
    var pts = vals.map(function (v, i) { return ((i * (w - 4)) / (vals.length - 1) + 2).toFixed(1) + "," + (h - 3 - ((v - min) / rng) * (h - 6)).toFixed(1); });
    var last = pts[pts.length - 1].split(",");
    return '<svg class="k-spark" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + " " + h + '" aria-hidden="true">' +
      '<path d="M2,' + (h - 3) + " L" + pts.join(" L") + " L" + (w - 2) + "," + (h - 3) + ' Z" fill="currentColor" fill-opacity=".1"/>' +
      '<path d="M' + pts.join(" L") + '" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>' +
      '<circle cx="' + last[0] + '" cy="' + last[1] + '" r="2.5" fill="currentColor"/></svg>';
  }

  A.chart = {
    line: function (el, cfg) { register(el, function () { drawLine(el, cfg); }); },
    bars: function (el, cfg) { register(el, function () { drawBars(el, cfg); }); },
    donut: function (el, cfg) { register(el, function () { drawDonut(el, cfg); }); },
    spark: spark,
    palette: palette,
    skeleton: function (el, h) { el.innerHTML = '<span class="sk" style="height:' + (h || 220) + 'px"></span>'; },
  };

  // ── segmented control ──
  A.segmented = function (el, cfg) {
    var value = cfg.value;
    function render() {
      el.className = "seg";
      el.setAttribute("role", "group");
      if (cfg.ariaLabel) el.setAttribute("aria-label", cfg.ariaLabel);
      el.innerHTML = cfg.options.map(function (o) {
        return '<button type="button" data-v="' + esc(o.value) + '" class="' + (String(o.value) === String(value) ? "on" : "") + '" aria-pressed="' + (String(o.value) === String(value)) + '">' + esc(o.label) + "</button>";
      }).join("");
      el.querySelectorAll("button").forEach(function (b) {
        b.addEventListener("click", function () {
          var opt = cfg.options.find(function (o) { return String(o.value) === b.dataset.v; });
          value = opt ? opt.value : b.dataset.v;
          render();
          if (cfg.onChange) cfg.onChange(value);
        });
      });
    }
    render();
    return { get: function () { return value; }, set: function (v) { value = v; render(); } };
  };

  // ── sortable + paginated table ──
  A.table = function (el, cfg) {
    var st = { rows: cfg.rows || [], page: 1, sortKey: cfg.sortKey || null, sortDir: cfg.sortDir || "desc" };
    var pageSize = cfg.pageSize || 0;
    function colVal(col, row) { return col.value ? col.value(row) : row[col.key]; }
    function sorted() {
      if (!st.sortKey) return st.rows.slice();
      var col = cfg.columns.find(function (c) { return c.key === st.sortKey; });
      if (!col) return st.rows.slice();
      var dir = st.sortDir === "asc" ? 1 : -1;
      return st.rows.slice().sort(function (a, b) {
        var va = colVal(col, a), vb = colVal(col, b);
        if (typeof va === "number" || typeof vb === "number") return (num(va) - num(vb)) * dir;
        return String(va == null ? "" : va).localeCompare(String(vb == null ? "" : vb)) * dir;
      });
    }
    function render() {
      var rows = sorted();
      var total = rows.length;
      var pages = pageSize ? Math.max(1, Math.ceil(total / pageSize)) : 1;
      if (st.page > pages) st.page = pages;
      var slice = pageSize ? rows.slice((st.page - 1) * pageSize, st.page * pageSize) : rows;
      var head = cfg.columns.map(function (c) {
        var cls = c.align === "r" ? ' class="r"' : c.align === "c" ? ' class="c"' : "";
        var sortAttr = st.sortKey === c.key ? ' aria-sort="' + (st.sortDir === "asc" ? "ascending" : "descending") + '"' : "";
        var w = c.width ? ' style="width:' + c.width + '"' : "";
        if (c.sort === false || !c.key) return "<th" + cls + w + ">" + esc(c.label || "") + "</th>";
        var arr = st.sortKey === c.key ? (st.sortDir === "asc" ? "▲" : "▼") : "↕";
        return "<th" + cls + sortAttr + w + '><button type="button" class="sort" data-k="' + esc(c.key) + '">' + esc(c.label) + '<span class="arr">' + arr + "</span></button></th>";
      }).join("");
      var body = slice.length ? slice.map(function (r, i) {
        var attrs = cfg.rowAttrs ? cfg.rowAttrs(r) : "";
        return "<tr" + (cfg.onRow ? ' class="click"' : "") + ' data-ri="' + i + '" ' + attrs + ">" + cfg.columns.map(function (c) {
          var cls = c.align === "r" ? ' class="r num"' : c.align === "c" ? ' class="c"' : "";
          var v = c.render ? c.render(r) : esc(colVal(c, r));
          return "<td" + cls + ">" + (v == null ? "" : v) + "</td>";
        }).join("") + "</tr>";
      }).join("") : '<tr><td class="empty" colspan="' + cfg.columns.length + '">' + (cfg.emptyHtml || esc(cfg.empty || L("Nothing to show.", "Nada para mostrar."))) + "</td></tr>";
      var totalsRow = cfg.totals && slice.length ? '<tr class="totals">' + cfg.columns.map(function (c) {
        var cls = c.align === "r" ? ' class="r num"' : "";
        var v = cfg.totals[c.key];
        return "<td" + cls + ">" + (v == null ? "" : v) + "</td>";
      }).join("") + "</tr>" : "";
      var pager = pageSize && total > pageSize
        ? '<div class="pager"><span>' + A.fmtInt((st.page - 1) * pageSize + 1) + "–" + A.fmtInt(Math.min(total, st.page * pageSize)) + esc(L(" of ", " de ")) + A.fmtInt(total) +
          '</span><span class="row"><button type="button" class="btn sm" data-pg="-1"' + (st.page <= 1 ? " disabled" : "") + ">" + A.svg("chevronLeft", 14) + " " + esc(L("Previous", "Anterior")) + "</button>" +
          '<button type="button" class="btn sm" data-pg="1"' + (st.page >= pages ? " disabled" : "") + ">" + esc(L("Next", "Próxima")) + " " + A.svg("chevronRight", 14) + "</button></span></div>"
        : "";
      el.innerHTML = '<div class="tbl-wrap"><table class="tbl"><thead><tr>' + head + "</tr></thead><tbody>" + totalsRow + body + "</tbody></table></div>" + pager;
      el.querySelectorAll("button.sort").forEach(function (b) {
        b.addEventListener("click", function () {
          var k = b.dataset.k;
          if (st.sortKey === k) st.sortDir = st.sortDir === "asc" ? "desc" : "asc";
          else { st.sortKey = k; st.sortDir = "desc"; }
          render();
        });
      });
      el.querySelectorAll("[data-pg]").forEach(function (b) {
        b.addEventListener("click", function () { st.page += Number(b.dataset.pg); render(); });
      });
      if (cfg.onRow) {
        el.querySelectorAll("tbody tr[data-ri]").forEach(function (tr) {
          tr.addEventListener("click", function (ev) {
            if (ev.target.closest("a, button, input, select")) return;
            cfg.onRow(slice[Number(tr.dataset.ri)], tr);
          });
        });
      }
      if (cfg.afterRender) cfg.afterRender(el, slice);
    }
    render();
    return {
      update: function (rows, keepPage) { st.rows = rows || []; if (!keepPage) st.page = 1; render(); },
      setTotals: function (t) { cfg.totals = t; render(); },
      rows: function () { return st.rows; },
    };
  };

  // ── pager for server-side pagination ──
  A.pager = function (el, cfg) {
    var pages = Math.max(1, Math.ceil(num(cfg.total) / Math.max(1, cfg.pageSize)));
    var page = Math.min(Math.max(1, cfg.page), pages);
    if (num(cfg.total) <= cfg.pageSize) { el.innerHTML = cfg.total > 0 ? '<div class="pager"><span>' + A.fmtInt(cfg.total) + esc(L(" in total", " no total")) + "</span></div>" : ""; return; }
    el.innerHTML = '<div class="pager"><span>' + esc(L("Page ", "Página ")) + page + esc(L(" of ", " de ")) + pages + " · " + A.fmtInt(cfg.total) + esc(L(" in total", " no total")) + '</span><span class="row">' +
      '<button type="button" class="btn sm" data-p="' + (page - 1) + '"' + (page <= 1 ? " disabled" : "") + ">" + A.svg("chevronLeft", 14) + " " + esc(L("Previous", "Anterior")) + "</button>" +
      '<button type="button" class="btn sm" data-p="' + (page + 1) + '"' + (page >= pages ? " disabled" : "") + ">" + esc(L("Next", "Próxima")) + " " + A.svg("chevronRight", 14) + "</button></span></div>";
    el.querySelectorAll("[data-p]").forEach(function (b) { b.addEventListener("click", function () { cfg.onPage(Number(b.dataset.p)); }); });
  };

  // ── game catalog ──
  // GET /admin/api/catalog: the exported game data (items, monsters, maps, quests) plus the reward types an operator
  // can hand out. Every entry is also registered in the icon manifest (name + rarity, art when the Unity export has
  // it), so A.itemName / A.icon / chips show real names even without exported art.
  var CAT_KEYS = ["item", "monster", "map", "quest"];
  function normList(arr, cat) {
    var out = [];
    (Array.isArray(arr) ? arr : []).forEach(function (o) {
      var id = typeof o === "string" || typeof o === "number" ? String(o) : o && o.id != null ? String(o.id) : "";
      if (!id) return;
      var name = typeof o === "object" ? (o.name || o.label) : null;
      out.push({
        id: id,
        name: A.itemName(cat, id, name || id),
        rarity: (typeof o === "object" && o.rarity) || A.itemRarity(cat, id),
        sub: typeof o === "object" && o.sub ? o.sub : "",
        category: cat,
      });
    });
    return out;
  }
  function registerNames(cat, arr) {
    var man = A.manifest && A.manifest();
    if (!man || !man.categories || !Array.isArray(arr)) return;
    var c = man.categories[cat] || (man.categories[cat] = {});
    arr.forEach(function (o) {
      if (!o || o.id == null) return;
      var id = String(o.id), e = c[id];
      if (!e) c[id] = { file: null, name: o.name || id, rarity: o.rarity || "" };
      else { if (!e.name && o.name) e.name = o.name; if (!e.rarity && o.rarity) e.rarity = o.rarity; }
    });
  }
  // Panel labels for the server's reward types.
  var TYPE_LABEL = { Gold: L("Gold", "Ouro"), Item: L("Item", "Item") };
  var catalogP = null;
  A.catalog = function (force) {
    if (catalogP && !force) return catalogP;
    catalogP = Promise.all([A.api("/admin/api/catalog"), A.iconsReady]).then(function (res) {
      var c = res[0] || {};
      CAT_KEYS.forEach(function (k) { registerNames(k, c[k + "s"]); });
      var lists = {};
      CAT_KEYS.forEach(function (k) { lists[k] = normList(c[k + "s"], k); });
      var types = (c.rewardTypes || []).map(function (t) {
        return { rewardType: String(t.rewardType), label: TYPE_LABEL[t.rewardType] || t.label || t.rewardType, idCategory: t.idCategory || null, needsId: t.needsId !== false && !!t.idCategory };
      });
      return { raw: c, types: types, lists: lists, limits: c.limits || {} };
    }).catch(function (e) {
      catalogP = null;
      // Fallback: manifest-only lists, no reward types.
      var lists = {};
      CAT_KEYS.forEach(function (k) { lists[k] = A.items(k); });
      return { raw: null, types: [], lists: lists, limits: {}, error: e && e.message };
    });
    return catalogP;
  };
  A.catalogList = function (cat, catalog) {
    var l = catalog && catalog.lists && catalog.lists[cat];
    return l && l.length ? l : A.items(cat);
  };
  // Reward type -> icon category (catalog idCategory first, then a heuristic).
  A.rewardCategory = function (rewardType, catalog) {
    var t = catalog && catalog.types ? catalog.types.find(function (x) { return x.rewardType === rewardType; }) : null;
    if (t && t.idCategory) return t.idCategory;
    var s = String(rewardType || "").toLowerCase();
    if (s === "gold") return null;
    for (var i = 0; i < CAT_KEYS.length; i++) if (s.indexOf(CAT_KEYS[i]) >= 0) return CAT_KEYS[i];
    return null;
  };
  A.rewardTypeLabel = function (rewardType, catalog) {
    var t = catalog && catalog.types ? catalog.types.find(function (x) { return x.rewardType === rewardType; }) : null;
    return t ? t.label : TYPE_LABEL[rewardType] || String(rewardType || "");
  };
  A.rewardChips = function (rewards, catalog) {
    return '<span class="chips">' + (rewards || []).map(function (r) {
      var cat = A.rewardCategory(r.rewardType || r.type, catalog);
      var id = r.itemId != null ? r.itemId : r.id;
      if (!cat || id == null || id === "") return '<span class="item-chip">' + A.svg("coins", 16) + "<span>" + esc(A.rewardTypeLabel(r.rewardType || r.type, catalog)) + "</span><b>×" + A.fmtInt(r.amount) + "</b></span>";
      return A.itemChip(cat, id, r.amount);
    }).join("") + "</span>";
  };

  // ── item picker (searchable visual grid) ──
  // cfg: { title, sections: [{ key, label, category, items: [{id,name,rarity,sub}] }], selected }
  // -> Promise<{ section, category, id, name } | null>
  A.pickItem = function (cfg) {
    return new Promise(function (resolve) {
      var sections = (cfg.sections || []).filter(function (s) { return s && (s.items || s.direct); });
      var active = 0;
      var result = null;
      var body = document.createElement("div");
      body.innerHTML =
        (sections.length > 1 ? '<div class="tabs" role="tablist"></div>' : "") +
        '<div class="row" style="margin-bottom:12px"><div class="searchbox" style="flex:1">' + A.svg("search", 15) +
        '<input class="in w100" type="search" placeholder="' + esc(L("Search by name or id…", "Buscar por nome ou id…")) + '" aria-label="' + esc(L("Search item", "Buscar item")) + '"></div><span class="dim pk-count" style="font-size:12px"></span></div>' +
        '<div class="tiles" role="listbox"></div>';
      var tabs = body.querySelector(".tabs"), grid = body.querySelector(".tiles"), input = body.querySelector("input"), count = body.querySelector(".pk-count");
      function renderTabs() {
        if (!tabs) return;
        tabs.innerHTML = sections.map(function (s, i) {
          return '<button type="button" role="tab" data-i="' + i + '" class="' + (i === active ? "on" : "") + '" aria-selected="' + (i === active) + '">' + esc(s.label) +
            (s.items ? ' <span class="count">' + s.items.length + "</span>" : "") + "</button>";
        }).join("");
        tabs.querySelectorAll("button").forEach(function (b) {
          b.addEventListener("click", function () { active = Number(b.dataset.i); renderTabs(); renderGrid(); input.focus(); });
        });
      }
      function renderGrid() {
        var s = sections[active];
        if (!s) { grid.innerHTML = ""; return; }
        if (s.direct) {
          grid.innerHTML = '<button type="button" class="tile" data-id="">' + '<span class="ico ico-ph" style="width:48px;height:48px">+</span><span class="nm">' + esc(s.label) + '</span><span class="sub">' + esc(L("no specific item", "sem item específico")) + "</span></button>";
          count.textContent = "";
        } else {
          var q = input.value.trim().toLowerCase();
          var list = (s.items || []).filter(function (it) { return !q || String(it.name).toLowerCase().indexOf(q) >= 0 || String(it.id).toLowerCase().indexOf(q) >= 0; });
          var shown = list.slice(0, 400);
          count.textContent = list.length + L(" items", " itens");
          grid.innerHTML = shown.length ? shown.map(function (it) {
            var rk = A.rarityKey(it.rarity);
            return '<button type="button" role="option" class="tile' + (rk ? " r-" + rk : "") + (cfg.selected === it.id ? " on" : "") + '" data-id="' + esc(it.id) + '" title="' + esc(it.name + " (" + it.id + ")" + (it.rarity ? " · " + it.rarity : "")) + '">' +
              A.icon(s.category, it.id, 52, { name: it.name, title: "" }) +
              '<span class="nm">' + esc(it.name) + '</span><span class="sub">' + esc(it.sub || it.rarity || it.id) + "</span></button>";
          }).join("") : '<div class="empty-state" style="grid-column:1/-1">' + A.svg("search", 22) + esc(L("No items found.", "Nenhum item encontrado.")) + "</div>";
        }
        grid.querySelectorAll(".tile").forEach(function (b) {
          b.addEventListener("click", function () {
            var it = (s.items || []).find(function (x) { return String(x.id) === b.dataset.id; });
            result = { section: s.key, category: s.category, id: s.direct ? null : b.dataset.id, name: it ? it.name : s.label };
            m.close();
          });
        });
      }
      var m = A.modal({ title: cfg.title || L("Pick an item", "Escolher item"), body: body, size: "lg", onClose: function () { resolve(result); } });
      input.addEventListener("input", renderGrid);
      renderTabs();
      renderGrid();
    });
  };

  // ── reward list editor ──
  var DEFAULT_AMOUNT = { gold: 1000, item: 1 };
  // Server caps (admin grants): gold 100M, items 9999 per stack of a grant.
  var MAX_AMOUNT = { gold: 100000000, item: 9999 };
  A.rewardEditor = function (el, cfg) {
    var list = (cfg.value || []).map(function (r) { return { rewardType: r.rewardType, itemId: r.itemId == null ? null : r.itemId, amount: num(r.amount) || 1 }; });
    var catalog = cfg.catalog;
    function changed() { if (cfg.onChange) cfg.onChange(list.slice()); }
    function render() {
      el.innerHTML = '<div class="reward-list"></div><div class="row mt8"><button type="button" class="btn sm" data-add>' + A.svg("plus", 14) + " " + esc(L("Add reward", "Adicionar recompensa")) + "</button>" +
        '<span class="help">' + (list.length ? list.length + esc(L(" reward(s)", " recompensa(s)")) : "") + "</span></div>";
      var host = el.querySelector(".reward-list");
      host.innerHTML = list.length ? list.map(function (r, i) {
        var cat = A.rewardCategory(r.rewardType, catalog), mk = cat || String(r.rewardType).toLowerCase();
        var name = r.itemId ? A.itemName(cat, r.itemId) : A.rewardTypeLabel(r.rewardType, catalog);
        var rar = r.itemId ? A.itemRarity(cat, r.itemId) : "";
        return '<div class="reward-row">' + (cat && r.itemId ? A.icon(cat, r.itemId, 36) : '<span class="ico ico-ph" style="width:36px;height:36px">' + A.svg(mk === "gold" ? "coins" : "plus", 18) + "</span>") +
          '<div class="t"><b class="ellipsis">' + esc(name) + "</b><small>" + esc(A.rewardTypeLabel(r.rewardType, catalog)) + (r.itemId ? " · " + esc(r.itemId) : "") + (rar ? " · " + esc(rar) : "") + "</small></div>" +
          '<input class="in sm" type="number" min="1" step="1"' + (MAX_AMOUNT[mk] ? ' max="' + MAX_AMOUNT[mk] + '"' : "") + (MAX_AMOUNT[mk] === 1 ? " disabled" : "") + ' value="' + esc(r.amount) + '" data-amt="' + i + '" aria-label="' + esc(L("Amount", "Quantidade")) + '">' +
          '<button type="button" class="btn ghost sm icon" data-rm="' + i + '" aria-label="' + esc(L("Remove", "Remover")) + '">' + A.svg("trash", 15) + "</button></div>";
      }).join("") : '<div class="empty-state" style="padding:18px;border:1px dashed var(--border);border-radius:8px">' + A.svg("gift", 22) + esc(L("No rewards yet.", "Nenhuma recompensa ainda.")) + "</div>";
      host.querySelectorAll("[data-amt]").forEach(function (inp) {
        inp.addEventListener("change", function () {
          var r0 = list[Number(inp.dataset.amt)];
          var mx = MAX_AMOUNT[A.rewardCategory(r0.rewardType, catalog) || String(r0.rewardType).toLowerCase()] || 1e9;
          var v = Math.min(mx, Math.max(1, Math.floor(num(inp.value)) || 1));
          inp.value = v; list[Number(inp.dataset.amt)].amount = v; changed();
        });
      });
      host.querySelectorAll("[data-rm]").forEach(function (b) {
        b.addEventListener("click", function () { list.splice(Number(b.dataset.rm), 1); render(); changed(); });
      });
      el.querySelector("[data-add]").addEventListener("click", add);
    }
    async function add() {
      if (!catalog) catalog = await A.catalog();
      var types = (catalog && catalog.types) || [];
      if (!types.length) { A.toast(L("Rewards catalog unavailable (", "Catálogo de recompensas indisponível (") + ((catalog && catalog.error) || L("no types", "sem tipos")) + ")", "bad"); return; }
      var sections = types.map(function (t) {
        return t.needsId && t.idCategory
          ? { key: t.rewardType, label: t.label, category: t.idCategory, items: A.catalogList(t.idCategory, catalog) }
          : { key: t.rewardType, label: t.label, category: null, direct: true };
      });
      var pick = await A.pickItem({ title: L("Add reward", "Adicionar recompensa"), sections: sections });
      if (!pick) return;
      var t = types.find(function (x) { return x.rewardType === pick.section; });
      var cat = t && t.idCategory;
      var existing = list.find(function (r) { return r.rewardType === pick.section && String(r.itemId || "") === String(pick.id || ""); });
      if (existing) { A.toast(L("Already in the list — adjust the amount", "Já está na lista — ajuste a quantidade"), "warn"); return; }
      list.push({ rewardType: pick.section, itemId: pick.id, amount: DEFAULT_AMOUNT[cat || String(pick.section).toLowerCase()] || 1 });
      render(); changed();
    }
    render();
    return {
      get: function () { return list.map(function (r) { var o = { rewardType: r.rewardType, amount: r.amount }; if (r.itemId) o.itemId = r.itemId; return o; }); },
      set: function (v) { list = (v || []).map(function (r) { return { rewardType: r.rewardType, itemId: r.itemId == null ? null : r.itemId, amount: num(r.amount) || 1 }; }); render(); },
      setCatalog: function (c) { catalog = c; render(); },
    };
  };
})(window.Admin);
`;
