/* Felt & Fold: hand review. Grades each hero decision against the baseline (or a solver result when one arrives),
   explains it in plain sentences, recaps the showdown and the villain's range, and rolls decisions into session leaks.
   FF.Review.hand(h, heroSeat, opts) -> review (Estimate, at once); review.upgrade(onChange) -> Promise (solver results).
   FF.Review.session(reviews) -> session stats and leaks.
   UMD: window.FF.Review in the browser, module.exports under node. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./cards.js'), require('./engine.js'), require('./ranges.js'), require('./strategy.js'), require('./ai.js'), require('./prewhy.js'), require('./coach.js'));
  else { root.FF = root.FF || {}; root.FF.Review = factory(root.FF.Cards, root.FF.Engine, root.FF.Ranges, root.FF.Strategy, root.FF.AI, root.FF.PreWhy, root.FF.Coach); }
})(typeof self !== 'undefined' ? self : this, function (C, E, R, S, AI, W, Co) {
  'use strict';
  var GRADES = ['Good', 'Inaccuracy', 'Mistake', 'Blunder'];
  var GOOD_FREQ = 0.15;
  function rd(x, n) { var k = Math.pow(10, n == null ? 1 : n); return Math.round(x * k) / k; }
  function bbs(x) { var v = rd(x, 1); return (v === Math.round(v) ? String(Math.round(v)) : v.toFixed(1)) + 'bb'; }
  function pc(x) { return x > 0.99 && x < 1 ? 'over 99%' : x > 0 && x < 0.01 ? 'under 1%' : Math.round(x * 100) + '%'; }
  // "a" or "an" by the sound of the next word: an open-ended draw, an 80% pot bet, an A-high flush, a K
  function an(w) { return (/^([aeio]|u(?!ni|s[eu])|8|1[18](?!\d)|[AEFHILMNORSX](?![a-z]))/.test(w || '') ? 'an ' : 'a ') + w; }
  // ---------------------------------------------------------------- show the math
  // While a decision's text is built, MX collects its number tokens. Each %/bb figure is wrapped in private-use markers
  // (\uE000 id \uE001 text \uE002) and its working is kept in MX.list: the formula with this hand's numbers, a JS
  // expression that reproduces the value, where the inputs come from and what the number means. unmark() strips the markers.
  var MX = null;
  function unmark(s) { return String(s == null ? '' : s).replace(/\uE000[^\uE001]*\uE001([^\uE002]*)\uE002/g, '$1'); }
  function tok(text, t) {
    if (!MX) return text;
    var id = 'n' + (MX.n++);
    t.id = id; t.text = text; MX.list[id] = t;
    return '\uE000' + id + '\uE001' + text + '\uE002';
  }
  function fmtV(v, unit) { return unit === 'bb' ? bbs(v) : pc(v); }
  // formula pieces: [value, type] with type 'bb' (1 decimal, written "4.5bb"), 'p' (whole percent) or 'x' (2 decimals)
  function fv(x) { var v = x[0], t = x[1]; return t === 'p1' ? rd(v * 100, 1) + '%' : t === 'bb' ? (v < -0.049 ? '(−' + bbs(-v) + ')' : bbs(Math.abs(v))) : t === 'p' ? Math.round(v * 100) + '%' : String(rd(v, 2)); }
  function ev0(x) { var v = x[0], t = x[1]; return String(t === 'bb' ? rd(v, 1) : t === 'p1' ? rd(v, 3) : rd(v, 2)); }
  function fill(tpl, vals, f) { return tpl.replace(/\{(\w+)\}/g, function (a, k) { return vals[k] ? f(vals[k]) : a; }); }
  // a formula that must reproduce v within rounding; null when it does not
  function fx(words, tpl, vals, v, unit) {
    var expr = fill(tpl, vals, ev0).replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-'), got;
    try { got = Function('return (' + expr + ');')(); } catch (e) { return null; }
    if (!isFinite(got) || Math.abs(got - v) > (unit === 'bb' ? 0.11 + Math.abs(v) * 0.02 : 0.012)) return null;
    return { words: words, formula: fill(tpl, vals, fv) + (fmtV(got, unit) === fmtV(v, unit) ? ' = ' : ' ≈ ') + fmtV(v, unit), expr: expr };
  }
  // a figure read straight from a model or solve: its expression is the value itself
  function direct(v, unit, from) { return { words: from, formula: fmtV(v, unit), expr: String(unit === 'bb' ? rd(v, 2) : rd(v, 3)) }; }
  var SRC_NAME = { Library: 'the solved library (a GTO solve of this flop)', Solved: 'a solver run on this spot', Chart: 'the preflop chart',
    Nash: 'the Nash push/fold tables', Estimate: "the rule-based estimate (this spot isn't solved)", Multiway: 'the multiway model' };
  function srcName(d) { return SRC_NAME[d && d.source] || (d && d.source ? 'the ' + d.source + ' baseline' : 'the baseline'); }
  var RK = 'AKQJT98765432';
  // a short range text: the hand classes the range holds at half its top weight or more, grouped as "TT+", "ATs+", "K9o-K7o"
  function rangeText(W) {
    if (!W || !C.CLASS_OF) return '';
    var sum = new Float64Array(169), cnt = new Float64Array(169), mx = 0, i;
    for (i = 0; i < W.length; i++) { var c = C.CLASS_OF[i]; sum[c] += W[i]; cnt[c]++; }
    for (i = 0; i < 169; i++) { if (cnt[i]) sum[i] /= cnt[i]; if (sum[i] > mx) mx = sum[i]; }
    if (!(mx > 0)) return '';
    // class index: row 12 - hi, column 12 - lo; suited above the diagonal
    var on = function (hi, lo, s) { var r = 12 - hi, c2 = 12 - lo; return (s ? sum[r * 13 + c2] : sum[c2 * 13 + r]) >= 0.5 * mx; };
    var out = [], runs = function (list, name) {
      var j = 0;
      while (j < list.length) {
        if (!list[j].on) { j++; continue; }
        var a = j; while (j + 1 < list.length && list[j + 1].on) j++;
        out.push(a === 0 && j > 0 ? name(list[j]) + '+' : a === j ? name(list[a]) : name(list[a]) + '-' + name(list[j])); j++;
      }
    };
    var pairs = []; for (var p = 12; p >= 0; p--) pairs.push({ hi: p, lo: p, on: on(p, p, false) });
    runs(pairs, function (x) { return RK[12 - x.hi] + RK[12 - x.hi]; });
    [true, false].forEach(function (s) {
      for (var hi = 12; hi >= 1; hi--) {
        var row = []; for (var lo = hi - 1; lo >= 0; lo--) row.push({ hi: hi, lo: lo, on: on(hi, lo, s) });
        runs(row, function (x) { return RK[12 - x.hi] + RK[12 - x.lo] + (s ? 's' : 'o'); });
      }
    });
    return out.length > 12 ? out.slice(0, 12).join(', ') + ' and more' : out.join(', ');
  }
  // the hero's opponents at this decision and their ranges at that moment
  function oppRanges() {
    if (!MX || !MX.h || !S.advance) return null;
    if (MX.opp !== undefined) return MX.opp;
    var tr = null; try { tr = S.advance(S.tracker(MX.h), MX.e.n); } catch (e) { tr = null; }
    var seats = tr ? S.activeSeats(tr).filter(function (s) { return s !== MX.seat && tr.W[s]; }) : [];
    MX.opp = seats.length ? seats.map(function (s) {
      return { name: (MX.h.players[s] && MX.h.players[s].name || 'Opponent').split(' ')[0], pct: C.rangePercent(tr.W[s]), text: rangeText(tr.W[s]) };
    }) : null;
    return MX.opp;
  }
  function samplesText(st) {
    var q = S.qualityInfo ? S.qualityInfo() : null;
    if (st === 'preflop') return 'Preflop equity comes from a table of each starting hand against each other one.';
    if (st === 'river') return 'On the river each hand in the range is compared directly.';
    if (!q) return '';
    return st === 'flop' ? 'The turn and river were dealt out ' + q.flop + ' ways for each hand.' : 'The river was dealt out ' + q.turn + ' ways for each hand.';
  }
  function eqSource(d, what) {
    var o = oppRanges();
    var r = o ? o.map(function (x) { return x.name + '\'s range: about ' + Math.max(1, Math.round(x.pct * 100)) + '% of all hands' + (x.text ? ' (' + x.text + ')' : '') + '.'; }).join(' ') : '';
    what = what || 'Your hand against the opponent\'s likely hands.';
    return 'An equity run of ' + what.charAt(0).toLowerCase() + what.slice(1) + (r ? ' ' + r : '') + ' ' + samplesText(d.street);
  }
  function foldSource(d) {
    var x = d.exploit && d.exploit.gradedBy === 'exploit';
    return x ? 'The player model for ' + d.exploit.name + '.' : 'The fold model of ' + srcName(d) + '.';
  }
  // a tokenized figure of kind k: P for a share, B for an amount in big blinds
  function P(k, v, o) { return tok(pc(v), mathOf(k, v, 'pct', o || {})); }
  function B(k, v, o) { return tok(bbs(v), mathOf(k, v, 'bb', o || {})); }
  // one play's EV from the Estimate's pieces, in bb: { line: 'Call: 1% × 317.5bb − 42bb = −41.4bb', expr, kept }; null when the pieces miss
  var ACT_NAME = { fold: 'Fold', check: 'Check', call: 'Call', bet: 'Bet', raise: 'Raise', allin: 'All-in' };
  function sideEV(d, act, want) {
    var inf = d.info || {}, ps = inf.parts, bb = (ps && ps.bb) || d.bbChips || 1, tpl, vals, kept = false;
    if (want == null || !ps) return null;
    if (act === 'fold') { tpl = '0bb'; vals = {}; }
    else if (act === 'call' || act === 'check') {
      var R = ps.R == null ? 1 : ps.R, imp = ps.imp || 0, pot = act === 'call' ? ps.pot + ps.call : ps.pot;
      if (act === 'call' && !(ps.call > 0)) return null;
      kept = Math.abs(R - 1) > 0.005 || imp > 0.0005;
      tpl = (imp > 0.0005 ? '({e} × {r} + {i})' : kept ? '{e} × {r}' : '{e}') + ' × {w}' + (act === 'call' ? ' − {c}' : '');
      vals = { e: [ps.eq, ps.eq < 0.1 ? 'p1' : 'p'], r: [R, 'x'], i: [imp, 'p'], w: [pot / bb, 'bb'], c: [ps.call / bb, 'bb'] };
    } else {
      var g = [inf.hero, inf.bet, inf.raise].filter(function (y) { return y && y.parts && Math.abs(y.ev / bb - want) < 0.06; })[0];
      if (!g) return null;
      var q = g.parts, rest = (q.rest || 0) / bb; kept = Math.abs(q.R - 1) > 0.005;
      tpl = '{f} × {p} + {c} × ({e} × {w}' + (kept ? ' × {r}' : '') + ' − {a})' + (Math.abs(rest) > 0.05 ? (rest < 0 ? ' − {x}' : ' + {x}') : '');
      vals = { f: [g.fold, 'p'], p: [q.pot / bb, 'bb'], c: [g.call != null ? g.call : 1 - g.fold, 'p'], e: [g.eqVsCall, g.eqVsCall < 0.1 ? 'p1' : 'p'], w: [q.win / bb, 'bb'], r: [q.R, 'x'], a: [q.add / bb, 'bb'], x: [Math.abs(rest), 'bb'] };
    }
    var m = act === 'fold' ? (Math.abs(want) < 0.06 ? { formula: '0bb', expr: '0' } : null) : fx('', tpl, vals, want, 'bb');
    if (!m) return null;
    var res = want < -0.049 ? '−' + bbs(-want) : bbs(Math.abs(want));
    return { line: (ACT_NAME[act] || act) + ': ' + (act === 'fold' ? '0bb' : m.formula.replace(/ [=≈] [^=≈]*$/, (m.formula.indexOf(' ≈ ') >= 0 ? ' ≈ ' : ' = ') + res)), expr: m.expr, val: want, kept: kept };
  }
  // the cost as each side's sum, then the difference; null when either side's pieces are missing
  function costSides(d, v) {
    var ha = d.did && d.did.action, ba = d.bestAction;
    if (!ha || !ba || ha === ba || d.heroEVUsed == null || d.bestEV == null || !d.info) return null;
    var h = sideEV(d, ha, d.heroEVUsed), b = sideEV(d, ba, d.bestEV);
    if (!h || !b) return null;
    var c = fx('', '{a} − {b}', { a: [d.bestEV, 'bb'], b: [d.heroEVUsed, 'bb'] }, v, 'bb');
    if (!c) return null;
    return { words: "each play's EV, then the difference", formula: h.line + '. ' + b.line + '. Cost: ' + c.formula + '.', expr: c.expr,
      note: h.kept || b.kept ? 'The plain number in a line is the share of its equity the hand keeps once more bets come. Out of position it keeps less. Draws gain a little from later bets.' : '' };
  }
  function mathOf(k, v, unit, o) {
    var d = MX ? MX.d : {}, f = d.factors || [], po = F(f, 'potOdds'), icm = F(f, 'icm'), m = null, t = { kind: k, value: v, unit: unit };
    var pre = d.street === 'preflop', x = d.exploit, xg = x && x.gradedBy === 'exploit';
    if (k === 'need') {
      t.title = 'Pot odds';
      if (po && po.toCall > 0) m = fx('call ÷ (pot + call)', '{c} ÷ ({p} + {c})', { c: [po.toCall, 'bb'], p: [po.pot, 'bb'] }, v, unit);
      t.source = 'The bet and pot on the table.';
      t.note = 'The price of the call: the chips you put in against the pot you can win.';
      t.meaning = 'A call breaks even when the hand wins this often.';
    } else if (k === 'needIcm') {
      t.title = 'Price with ICM';
      if (po && icm) m = fx('pot odds + ICM premium', '{a} + {b}', { a: [po.need, 'p'], b: [icm.premium, 'p'] }, v, unit);
      t.source = 'The bet and pot on the table, plus the payout table.';
      t.meaning = 'With prizes at stake, a call needs this much equity.';
    } else if (k === 'icm') {
      t.title = 'ICM premium'; m = direct(v, unit, 'from the payout model');
      t.source = 'The ICM model of the payout table.';
      m.note = 'It weighs what busting costs in prize money against what winning the pot adds.';
      t.meaning = 'The extra equity a call needs because losing costs more than the chips.';
    } else if (k === 'have') {
      t.title = 'Your equity';
      var xp = o.x && xg ? x.info.parts : null;
      if (xp) m = fx('raw equity × share you keep + implied odds', '{e} × {r} + {i}', { e: [xp.eq, 'p'], r: [xp.R, 'x'], i: [xp.imp || 0, 'p'] }, v, unit);
      else if (!pre && po && po.raw != null) m = fx('raw equity × share you keep + implied odds', '{e} × {r} + {i}', { e: [po.raw, 'p'], r: [po.R, 'x'], i: [po.imp || 0, 'p'] }, v, unit);
      var rk = xp ? xp.rk : po && po.rk, rkT = rk && S.realiseText ? S.realiseText(rk) : '';
      if (m) m.note = 'Raw equity is how often the hand wins if all the cards come out. A hand rarely keeps all of it. ' + (rkT || 'Out of position it keeps less. Draws gain a little from later bets.');
      else m = direct(v, unit, 'from an equity run');
      t.source = o.x && xg ? xSource(d) : eqSource(d, pre ? 'Your hand against the raiser\'s likely hands.' : 'Your hand against the hands that bet here.');
      t.meaning = 'How often the hand wins, adjusted for how much of that it can use.';
    } else if (k === 'eq' || k === 'eqc') {
      t.title = k === 'eq' ? 'Equity' : 'Equity when called'; m = direct(v, unit, 'from an equity run');
      m.note = k === 'eq' ? 'Your hand was played out against each hand in the range. Ties count as half.'
        : 'Only the hands that call stay in. The model drops the hands that fold, then plays yours against the rest.';
      t.source = o.x && xg ? xSource(d) : eqSource(d, k === 'eqc' ? 'Your hand against the part of the range that calls.' : o.mw ? 'Your hand against the other players\' likely hands.' : null);
      t.meaning = k === 'eq' ? 'How often the hand wins at showdown if nobody folds.' : 'How often the hand wins when the bet gets called.';
    } else if (k === 'fold') {
      t.title = 'Fold rate'; m = direct(v, unit, 'from the fold model');
      t.source = o.base ? 'The fold model of ' + srcName(d) + '.' : foldSource(d);
      m.note = 'The share of the opponent\'s range that folds to this size.';
      t.meaning = 'How often the bet wins the pot at once.';
    } else if (k === 'be') {
      t.title = 'Folds a bluff needs';
      if (o.bet > 0) m = fx('bet ÷ (pot + bet)', '{b} ÷ ({p} + {b})', { b: [o.bet, 'bb'], p: [o.pot, 'bb'] }, v, unit);
      t.source = 'The bet size and the pot before it.';
      t.note = 'The bet you risk against the pot you win when the opponent folds.';
      t.meaning = 'A bet that never wins when called breaks even if the opponent folds this often.';
    } else if (k === 'mdf') {
      t.title = 'Minimum defense';
      var mf = F(f, 'mdf');
      if (mf && mf.size > 0) m = fx('1 ÷ (1 + bet as a share of the pot)', '1 ÷ (1 + {s})', { s: [mf.size, 'x'] }, v, unit);
      t.source = 'The bet size and the pot it goes into.';
      t.meaning = 'If you fold more than this, the bettor profits by bluffing with any two cards.';
    } else if (k === 'defend') {
      t.title = 'Baseline defense'; m = direct(v, unit, 'from the baseline strategy');
      t.source = srcName(d) + '.';
      m.note = 'The share of your range it keeps against this bet.';
      t.meaning = 'How much of your range the baseline keeps here.';
    } else if (k === 'rank') {
      t.title = 'Place in your range'; m = direct(v, unit, 'from ranking each hand in your range on this board');
      t.source = 'The range model, with each hand in your range ranked by equity against the opponent.';
      t.meaning = o.top ? 'The share of your range that is this strong or stronger.' : 'The share of your range that beats this hand.';
    } else if (k === 'nut') {
      t.title = 'Strong hands'; m = direct(v, unit, 'from the range model');
      t.source = 'The range model, with the ranges each line of play leaves.';
      m.note = 'The share of each range that holds a strong made hand on this board.';
      t.meaning = 'A range with more strong hands can bet bigger and more often.';
    } else if (k === 'rangeEq') {
      t.title = 'Range equity';
      var ra = F(f, 'rangeAdv');
      if (ra) m = fx('50% + range edge', '{h} ' + (v < 0.5 ? '−' : '+') + ' {a}', { h: [0.5, 'p'], a: [Math.abs(ra.value), 'p'] }, v, unit);
      t.source = 'An equity run of your whole range against the opponent\'s whole range on this board.';
      t.meaning = 'Above 50% means the range is ahead on average.';
    } else if (k === 'freq' || k === 'mix') {
      t.title = k === 'freq' ? 'Baseline frequency' : 'Baseline mix'; m = direct(v, unit, 'from ' + srcName(d));
      if (k === 'mix') m.note = 'The shares are rounded to add up to 100%.';
      t.source = srcName(d) + '.';
      t.meaning = k === 'freq' ? 'How often the baseline makes this play with this hand here.' : 'How often the baseline takes each play with this hand.';
    } else if (k === 'openWidth') {
      t.title = 'Opening range width';
      m = fx('hands opened ÷ all 1326 hands', '{n} ÷ 1326', { n: [Math.round(v * 1326), 'x'] }, v, unit);
      t.source = 'The preflop chart for the opener\'s seat, first in.';
      t.meaning = 'Under about 21% is a tight range; about 38% and up is a wide one.';
    } else if (k === 'share') {
      t.title = 'Range width';
      m = fx('hands in range ÷ all 1326 hands', '{n} ÷ 1326', { n: [Math.round(v * 1326), 'x'] }, v, unit);
      t.source = srcName(d) + ' for this position and stack.';
      t.meaning = 'The share of all starting hands that make this play here.';
    } else if (k === 'cost' || k === 'gain') {
      t.title = k === 'cost' ? 'Cost' : 'Gain';
      if (xg && (k === 'gain' || !x.held) && Math.abs((x.loss || 0) - v) < 0.06) m = fx('best EV − your EV against ' + x.name, '{a} − {b}', { a: [x.bestEV, 'bb'], b: [x.heroEV, 'bb'] }, v, unit);
      if (!m && k === 'cost' && (!xg || x.held)) m = costSides(d, v);
      if (!m && d.bestEV != null && d.heroEVUsed != null) m = fx('best play\'s EV − your play\'s EV', '{a} − {b}', { a: [d.bestEV, 'bb'], b: [d.heroEVUsed, 'bb'] }, v, unit);
      if (!m && d.freqFloor && d.mix && d.mix[0]) {
        m = fx('10% × pot × (top play\'s share − your share − 10%)', '{t} × {p} × ({a} − {b} − {t})', { t: [0.1, 'p'], p: [d.potBB, 'bb'], a: [d.mix[0].freq, 'p'], b: [d.heroFreq, 'p'] }, v, unit);
        if (m) m.note = 'The EV sketch calls the plays close. A play the baseline almost never makes still costs a little.';
      }
      if (!m && d.capped) { m = direct(v, unit, 'the grade line, capped'); m.note = d.capped === 'bluff' ? 'A bluff\'s value rests on the fold rate. The cost stops just under the Mistake line.' : d.capped === 'tell' ? 'Against the opener\'s narrowed range the realized equity covers the price. The cost stops just under the Mistake line.' : d.capped === 'shown' ? 'The baseline\'s mix still takes this play. The cost stops just under the Mistake line.' : 'Without a solve, the cost stops just under the Blunder line.'; }
      if (!m && d.callCap) { m = direct(v, unit, 'the call, capped'); m.note = 'A call loses at most what it puts in. You can fold on any later street.'; }
      if (!m && (d.limpSize || d.raiseSize) && d.sizeOff) { m = direct(v, unit, 'the size floor'); m.note = 'A raise size far from the chart costs at least 0.35bb or 10% of the pot. A tiny re-raise costs at least 1.2bb or 20%.'; }
      if (!m) m = direct(v, unit, 'from ' + srcName(d));
      t.source = (xg ? 'The player model for ' + x.name + ', with ' : '') + srcName(d) + '.';
      if (!m.note) m.note = 'EV is the average number of chips a play wins.';
      t.meaning = k === 'cost' ? 'The chips this play loses on average, next to the best play.' : 'What the better play adds on average.';
    } else if (k === 'xev') {
      t.title = 'EV against ' + (x ? x.name : 'this player');
      var ob = o.obj, ps = ob && ob.parts, pas = o.pas, bb = d.bbChips || 1;
      if (ps && ps.win != null) {
        var rest = (ps.rest || 0) / bb, tpl = '{f} × {p} + {c} × ({e} × {w} × {r} − {a})' + (Math.abs(rest) > 0.05 ? (rest < 0 ? ' − {x}' : ' + {x}') : '');
        m = fx('fold rate × pot + call rate × (win rate when called × pot won × share kept − chips added)', tpl,
          { f: [ob.fold, 'p'], p: [ps.pot / bb, 'bb'], c: [ob.call != null ? ob.call : 1 - ob.fold, 'p'], e: [ob.eqVsCall, 'p'], w: [ps.win / bb, 'bb'], r: [ps.R, 'x'], a: [ps.add / bb, 'bb'], x: [Math.abs(rest), 'bb'] }, v, unit);
        if (m && Math.abs(rest) > 0.05) m.note = 'The last term is what happens when the player raises back.';
      } else if (pas && pas.eq != null) {
        var b2 = pas.bb || bb;
        m = o.act === 'call' ? fx('(equity × share kept + implied odds) × (pot + call) − call', '({e} × {r} + {i}) × ({p} + {c}) − {c}', { e: [pas.eq, 'p'], r: [pas.R, 'x'], i: [pas.imp || 0, 'p'], p: [pas.pot / b2, 'bb'], c: [pas.call / b2, 'bb'] }, v, unit)
          : o.act === 'check' ? fx('equity × share kept × pot', '{e} × {r} × {p}', { e: [pas.eq, 'p'], r: [pas.R, 'x'], p: [pas.pot / b2, 'bb'] }, v, unit) : null;
      }
      if (!m && o.act === 'fold' && Math.abs(v) < 0.06) m = { words: 'a fold puts in nothing more and wins nothing more', formula: '0bb', expr: '0' };
      if (!m) m = direct(v, unit, 'from the player model');
      t.source = 'The player model for ' + (x ? x.name : 'this player') + '.';
      if (!m.note) m.note = 'The model tracks how often this player folds, calls and raises against this size. It also tracks the hands they call with.';
      t.meaning = 'The chips this play wins on average against this player.';
    } else if (k === 'size') {
      t.title = 'Chart size'; m = direct(v, unit, 'from the chart\'s sizing rule');
      t.source = o.src || 'The preflop chart\'s sizing rule.';
      m.note = o.note || 'The rule uses a set multiple of the bet, plus a big blind for each caller.';
      t.meaning = 'The size the chart uses here.';
    } else if (k === 'split') {
      t.title = 'EV edge';
      if (d.ev && d.mix && d.mix[0]) { var a1 = evOf(d.ev, d.did.action), a2 = evOf(d.ev, d.mix[0].action); if (a1 != null && a2 != null) m = fx('your play\'s EV − top play\'s EV', '{a} − {b}', { a: [a1, 'bb'], b: [a2, 'bb'] }, v, unit); }
      t.source = 'The EV sketch of ' + srcName(d) + '.';
      t.meaning = 'How much more the EV sketch gives your play.';
    } else if (k === 'realize') {
      t.title = 'Share of equity kept';
      m = fx('(' + (o.ip ? '0.95 in position' : '0.82 out of position') + ' + 0.4 × (equity − 0.5) − hand-type cut) × 0.88 for each extra player',
        '(' + (o.ip ? '0.95' : '0.82') + ' + 0.4 × ({e} − {h}) − {c}) × {k}', { e: [o.have, 'p'], h: [0.5, 'p'], c: [o.cut, 'p'], k: [Math.pow(0.88, o.k - 1), 'x'] }, v, unit);
      if (m) m.note = 'The review above says this as a rough fraction, such as "about three quarters". The hand-type cut is small for offsuit hands and bigger when they have no high card.';
      t.source = 'The preflop model of realized equity, the same one the chart uses.';
      t.meaning = 'The part of its raw equity this hand wins once more bets come.';
    } else if (k === 'openTo') {
      var tl = d.sizeTell || {};
      t.title = 'Open size'; m = direct(v, unit, 'from the table');
      t.source = 'The raise on the table.';
      if (tl.std) m.note = AI.tellWords(tl).normal + bbs(rd(tl.std, 1)) + '.';
      t.meaning = 'How big the open was. Beginners size their opens by hand strength.';
    } else if (k === 'eqTell' || k === 'eqStd') {
      t.title = k === 'eqTell' ? 'Equity against this open size' : 'Equity against a normal open'; m = direct(v, unit, 'from an equity run');
      m.note = k === 'eqTell' ? 'The range narrowed by the open size. A big beginner open keeps mostly 99+ and AK. A small one drops most of those.'
        : 'The range from the chart, with no size tell.';
      t.source = 'Your hand against the likely hands of the player who opened.';
      t.meaning = 'How often the hand wins at showdown if nobody folds.';
    } else if (k === 'width' || k === 'kept') {
      t.title = k === 'width' ? 'Preflop range' : 'Range kept';
      if (k === 'width') m = fx('hands this player plays ÷ all 1326 hands', '{n} ÷ 1326', { n: [Math.round(v * 1326), 'x'] }, v, unit);
      else m = fx('share of hands left ÷ share before this action', '{a} ÷ {b}', { a: [o.after, 'p1'], b: [o.before, 'p1'] }, v, unit);
      if (m) m.note = 'The review above says this as a rough fraction, such as "about a third". Hands are weighted: a hand played half the time counts as half.';
      else m = direct(v, unit, 'from the range model');
      t.source = 'The range model for this player.';
      m.note = (m.note ? m.note + ' ' : '') + 'The model starts from the player\'s preflop range and narrows it with each action.';
      t.meaning = k === 'width' ? 'The share of all starting hands this player plays this way.' : 'The share of the player\'s hands that take this line.';
    } else if (k === 'behind' || k === 'potC') {
      var cmf = F(f, 'committed');
      t.title = k === 'behind' ? 'Left behind after a call' : 'Pot after a call';
      if (k === 'behind' && cmf && cmf.eff != null) m = fx('effective stack − their raise', '{a} − {b}', { a: [cmf.eff, 'bb'], b: [cmf.vTo, 'bb'] }, v, unit);
      if (k === 'potC' && cmf && cmf.call != null) m = fx('pot + your call', '{a} + {b}', { a: [cmf.pot - cmf.call, 'bb'], b: [cmf.call, 'bb'] }, v, unit);
      if (!m) m = direct(v, unit, 'from the stacks on the table');
      t.source = 'The stacks and the pot on the table.';
      m.note = 'The effective stack is the smaller of your stack and theirs. Chips past it come back.';
      t.meaning = k === 'behind' ? 'What the raiser can still put in after a call.' : 'The pot once you call.';
    }
    if (!m) m = direct(v, unit, 'from ' + srcName(d));
    t.words = m.words; t.formula = m.formula; t.expr = m.expr; if (m.note) t.note = m.note;
    return t;
  }
  // build a text with tokens: open MX, build, keep the marked text and the tokens it shows
  function withMath(ctx, build) {
    var outer = MX, list, marked;
    MX = { n: 0, list: {}, d: ctx.d || {}, h: ctx.h, seat: ctx.seat, e: ctx.e };
    try { marked = build(); } finally { list = MX.list; MX = outer; }
    marked = String(marked == null ? '' : marked);
    var used = {};
    marked.replace(/\uE000([^\uE001]*)\uE001/g, function (a, id) { if (list[id]) used[id] = list[id]; return a; });
    return { tm: marked, math: used, text: unmark(marked) };
  }
  // the markers around "about over 99%": the word stays outside the token
  // a decision's text with its number tokens: d.text plain, d.tm marked, d.math the tokens
  function setText(h, seat, e, d) {
    var r = withMath({ d: d, h: h, seat: seat, e: e }, function () { return explain(h, seat, e, d); });
    d.text = r.text; d.tm = r.tm; d.math = r.math;
    if (d.reason) d.reason = unmark(d.reason);
  }
  // the text a units converter would show for a token's formula; conv turns "4.5bb" text into chips or dollars
  function mathView(t, conv) {
    var c = conv || function (x) { return x; };
    return { title: t.title, words: t.words, formula: c(t.formula), note: t.note || '', source: c(t.source || ''), meaning: t.meaning || '', text: c(t.text) };
  }
  // the EV parts for a play in the player model: a bet or raise has its own object, a check or call uses the shared parts
  function xo(d, act) {
    var x = d.exploit, i = (x && x.info) || {};
    if (isAgg(act) || act === 'allin') return { act: act, obj: act === d.did.action && i.hero ? i.hero : i.bet || i.raise || i.hero };
    return { act: act, pas: i.parts };
  }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function isAgg(a) { return a === 'bet' || a === 'raise' || a === 'allin'; }
  function verbPast(a) { return { fold: 'folded', check: 'checked', call: 'called', bet: 'bet', raise: 'raised', allin: 'moved all in with' }[a] || a; }
  function verb3(a) { return { fold: 'folds', check: 'checks', call: 'calls', bet: 'bets', raise: 'raises', allin: 'moves all in' }[a] || a; }
  // the equity sentence of an exploit grade: the number against how this player plays, the balanced one beside it,
  // and the price when facing a bet. Facing a bet both numbers are realized equity, as in the call EV.
  function xSource(d) { return 'An equity run of your hand against the hands ' + d.exploit.name + ' plays this way, from the player model. ' + samplesText(d.street); }
  function xHave(d) { var x = d.exploit, p = x.info && x.info.parts; return d.toCall > 0 && p && p.R != null ? p.eq * p.R + (p.imp || 0) : x.eq; }
  function xEqLine(d) {
    var x = d.exploit, po = F(d.factors, 'potOdds'), facing = d.toCall > 0 && po && po.have != null;
    if (!facing) return 'The hand has about ' + P('eq', x.eq, { x: true }) + ' equity against the hands ' + x.name + ' plays this way (' + P('eq', d.feat ? d.feat.eq : x.eqBase) + ' against a balanced range).';
    var verb = /facing an? (check-|re-)?raise/.test(d.spot || '') ? 'raises' : 'bets';
    return 'The hand has about ' + P('have', xHave(d), { x: true }) + ' equity against how ' + x.name + ' ' + verb + ' this size (' + P('have', po.have) + ' against a balanced range). A call needs ' + P('need', po.need) + '.';
  }
  // the win rate when called, per calling range in a multiway pot (the EV multiplies the ranges together)
  function eqcN(b) { return b.eqVsCallN != null ? b.eqVsCallN : b.eqVsCall; }
  function handLine(feat) {
    var k = feat.hand.kind, l = feat.hand.label;
    if (k === 'board') return 'Your best five cards were on the board.';
    return 'You had ' + l.replace('of its own', 'of your own') + '.';
  }
  function verbIng(a) { return { fold: 'folding', check: 'checking', call: 'calling', bet: 'betting', raise: 'raising', allin: 'moving all in' }[a] || a; }
  // ---------------------------------------------------------------- sizes in words
  // after the flop a bet is a share of the pot before it; a raise is a multiple of the bet it faces; preflop stays in bb.
  // A friendly fraction stands when it is within 4% of the pot; otherwise a percentage.
  // short form (legends, the You line): "half pot", "third pot", "2x pot", "58% pot"
  // sentence form: "half the pot", "a third of the pot", "twice the pot", "58% of the pot"
  var FRIENDLY = [[0.25, 'quarter pot', 'a quarter of the pot'], [1 / 3, 'third pot', 'a third of the pot'], [0.5, 'half pot', 'half the pot'],
    [2 / 3, 'two-thirds pot', 'two-thirds of the pot'], [0.75, 'three-quarters pot', 'three-quarters of the pot'], [1, 'pot', 'the pot'],
    [1.5, '1.5x pot', '1.5 times the pot'], [2, '2x pot', 'twice the pot']];
  function potWords(f, long) {
    var best = null, bd = Infinity;
    FRIENDLY.forEach(function (x) { var g = Math.abs(f - x[0]); if (g <= 0.04 * Math.max(1, x[0]) + 1e-9 && g < bd) { bd = g; best = x; } });
    if (best) return long ? best[2] : best[1];
    var p = Math.round(100 * f); return p + (long ? '% of the pot' : '% pot');
  }
  function sizeWord(f) { return potWords(f, true); }
  function times(x) { var v = rd(x, 1); return (v === Math.round(v) ? String(Math.round(v)) : v.toFixed(1)) + 'x'; }
  // a size in words from the street total `to` (bb). sz.pot: the pot before the action; sz.heroIn: the hero's chips in
  // on the street; sz.facing: the bet faced (street total, bb). form 'short': "half pot" / "to 3x" / "all in";
  // 'long': "half the pot (6.5bb)" / "to 3x (19.5bb)" / "all in (48bb)"; unit formats the chips.
  function sizeText(sz, action, toBB, form, unit) {
    unit = unit || bbs;
    var add = toBB - (sz.heroIn || 0), long = form === 'long';
    if (action === 'allin') return long ? 'all in (' + unit(toBB) + ')' : 'all in';
    if (sz.preflop) return 'to ' + unit(toBB);
    if (action === 'raise' && sz.facing > 0) return 'to ' + times(toBB / sz.facing) + (long ? ' (' + unit(toBB) + ')' : '');
    if (!(sz.pot > 0)) return unit(add);
    return potWords(add / sz.pot, long) + (long ? ' (' + unit(add) + ')' : '');
  }
  function szOf(d) { return { pot: d.pot, heroIn: d.heroIn, facing: d.facing, preflop: d.street === 'preflop' }; }
  // the hero's action as a label: "Bet half pot (6.5 bb)", "Raise to 3x (19.5 bb)", "All-in (48 bb)", "Raise to 4.7 bb".
  // Works on saved history too: it needs only street, pot, toCall and did {action, toBB, addBB}.
  function didLabel(d, unit) {
    unit = unit || function (x) { return trim1(x) + 'bb'; };
    var a = d.did.action, toBB = d.did.toBB, heroIn = rd(toBB - (d.did.addBB || 0), 2);
    var cc = d.did.canCall != null ? '; they can call ' + unit(d.did.canCall) : '';
    if (a === 'allin') return 'All-in (' + unit(toBB) + cc + ')';
    if (a === 'call') return 'Call' + (d.toCall ? ' ' + unit(d.toCall) : '');
    if (a !== 'bet' && a !== 'raise') return cap(a);
    var sz = { pot: d.pot, heroIn: heroIn, facing: heroIn + (d.toCall || 0), preflop: d.street === 'preflop' };
    if (sz.preflop) return cap(a) + ' to ' + unit(toBB);
    var s = sizeText(sz, a, toBB, 'short', unit);
    var par = a === 'raise' && sz.facing > 0 ? unit(toBB) : / pot$/.test(s) || s === 'pot' ? unit(d.did.addBB) : '';
    return cap(a) + ' ' + s + (par || cc ? ' (' + (par || unit(a === 'raise' ? toBB : d.did.addBB)) + cc + ')' : '');
  }
  function trim1(x) { var v = rd(x, 1); return v === Math.round(v) ? String(Math.round(v)) : v.toFixed(1); }
  // thresholds in bb, scaled by the pot before the action being faced
  // preflop pots are small, so a preflop Blunder starts at 2bb
  function gradeFor(loss, potBB, preflop) {
    if (loss >= Math.max(0.45 * potBB, preflop ? 2 : 2.5)) return 'Blunder';
    if (loss >= Math.max(0.18 * potBB, 1)) return 'Mistake';
    if (loss >= Math.max(0.06 * potBB, 0.3)) return 'Inaccuracy';
    return 'Good';
  }

  // ---------------------------------------------------------------- spot labels
  function preRaises(h, n) { var k = 0; h.log.slice(0, n).forEach(function (e) { if (e.ev === 'act' && e.street === 'preflop' && (e.type === 'raise' || e.type === 'bet')) k++; }); return k; }
  function potType(h, n) { var k = preRaises(h, Math.min(n, firstBoard(h))); return k === 0 ? 'limped pot' : k === 1 ? 'single-raised pot' : k === 2 ? '3-bet pot' : '4-bet pot'; }
  function firstBoard(h) { for (var i = 0; i < h.log.length; i++) if (h.log[i].ev === 'board') return i; return h.log.length; }
  function spotLabel(h, seat, e, res) {
    if (e.street === 'preflop') return res.spot ? res.spot.label : 'Preflop';
    var sp = res.ctx.spec, street = cap(e.street), parts = [], acts = h.log.slice(0, e.n).filter(function (x) { return x.ev === 'act' && x.street === e.street; });
    var heroChecked = acts.some(function (x) { return x.seat === seat && x.type === 'check'; }), raises = acts.filter(function (x) { return x.type === 'bet' || x.type === 'raise'; }).length;
    if (e.toCall === 0) parts.push(sp.aggressor ? (e.street === 'flop' ? 'c-bet decision' : 'barrel decision') : sp.leadInto ? 'lead decision' : sp.checkedTo ? 'checked to you' : 'first to act');
    else if (raises >= 2) parts.push('facing a raise');
    else if (heroChecked) parts.push('facing a bet after checking');
    else parts.push(e.street === 'river' ? 'facing a river bet' : (e.street === 'flop' && wasCbet(h, e) ? 'facing a c-bet' : 'facing a bet'));
    parts.push((sp.ip ? 'in position' : 'out of position') + (sp.oppSeats.length === 1 && h.pos && h.pos[sp.oppSeats[0]] ? ' against the ' + h.pos[sp.oppSeats[0]] : ''));
    var who = sp.oppSeats.length + 1;
    return street + ', ' + parts.join(' ') + ', ' + (who > 2 ? who + '-way ' : '') + potType(h, e.n);
  }
  function wasCbet(h, e) {
    var lastPre = null, first = null;
    h.log.slice(0, e.n).forEach(function (x) { if (x.ev !== 'act') return; if (x.street === 'preflop' && (x.type === 'raise' || x.type === 'bet')) lastPre = x.seat; if (x.street === 'flop' && first == null && x.type === 'bet') first = x.seat; });
    return first != null && first === lastPre;
  }

  // ---------------------------------------------------------------- one decision
  function heroAction(e) { var t = e.type; if (e.allIn && (t === 'bet' || t === 'raise' || t === 'call')) return t === 'call' ? 'call' : 'allin'; return t; }
  function findMix(mix, act) {
    if (isAgg(act)) { var f = 0, best = null; mix.forEach(function (m) { if (isAgg(m.action)) { f += m.freq; if (!best || m.freq > best.freq) best = m; } }); return { freq: f, m: best }; }
    var m = mix.filter(function (x) { return x.action === act; })[0];
    return { freq: m ? m.freq : 0, m: m };
  }
  // the bet size the hero's bet or raise is compared with: the nearest size the mix plays at least GOOD_FREQ of the time,
  // else its most frequent bet or raise
  function sizeRef(mix, did) {
    var agg = mix.filter(function (m) { return isAgg(m.action) && m.to > 0; }), played = agg.filter(function (m) { return m.freq >= GOOD_FREQ; });
    if (!agg.length) return null;
    if (!played.length || !(did.to > 0)) return agg.slice().sort(function (a, b) { return b.freq - a.freq; })[0];
    var best = null, bd = Infinity;
    played.forEach(function (m) { var x = Math.abs(Math.log(did.to / m.to)); if (x < bd) { bd = x; best = m; } });
    return best;
  }
  // a mix entry's size as a share of the pot before the action (chips added / pot), as did.size
  function potFrac(d, m) {
    if (!m || !(d.pot > 0) || !d.bb) return m && m.size != null ? m.size : null;
    return Math.max(0, (m.to / d.bb - (d.heroIn || 0)) / d.pot);
  }
  // why a deep all in is worse than the chart's raise. A middling hand is called by better hands and folds out worse ones.
  // The top of the range (AA, or KK and QQ with 70%+ against the raiser) only loses the worse hands that would pay off a smaller raise.
  var PAIRS = 'AKQJT98765432';
  function topPair(d, po) {
    var hd = d.hand || '';
    if (hd.length !== 2 || hd[0] !== hd[1]) return null;
    if (hd === 'AA' || (po && po.have >= 0.7 && (hd === 'KK' || hd === 'QQ'))) return hd;
    return null;
  }
  function jamWhy(d, po) {
    var top = topPair(d, po);
    if (!top) return 'Better hands call the jam and worse ones fold.';
    var k = PAIRS.indexOf(top[0]), next = PAIRS[k + 1] + PAIRS[k + 1];
    return (top === 'AA' ? 'AA is the best hand.' : top + ' loses only to ' + PAIRS.slice(0, k).split('').map(function (r) { return r + r; }).join(' and ') + ' here.')
      + ' The jam folds the worse hands that would pay you off after a smaller raise. Only a few, like ' + next + ', call.';
  }
  // a deep jam with AK, QQ or JJ: the hands that call it tie, flip or are few. The cost is the worse hands it folds out.
  var JAM_CALLS = { AKs: 'AK ties it and QQ is about a coin flip. Only KK and AA are well ahead.', AKo: 'AK ties it and QQ is about a coin flip. Only KK and AA are well ahead.',
    QQ: 'AK is about a coin flip. Only KK and AA are well ahead.', JJ: 'AK is about a coin flip. QQ, KK and AA are well ahead.' };
  function valueJam(d, po) {
    var why = JAM_CALLS[d.hand];
    if (!why || !d.jamOversize || topPair(d, po)) return '';
    var nm = { vsOpen: ['3-bet', 'opens'], vs3bet: ['4-bet', '3-bets'], squeeze: ['3-bet', 'raises'] }[d.chartKind] || ['raise', 'hands'];
    var call = d.mix.some(function (m) { return m.action === 'call' && m.freq >= GOOD_FREQ; });
    return 'Moving all in for ' + bbs(d.did.effToBB || d.did.toBB) + ' folds out the hands ' + d.hand + ' beats. Only AK, QQ and better call. ' + why
      + ' ' + (call ? 'A call or a ' : 'A ') + nm[0] + ' to ' + bbs(d.jamOversize.toBB) + ' keeps the weaker ' + nm[1] + ' in. They can pay you off later in the hand.';
  }
  // one short reason the baseline's size suits this hand better (only called when the size is off)
  function sizingWhy(d, ref, tex) {
    var eq = d.feat ? d.feat.eq : 0.5, river = d.street === 'river', wet = tex && tex.wet > 0.55, dry = tex && tex.wet < 0.3, mine = d.did.size;
    if (mine > ref) {
      if (eq < 0.35) return 'A small bluff risks less to win the same pot.';
      if (eq >= 0.6) return river ? 'On the river a smaller bet gets more calls from worse hands.' : 'A smaller bet keeps more worse hands in to pay you.';
      if (dry && d.street === 'flop') return 'On a dry board a small bet does the same job for less.';
      return 'A hand in the middle gains little from a big bet: worse hands fold and better hands call.';
    }
    if (eq >= 0.6) return wet && !river ? 'On a wet board a bigger bet makes the draws pay more.' : 'A strong hand wants a bigger bet to win more when called.';
    if (eq < 0.35) return 'A bigger bluff gets more folds.';
    return wet && !river ? 'On a wet board a bigger bet makes the draws pay more.' : '';
  }
  // a solved size (chips added / pot) in words: a share of the pot for a bet, a multiple of the bet faced for a raise
  function pctPot(d, p) {
    if (p.action === 'allin') return 'all in'; if (p.action === 'check') return 'a check'; if (p.action === 'call') return 'a call';
    if (p.action === 'raise' && d.facing > 0) return 'a raise to ' + times(((d.heroIn || 0) + p.size * d.pot) / d.facing);
    return 'a bet of ' + sizeWord(p.size);
  }
  // the library or solver graded a size it was not solved for, or turned the bet into all in
  function mapNote(d) {
    if (d.forcedAllin) return 'The solver treats a bet of over two-thirds of your stack as all in. This bet was graded as all in.';
    var m = d.heroMap;
    if (!m || m.mode === 'near' || d.source === 'Estimate') return '';
    var lib = d.source === 'Library' ? 'The library' : 'The solver', mine = d.did.action === 'raise' && d.facing > 0 ? 'raise to ' + times(((d.heroIn || 0) + m.hero * d.pot) / d.facing) : 'bet of ' + sizeWord(m.hero);
    if (m.mode === 'blend' && m.lo && m.hi) return lib + ' has no ' + mine + ' here. This grade blends its results for ' + pctPot(d, m.lo) + ' and ' + pctPot(d, m.hi) + '.';
    return lib + ' has no ' + mine + ' here. This grade starts from its result for ' + pctPot(d, m.near) + ' and adds a rough cost for the size.';
  }
  // a postflop bet or raise the baseline did not try, matched to its nearest size (the legend's rule: same action, within
  // 0.55-1.7x) when that size is at least one named step away: "The baseline did not try a pot-size bet. Your bet is
  // graded as its closest size, three-quarters pot." Silent when mapNote or the size-off line already speaks to the size.
  function step(f) { var b = 0; FRIENDLY.forEach(function (x, i) { if (Math.abs(f - x[0]) < Math.abs(f - FRIENDLY[b][0])) b = i; }); return b; }
  function closestNote(d) {
    var a = d.did && d.did.action;
    if ((d.source !== 'Library' && d.source !== 'Solved') || d.street === 'preflop' || (a !== 'bet' && a !== 'raise') || !(d.did.toBB > 0) || !(d.bbChips > 0) || d.sizeOff || d.forcedAllin || (d.exploit && d.exploit.gradedBy === 'exploit') || mapNote(d)) return '';
    var best = null, bd = Infinity;
    (d.mix || []).forEach(function (m) {
      if (m.action !== a || !(m.to > 0)) return;
      var x = Math.abs(Math.log(d.did.toBB / (m.to / d.bbChips))); if (x < bd) { bd = x; best = m; }
    });
    if (!best || bd > Math.log(1.7)) return '';
    var sz = szOf(d), refBB = best.to / d.bbChips, mine = sizeText(sz, a, d.did.toBB, 'short'), ref = sizeText(sz, a, refBB, 'short');
    if (mine === ref) return '';
    if (a === 'bet' || !(sz.facing > 0)) {
      if (!(sz.pot > 0) || step((d.did.toBB - (sz.heroIn || 0)) / sz.pot) === step((refBB - (sz.heroIn || 0)) / sz.pot)) return '';
    } else if (Math.round(2 * d.did.toBB / sz.facing) === Math.round(2 * refBB / sz.facing)) return '';
    var noun = a === 'raise' && sz.facing > 0 ? 'raise' : 'bet';
    return 'The baseline did not try ' + an(noun === 'raise' ? 'raise ' + mine : (mine === 'pot' ? 'pot-size' : mine) + ' bet') + '. Your ' + noun + ' is graded as its closest size, ' + ref + '.';
  }
  function evOf(ev, act) {
    if (ev[act] != null) return ev[act];
    if (isAgg(act)) { var b = null; ['bet', 'raise', 'allin'].forEach(function (k) { if (ev[k] != null && (b == null || ev[k] > b)) b = ev[k]; }); return b; }
    if (act === 'check' && ev.call != null) return ev.call; if (act === 'call' && ev.check != null) return ev.check;
    return null;
  }
  // Estimate, Chart and Nash grades stop at Mistake unless simple math settles the case (see settled());
  // an Estimate missed bluff stops at Inaccuracy. Solved and Library grades keep the full range.
  var LIMP_SIZE_COST = 0.35;
  // a preflop raise (an open, 3-bet, squeeze or 4-bet) far from the chart's size, where raising is right: at least
  // RAISE_SIZE_COST or 10% of the pot. A re-raise under 40% of the chart's size costs at least RAISE_TINY_COST or 20% of
  // the pot: it offers every player a cheap price and folds out no one, and the chip model cannot see that.
  var RAISE_SIZE_COST = 0.35, RAISE_TINY_COST = 1.2;
  // preflop, a play the chart never makes (under 3% while one action holds 97%) is at least an Inaccuracy once it costs
  // NEVER_COST: a cheap spot keeps its small cost, but the grade does not call it Good
  var NEVER_COST = 0.15;
  // a preflop chart call that keeps at least this much realized equity over the price is graded Good
  var REAL_MARGIN = 0.03;
  var SETTLE_GAP = 0.12, SETTLE_JAM_GAP = 0.06, SETTLE_PRE_OFF = 0.05, SETTLE_PRE_TOP = 0.85;
  function thresholds(d) {
    var p = Math.max(d.potBB, d.toCall || 0), pre = d.street === 'preflop';
    return { blunder: Math.max(0.45 * p, pre ? 2 : 2.5), mistake: Math.max(0.18 * p, 1) };
  }
  // a grade the numbers settle without the model's guesses about the opponent:
  // postflop, a fold with equity at least 12 points above the price, or a call at least 12 points below it;
  // preflop, a play the chart or Nash range takes under 5% of the time where it takes one action at least 85% (not an approximate chart),
  // and against a shove the equity gap must also be at least 6 points; a deep all in where the chart raises small is settled too
  function settled(d) {
    var po = F(d.factors || [], 'potOdds'), icm = F(d.factors || [], 'icm'), did = d.did.action, need = po ? po.need + (icm ? icm.premium : 0) : 0;
    if (d.street !== 'preflop') {
      if (!po) return false;
      return (did === 'fold' && po.have - need >= SETTLE_GAP) || (did === 'call' && need - po.have >= SETTLE_GAP);
    }
    var hm = findMix(d.mix, did), top = d.mix[0];
    if (d.jamOversize && !d.approx) return true;
    if (!(hm.freq < SETTLE_PRE_OFF && top && top.freq >= SETTLE_PRE_TOP && !d.approx)) return false;
    if (d.chartKind === 'vsJam' && po) return did === 'fold' ? po.have - need >= SETTLE_JAM_GAP : did === 'call' ? need - po.have >= SETTLE_JAM_GAP : true;
    return true;
  }
  // a call, bet or raise that throws away nearly all it puts in: a loss of 75%+ of the chips risked,
  // when those chips are at least 5bb and a tenth of the stack. Graded Blunder whatever the pot size or source.
  function wasted(d, loss) {
    var risk = d.did.addBB || 0, a = d.did.action;
    return a !== 'fold' && a !== 'check' && risk >= 5 && risk >= 0.1 * (d.stack || 0) && loss >= 0.75 * risk;
  }
  // the whole percent the review's bar (mixPct) gives the play made; bets and raises count together
  function shownPct(d) {
    var a = d.did.action, s = 0;
    mixPct(d.mix || []).forEach(function (r) { if (r.m.action === a || (isAgg(a) && isAgg(r.m.action))) s += r.pct; });
    return s;
  }
  // the Estimate's EV (bb) for a bet or raise with its fold share capped at the break-even share: the chips added over
  // the pot before them plus those chips. The lower of the size d.ev quotes and the hero's own size (info.hero).
  // Null when the parts are missing or the EVs come from a solve.
  function foldCappedEV(d) {
    if (d.source === 'Solved' || d.source === 'Library') return null;
    var inf = d.info || {}, bb = (inf.parts && inf.parts.bb) || d.bbChips, out = null;
    if (!(bb > 0)) return null;
    [inf.raise || inf.bet, inf.hero].forEach(function (b) {
      var p = b && b.parts;
      if (!p || !(p.add > 0) || b.fold == null || b.eqVsCall == null) return;
      var f = Math.min(b.fold, p.add / (p.pot + p.add)), v = (f * p.pot + (1 - f) * (b.eqVsCall * p.win * p.R - p.add)) / bb;
      if (out == null || v < out) out = v;
    });
    return out;
  }
  // an EV gap too small to overturn the frequency grade, or to call the spot anything but close: under 1bb or 10% of the pot
  function smallGap(d, v) { return v < Math.max(1, 0.1 * (d.potBB || 0)); }
  function gradeDecision(d) {
    d.wasted = false;
    d.missedBluff = false; d.capped = null; d.freqFloor = false; d.settled = false;
    // the bar and the grade agree. A play under 15% whose EV trails the best play by the trim line comes off the bar
    // first (S.trimMix, the Estimate's own rule), on every path: chart, Estimate, Solved and Library. What the bar
    // still shows is Good below.
    if (d.ev && d.mix && d.mix.length > 1) { var tm = S.trimMix(d.mix, d.ev, { pot: d.potBB || 0, toCall: 0, bb: 1 }); if (tm) d.trim = tm; }
    var hm = findMix(d.mix, d.did.action), heroEV = d.heroEV != null ? d.heroEV : evOf(d.ev, d.did.action), best = null, bestAct = null;
    d.mix.forEach(function (m) { var v = evOf(d.ev, m.action); if (v == null) return; if (m.freq >= GOOD_FREQ || m === d.mix[0]) { if (best == null || v > best) { best = v; bestAct = m.action; } } });
    if (best == null) { best = heroEV || 0; bestAct = d.mix[0] ? d.mix[0].action : d.did.action; }
    var loss = heroEV == null ? 0 : Math.max(0, best - heroEV), evLoss = loss;
    // postflop, a play the baseline almost never makes carries a small cost even when the EV model calls it close:
    // the two estimates disagree, and the mix holds information the EV sketch misses
    if (d.street !== 'preflop' && hm.freq < GOOD_FREQ && d.mix[0]) loss = Math.max(loss, 0.1 * d.potBB * Math.max(0, d.mix[0].freq - hm.freq - 0.1));
    if (loss > evLoss + 0.05 && evLoss < 0.3) { d.freqFloor = true; if (d.mix[0] && d.mix[0].action !== d.did.action) bestAct = d.mix[0].action; }
    if (!isAgg(d.did.action) && isAgg(bestAct) && d.feat && heroEq(d) < 0.35) { loss = Math.min(loss, Math.max(0.3 * d.potBB, 1.2)); d.missedBluff = true; }
    // a call loses at most what it puts in against a fold: the hero can fold on any later street
    d.callCap = false;
    var foldV = evOf(d.ev || {}, 'fold');
    if (d.did.action === 'call' && d.toCall > 0 && foldV != null) {
      var capL = Math.max(0, best - foldV) + Math.min(d.toCall, d.stack || d.toCall);
      if (loss > capL + 0.005) { loss = capL; d.callCap = true; }
    }
    var dTo = d.did.effTo || d.did.to, ref = isAgg(d.did.action) ? sizeRef(d.mix, { action: d.did.action, to: dTo }) : null;
    var sizeOff = !!(ref && dTo && (dTo / ref.to > 1.7 || dTo / ref.to < 0.55));
    // a raise over limpers, compared with the target size at sizeOff's gap. When raising is right, a size that far off
    // costs at least LIMP_SIZE_COST or 10% of the pot: the chip model prices a small raise as if the limpers folded to it.
    d.limpSize = null;
    if (d.limpTo > 0 && d.did.action === 'raise' && d.did.toBB > 0) {
      var lr = d.did.toBB / d.limpTo;
      if (lr < 0.55 || lr > 1.7) {
        d.limpSize = { to: d.limpTo, small: lr < 1 };
        if (hm.freq >= GOOD_FREQ) { sizeOff = true; loss = Math.max(loss, LIMP_SIZE_COST, 0.1 * (d.potBB || 0)); }
      }
    }
    d.raiseSize = null;
    if (!d.limpSize && d.street === 'preflop' && d.did.action === 'raise' && d.did.to > 0 && ref && ref.action === 'raise' && ref.to > 0 && d.raiseCtx) {
      var rr = d.did.to / ref.to;
      if (rr < 0.55 || rr > 1.7) {
        d.raiseSize = { to: ref.toBB, small: rr < 1 };
        if (hm.freq >= GOOD_FREQ) {
          sizeOff = true;
          var fl = Math.max(RAISE_SIZE_COST, 0.1 * (d.potBB || 0));
          if (d.raiseCtx.n >= 1 && rr < 0.4) fl = Math.max(fl, RAISE_TINY_COST, 0.2 * (d.potBB || 0));
          loss = Math.max(loss, fl);
        }
      }
    }
    d.sizeRef = sizeOff ? ref : null;
    var good = hm.freq >= GOOD_FREQ && !sizeOff;
    d.heroFreq = rd(hm.freq, 3); d.bestAction = bestAct; d.bestEV = rd(best, 2); d.heroEVUsed = heroEV == null ? null : rd(heroEV, 2);
    d.evLost = good ? 0 : rd(loss, 2);
    d.cost = rd(loss, 2);
    // a call is graded against the pot it plays for, so a big shove call is not judged by the blinds alone
    d.grade = good ? 'Good' : gradeFor(loss, Math.max(d.potBB, d.toCall || 0), d.street === 'preflop');
    d.never = false;
    if (d.grade === 'Good' && !good && d.street === 'preflop' && hm.freq < 0.03 && d.mix[0] && d.mix[0].freq >= 0.97 && loss >= NEVER_COST) { d.grade = 'Inaccuracy'; d.never = true; }
    if (!good && wasted(d, loss)) { d.grade = 'Blunder'; d.wasted = true; }
    if (d.forceGrade && GRADES.indexOf(d.forceGrade) > GRADES.indexOf(d.grade)) { d.grade = d.forceGrade; d.evLost = Math.max(d.evLost, d.forceLoss || 0); }
    d.sizeOff = !!sizeOff;
    if (d.grade !== 'Good' && d.source !== 'Solved' && d.source !== 'Library') {
      var th = thresholds(d);
      d.settled = settled(d);
      if (d.missedBluff && d.source === 'Estimate' && GRADES.indexOf(d.grade) > 1) { d.grade = 'Inaccuracy'; d.evLost = rd(Math.min(d.evLost, th.mistake - 0.05), 2); d.capped = 'bluff'; }
      else if (d.grade === 'Blunder' && !d.settled && !d.wasted) { d.grade = 'Mistake'; d.evLost = rd(Math.min(d.evLost, th.blunder - 0.05), 2); d.capped = 'estimate'; }
    }
    // the frequency grades against the play while the EV sketch prefers it: the two models disagree, so the play is
    // not called an error. The grade is Good with no EV lost, and the review calls the spot close.
    var hv = evOf(d.ev, d.did.action), bv = bestAct ? evOf(d.ev, bestAct) : null;
    d.evSplit = d.grade !== 'Good' && d.freqFloor && hv != null && bv != null && hv - bv > 0.3 ? rd(hv - bv, 2) : 0;
    if (d.evSplit && d.wasted) d.evSplit = 0;
    // a bet or raise whose EV edge rests on folds above its break-even share is not trusted over the frequency.
    // With the fold share capped there (at the quoted size and at the hero's own), the edge left must not be small
    // (smallGap, which also bounds the frequency cost), or that grade stands with its usual Estimate softening
    d.splitCap = null;
    if (d.evSplit && isAgg(d.did.action)) {
      var cv = foldCappedEV(d);
      if (cv != null && smallGap(d, cv - bv)) { d.evSplit = 0; d.splitCap = rd(cv, 2); }
    }
    if (d.evSplit) { d.grade = 'Good'; d.evLost = 0; d.capped = null; d.settled = false; d.never = false; d.missedBluff = false; }
    // a preflop call off a chart (not a solve) whose realized equity clears the price by REAL_MARGIN is Good:
    // the chart is a rough guide, and the review will not call a priced call an error
    d.realizedOk = false;
    if (d.realEq && d.grade !== 'Good' && !d.wasted && d.realEq.have * d.realEq.r >= d.realEq.need + REAL_MARGIN) {
      d.grade = 'Good'; d.evLost = 0; d.realizedOk = true; d.never = false; d.capped = null; d.evSplit = 0; d.settled = false;
    }
    // the same check against a beginner opener's narrowed range (d.realEq.tell, from the open size): a margin of
    // REAL_MARGIN is Good; a share that just covers the price stops at Inaccuracy
    var rt = d.realEq && d.realEq.tell;
    d.tellReal = false;
    if (rt && d.grade !== 'Good' && !d.wasted) {
      var rtv = rt.have * rt.r;
      if (rtv >= d.realEq.need + REAL_MARGIN) {
        d.grade = 'Good'; d.evLost = 0; d.realizedOk = true; d.realEq.byTell = true; d.never = false; d.capped = null; d.evSplit = 0; d.settled = false;
      } else if (rtv >= d.realEq.need && GRADES.indexOf(d.grade) > 1) {
        d.grade = 'Inaccuracy'; d.evLost = rd(Math.min(d.evLost, thresholds(d).mistake - 0.05), 2); d.capped = 'tell'; d.tellReal = true;
      } else if (rtv >= d.realEq.need) d.tellReal = true;
    }
    // the bar shows the play (any whole percent, after the trim above): it is one of the baseline's plays and never an
    // error. The grade is Good with no EV lost. A size far off the mix's sizes is still graded.
    d.shownPct = shownPct(d); d.shownOk = false;
    if (!sizeOff && !d.forceGrade && d.shownPct > 0 && d.grade !== 'Good') {
      d.grade = 'Good'; d.evLost = 0; d.shownOk = true; d.capped = null; d.wasted = false; d.settled = false; d.never = false; d.missedBluff = false; d.evSplit = 0;
    }
    // the baseline grade, kept apart from any grade against a player's read: Stats, the Coach and the hand header count it
    d.baseGrade = d.grade; d.baseLoss = d.evLost;
    return d;
  }
  // whole percentages for a mix that add up to 100: actions under 1% are dropped, the rest rounded by largest remainder
  function mixPct(mix) {
    var keep = mix.filter(function (m) { return m.freq >= 0.01; }), tot = 0;
    keep.forEach(function (m) { tot += m.freq; });
    if (!tot) return [];
    var rows = keep.map(function (m, k) { var x = m.freq / tot * 100; return { m: m, pct: Math.floor(x), rem: x - Math.floor(x), k: k }; });
    var left = 100; rows.forEach(function (r) { left -= r.pct; });
    rows.slice().sort(function (a, b) { return b.rem - a.rem || a.k - b.k; }).slice(0, left).forEach(function (r) { r.pct++; });
    return rows.filter(function (r) { return r.pct > 0; }).map(function (r) { return { m: r.m, pct: r.pct }; });
  }
  // the bar's whole percent for one mix entry, as a fraction: the text quotes the bar's number, never its own rounding
  function barFreq(d, m) { var r = mixPct(d.mix || []).filter(function (x) { return x.m === m; })[0]; return r ? r.pct / 100 : 0; }
  function topFreq(d) { return d.mix && d.mix[0] ? barFreq(d, d.mix[0]) : 0; }
  // " 92% of the time" for the top play, or '' when the bar shows it at 97% or more
  function topTail(d) { var f = topFreq(d); return f < 0.97 ? ' ' + P('freq', f) + ' of the time' : ''; }
  function mixText(mix) {
    return mixPct(mix).map(function (r) {
      var m = r.m;
      return (isAgg(m.action) ? (m.action === 'allin' ? 'all in' : m.action + (m.sizeLabel ? ' ' + m.sizeLabel : '')) : m.action) + ' ' + tok(r.pct + '%', mathOf('mix', r.pct / 100, 'pct', {}));
    }).join(', ');
  }
  // each bet or raise in the mix gets its short size label (see sizeText)
  function labelMix(d) {
    var sz = szOf(d);
    d.mix.forEach(function (m) { if (isAgg(m.action)) m.sizeLabel = m.to > 0 && d.bbChips ? sizeText(sz, m.action, m.to / d.bbChips, 'short') : ''; });
  }
  function F(factors, kind) { return factors.filter(function (f) { return f.kind === kind; })[0]; }

  function buildDecision(h, seat, e, opts) {
    var res = S.evaluate(h, seat, { n: e.n, heroTo: (e.type === 'bet' || e.type === 'raise') ? e.to : null });
    var bb = h.bb, potBB = (e.potBefore - e.toCall) / bb, did = { action: heroAction(e), to: e.to || 0, add: e.add || 0 };
    did.toBB = rd(did.to / bb, 1); did.addBB = rd(did.add / bb, 1);
    if (isAgg(did.action) && e.street !== 'preflop') did.size = rd(did.add / Math.max(1, e.potBefore), 2);
    // a bet or raise that puts everyone in: what the opponents can match. Past that the chips come back, and every
    // size from there up is the same bet (canCall: what the opponent adds to call it)
    var spc = res.ctx && res.ctx.spec;
    if (isAgg(did.action) && e.street !== 'preflop' && spc && spc.eff != null) {
      var capTo = spc.committed + spc.eff;
      if (did.to >= capTo) did.covers = true;
      if (did.to > capTo) { did.effTo = capTo; did.effToBB = rd(capTo / bb, 1); did.effAddBB = rd((capTo - spc.committed) / bb, 1); did.canCall = rd((capTo - spc.currentBet) / bb, 1); }
    }
    // preflop: the same cap at the biggest stack still in the hand (the effective stack)
    if (isAgg(did.action) && e.street === 'preflop') {
      var out0 = {}, capP = 0;
      h.log.slice(0, e.n).forEach(function (x) { if (x.ev === 'act' && x.type === 'fold') out0[x.seat] = 1; });
      h.order.forEach(function (s) { if (s !== seat && !out0[s]) capP = Math.max(capP, h.players[s].stackStart - h.players[s].anteP); });
      if (capP > 0 && did.to >= capP) did.covers = true;
      if (capP > 0 && did.to > capP) { did.effTo = capP; did.effToBB = rd(capP / bb, 1); did.effAddBB = rd((capP - (e.betBefore - e.toCall)) / bb, 1); did.canCall = rd((capP - e.betBefore) / bb, 1); }
    }
    var mix = res.mix.map(function (m) {
      var o = { action: m.action, size: m.size, to: m.to || 0, freq: m.freq };
      if (isAgg(m.action)) o.toBB = rd(o.to / bb, 1);
      return o;
    });
    var d = { n: e.n, street: e.street, board: e.street === 'preflop' ? [] : S.advance(S.tracker(h), e.n).board.slice(), pot: rd(e.potBefore / bb, 1), potBB: rd(potBB, 1),
      toCall: rd(e.toCall / bb, 1), stack: rd(e.stackBefore / bb, 1), spot: spotLabel(h, seat, e, res), did: did, mix: mix, ev: res.ev, factors: res.factors,
      source: 'Estimate', evBasis: res.evBasis, feat: res.feat || null, info: res.info || null };
    if (e.street === 'preflop' && res.spot) {
      var sp = res.spot, cont = 0;
      d.chartKind = sp.kind; d.approx = !!sp.approx; d.depth = sp.depth;
      d.source = sp.kind === 'push' || sp.kind === 'reshove' || (sp.kind === 'vsJam' && sp.depth <= 15) ? 'Nash' : 'Chart';
      // the share of all hands the chart plays on: opens (or shoves) first in, otherwise continues with
      var first = sp.kind === 'rfi' || sp.kind === 'push' || sp.kind === 'reshove' || sp.kind === 'bbVsLimp' || sp.kind === 'isolate';
      var w = new Float64Array(169); for (var q = 0; q < 169; q++) w[q] = first ? sp.raise[q] : sp.raise[q] + sp.call[q];
      d.chartShare = rd(C.classPercent(w), 3); d.chartFirst = first;
      if (res.cls != null) d.chartIn = rd(w[res.cls], 3);
      if (sp.kind === 'bbVsLimp' || sp.kind === 'isolate') {
        var lim = [], rz = false, hp = h.pos[seat];
        h.log.slice(0, e.n).forEach(function (x) { if (x.ev !== 'act' || x.street !== 'preflop') return; if (x.type === 'raise' || x.type === 'bet') rz = true; else if (x.type === 'call' && !rz && x.seat !== seat) lim.push(h.pos[x.seat]); });
        d.limpers = lim.length;
        // in position: the hero acts after the limpers on later streets (the BB against a lone SB complete, at a full table)
        d.limpIP = (hp !== 'SB' && hp !== 'BB') || (hp === 'BB' && lim.length === 1 && lim[0] === 'SB' && h.order.length > 2);
        d.limpTo = sp.jam || !sp.raiseToBB ? 0 : sp.raiseToBB; // the raise size over the limpers, in bb (none when the raise would be all in)
      }
    }
    if (e.street === 'preflop' && res.spot && (res.spot.kind === 'vsOpen' || res.spot.kind === 'squeeze') && res.cls != null) d.sizeTell = sizeTellAt(h, seat, e, opts, res.cls);
    if (e.street === 'preflop' && res.spot && isAgg(did.action) && ['push', 'reshove', 'vsJam', 'bbVsLimp', 'isolate', 'walk'].indexOf(res.spot.kind) < 0) {
      // the raises and callers before this one, for the size text: the open, callers after it, the last raise, position
      var rz = [], cl = 0, n2 = h.order.length, ord = function (s) { return (s - h.button - 1 + n2) % n2; }, lastS = null;
      h.log.slice(0, e.n).forEach(function (x) { if (x.ev !== 'act' || x.street !== 'preflop' || x.seat === seat) return;
        if (x.type === 'raise' || x.type === 'bet') { rz.push(x.to / bb); lastS = x.seat; } else if (x.type === 'call' && rz.length === 1) cl++; });
      d.raiseCtx = { n: rz.length, open: rz[0] || 0, last: rz[rz.length - 1] || 0, callers: cl, ip: lastS != null && ord(seat) > ord(lastS) && h.pos[seat] !== 'SB' && h.pos[seat] !== 'BB' };
    }
    if (e.street === 'preflop' && res.spot) { var cs = 0; for (var q2 = 0; q2 < 169; q2++) cs += res.spot.call[q2] * C.CLASS_SIZE[q2]; d.chartCall = rd(cs / 1326, 3); if (res.spot.priced) d.priced = res.spot.priced; }
    if (h.coachHints && h.coachHints[e.n]) d.hint = true; // the live coach's hint was shown before this decision
    d.boardStr = C.cardsStr(d.board);
    d.heroIn = rd((e.betBefore - e.toCall) / bb, 2); // the hero's chips already in on this street, in bb
    d.facing = rd(e.betBefore / bb, 2); // the bet the hero faces (street total), in bb
    d.bbChips = bb;
    labelMix(d);
    if (res.info && res.info.hero && isAgg(did.action)) d.heroEV = res.info.hero.evBB;
    // preflop: an all-in where the chart raises small, with deep stacks
    if (e.street === 'preflop' && did.action === 'allin' && mix.some(function (m) { return m.action === 'raise'; }) && e.stackBefore / bb > 40) {
      var r = mix.filter(function (m) { return m.action === 'raise'; })[0];
      d.jamOversize = r; // the cost comes from the chip model (res.info.hero)
    }
    if (e.street === 'preflop' && res.cls != null) d.hand = C.CLASS_NAME[res.cls];
    else if (res.feat) d.hand = res.feat.hand.label;
    // a preflop call off a chart: the realized equity the review quotes, for the price check in gradeDecision
    if (e.street === 'preflop' && did.action === 'call' && d.source === 'Chart' && d.chartKind !== 'vsJam' && d.hand) {
      var po0 = F(res.factors || [], 'potOdds'), icm0 = F(res.factors || [], 'icm');
      // a beginner's open size narrows their range (d.sizeTell): the same share against that range, when it gives more
      var eqT = d.sizeTell && d.sizeTell.eqTell > (po0 ? po0.have : 1) ? d.sizeTell.eqTell : null;
      if (po0 && Math.max(po0.have, eqT || 0) >= po0.need && po0.toCall < 0.5 * d.stack && !(icm0 && icm0.premium > 0.01)) {
        var rq = realizedShare(h, seat, e, d.hand, po0.have);
        d.realEq = { r: rd(rq.r, 3), have: po0.have, need: po0.need, o: { ip: rq.ip, have: po0.have, cut: rq.weak ? 0.1 : !rq.pair && !rq.suited ? 0.04 : 0, k: rq.k } };
        if (eqT != null) { var rqT = realizedShare(h, seat, e, d.hand, eqT); d.realEq.tell = { r: rd(rqT.r, 3), have: eqT, o: { ip: rqT.ip, have: eqT, cut: rqT.weak ? 0.1 : !rqT.pair && !rqT.suited ? 0.04 : 0, k: rqT.k } }; }
      }
    }
    gradeDecision(d);
    if (e.street !== 'preflop' && opts._models) exploitView(h, seat, e, d, opts);
    applyExploit(d);
    setText(h, seat, e, d);
    d.leak = d.baseLeak = leakOf(h, seat, e, d);
    return d;
  }

  // ---------------------------------------------------------------- against this player
  // the review knows each bot's tier and style. Against an easy read (Beginner or Casual tier, or a Calling Station,
  // Maniac or Nit) the grade comes from the EV of each option when that bot plays the way it really plays; against
  // Regular, Shark and Solver the baseline grades and the second view only adds a sentence when the two disagree.
  var STYLE_WORD = { Nit: 'a nit', Rock: 'a rock', TAG: 'a tight-aggressive player', LAG: 'a loose-aggressive player', 'Calling Station': 'a calling station',
    Maniac: 'a maniac', Trappy: 'a trappy player' };
  // the profile the review may use: the read as of this hand (opts.reads, from FF.Reads), or a profile the hero
  // chose (opts.profiles, custom tables and tests). The hidden profile at the seat is never used.
  // facing a beginner's open: the open size against the normal size, and the hero's equity against the range that size
  // leaves (AI.sizeRange) next to the equity against a normal open. Only a known profile counts (a read or a practice setup).
  function sizeTellAt(h, seat, e, opts, cls) {
    if (!AI || !AI.openSize) return null;
    var op = null;
    h.log.slice(0, e.n).forEach(function (x) { if (op == null && x.ev === 'act' && x.street === 'preflop' && (x.type === 'raise' || x.type === 'bet')) op = x.seat; });
    if (op == null || op === seat) return null;
    var pr = profileOf(h, op, opts || {}); if (!pr || pr.tier !== 'Beginner') return null;
    var o = AI.openSize(h, op, e.n); if (!o || !o.kind) return null;
    var f = S.preflopRange(h, op, e.n), eqStd = R.eqVsRange(f)[cls], eqTell = R.eqVsRange(AI.sizeRange(f, o.kind))[cls];
    return { kind: o.kind, seat: op, name: String(h.players[op].name || 'The opener').split(' ')[0], toBB: rd(o.toBB, 1), std: o.std, limpers: o.limpers || 0, eqStd: rd(eqStd, 3), eqTell: rd(eqTell, 3) };
  }
  function sizeTellText(d) {
    var t = d.sizeTell; if (!t) return '';
    var big = t.kind === 'big', hand = d.hand || 'Your hand';
    // with limpers in, the normal size is said: a raise over limpers is small only next to that, not to an open
    var w = AI.tellWords(t);
    return t.name + ' ' + w.did + ' to ' + B('openTo', t.toBB) + '. ' + (t.limpers ? w.normal + bbs(rd(t.std, 1)) + '. ' : '') + w.why
      + ' Their range here is ' + (big ? 'stronger' : 'weaker') + ' than a normal ' + w.noun + '.'
      + ' ' + hand + ' has about ' + P('eqTell', t.eqTell) + ' against it. Against a normal ' + w.noun + ' it has ' + P('eqStd', t.eqStd) + '.';
  }
  function profileOf(h, s, opts) {
    var p = h.players[s], rr = opts.reads && p && opts.reads[p.id];
    if (rr && rr.profile && rr.profile.tier) return { tier: rr.profile.tier, style: rr.profile.style, name: p.name, read: rr };
    var pr = opts.profiles && p && opts.profiles[p.id];
    return pr && pr.tier ? pr : null;
  }
  function modelsFor(h, seat, opts) {
    if (!AI || !AI.model) return null;
    var m = {}, sig = [], any = false;
    h.order.forEach(function (s) {
      if (s === seat) return;
      var pr = profileOf(h, s, opts); if (!pr || !AI.TIERS[pr.tier]) return;
      m[s] = AI.model(pr); m[s].person = (pr.name || h.players[s].name || 'This player').split(' ')[0]; m[s].read = pr.read || null;
      m[s].name = pr.read && pr.read.state === 'prior' ? pr.read.label : m[s].person;
      sig.push(s + pr.tier + pr.style); any = true;
    });
    return any ? { models: m, sig: sig.join('|') } : null;
  }
  function actKind(a) { return isAgg(a) ? 'agg' : a === 'fold' ? 'fold' : 'pass'; }
  function exploitView(h, seat, e, d, opts) {
    var M = opts._models, x = null;
    try { x = S.exploitEvs(h, seat, e.n, M.models, M.sig, isAgg(d.did.action) ? e.to : null); } catch (err) { x = null; }
    if (!x) return;
    var mdl = M.models[x.villain], ev = x.ev, did = d.did.action;
    var heroEV = isAgg(did) && x.info.hero ? x.info.hero.evBB : evOf(ev, did), best = null, bestV = null;
    for (var a in ev) if (bestV == null || ev[a] > bestV) { bestV = ev[a]; best = a; }
    if (isAgg(did) && heroEV != null && heroEV >= bestV) { bestV = heroEV; best = did; }
    if (heroEV == null || bestV == null) return;
    var loss = Math.max(0, bestV - heroEV), lossB = d.cost || 0, thr = Math.max(0.5, 0.1 * d.potBB);
    var bb = d.bestAction ? evOf(ev, d.bestAction) : null;
    var differ = Math.abs(loss - lossB) > thr || (actKind(best) !== actKind(d.bestAction || did) && bb != null && bestV - bb > thr);
    d.exploit = { ev: ev, best: best, bestEV: rd(bestV, 2), heroEV: rd(heroEV, 2), loss: rd(loss, 2), gradedBy: AI.exploitable(mdl.profile) ? 'exploit' : 'baseline',
      differ: differ, name: mdl.name, person: mdl.person, state: mdl.read ? mdl.read.state : 'known', id: h.players[x.villain].id, tier: mdl.tier, style: mdl.style, traits: mdl.traits, eq: rd(x.eq, 3), eqBase: rd(x.eqBase, 3),
      info: { hero: x.info.hero || null, bet: x.info.bet || x.info.raise || null, parts: x.info.parts || null }, rangePct: x.rangePct, basePct: x.basePct };
    d.exploit.who = mdl.read ? mdl.read.line : whoLine(d.exploit);
    // the traits the text may name: a read never says the player calls too much once they have folded to most bets
    d.exploit.says = mdl.read && mdl.read.says ? mdl.read.says : mdl.traits;
  }
  // the exploit view grades: same thresholds, no frequency floor, Blunder only when the numbers settle it
  function applyExploit(d) {
    var x = d.exploit; if (!x) return;
    x.baseGrade = d.grade; x.baseLost = d.evLost;
    // an all in that covers the player, against a size that leaves little of their stack behind: the same bet
    var xb0 = x.info.bet, did0 = d.did.action;
    if (d.did.covers && isAgg(did0) && isAgg(x.best) && x.best !== did0 && xb0 && xb0.to > 0 && !realSmaller(d, xb0.to / (d.bbChips || 1) - (d.heroIn || 0))) { x.best = did0; x.bestEV = x.heroEV; x.loss = 0; }
    else if (d.did.covers && x.best === did0 && xb0 && xb0.to > 0 && !realSmaller(d, xb0.to / (d.bbChips || 1) - (d.heroIn || 0))) { x.bestEV = x.heroEV; x.loss = 0; }
    x.held = false; x.edge = 0; x.grade = null;
    if (x.gradedBy !== 'exploit') return;
    // the baseline's verdict, kept for when the exploit grade does not replace it
    var keep = { grade: d.grade, evLost: d.evLost, cost: d.cost, capped: d.capped, evSplit: d.evSplit, freqFloor: d.freqFloor, missedBluff: d.missedBluff, wasted: d.wasted, bestAction: d.bestAction };
    d.grade = gradeFor(x.loss, Math.max(d.potBB, d.toCall || 0), false);
    d.wasted = d.grade !== 'Good' && wasted(d, x.loss);
    if (d.wasted) d.grade = 'Blunder';
    d.evLost = d.grade === 'Good' ? 0 : x.loss; d.cost = x.loss; d.capped = null; d.evSplit = 0; d.freqFloor = false;
    d.missedBluff = d.missedBluff && d.grade !== 'Good';
    if (d.grade === 'Blunder' && !d.wasted && d.source !== 'Solved' && d.source !== 'Library' && !settled(d)) { d.grade = 'Mistake'; d.evLost = rd(Math.min(d.evLost, thresholds(d).blunder - 0.05), 2); d.capped = 'estimate'; }
    d.bestAction = x.best;
    x.grade = d.grade; x.baseBest = keep.bestAction; x.baseMissed = keep.missedBluff;
    // the exploit grade only credits a play: when it marks the play down, the baseline's grade and loss stand.
    // A play the baseline calls Good stays Good; the gap the read finds is the exploit edge, shown as a soft tag.
    if (d.grade !== 'Good') {
      x.held = true; x.lost = d.evLost;
      if (keep.grade === 'Good') x.edge = rd(x.loss, 2);
      for (var k in keep) d[k] = keep[k];
    }
    // the bar shows the balanced mix; when the grade wants another kind of play, the panel adds this plan under it
    var top = d.mix && d.mix[0] ? d.mix[0].action : null;
    if (top && actKind(top) !== actKind(x.best)) {
      var xb = x.info.bet, unit = function (v) { var r = rd(v, 1); return (r === Math.round(r) ? String(Math.round(r)) : r.toFixed(1)) + 'bb'; };
      var lbl = { fold: 'Fold', check: 'Check', call: 'Call', bet: 'Bet', raise: 'Raise', allin: 'All-in' }[x.best] || x.best;
      if (isAgg(x.best) && xb && xb.to && d.bbChips && x.best !== 'allin') lbl += ' ' + sizeText(szOf(d), x.best, xb.to / d.bbChips, 'long', unit);
      x.plan = { action: x.best, label: lbl };
    }
  }
  // a plain read on the player for this spot, or '' when nothing stands out
  // opts.said: the table read already says the player calls too often; opts.smaller: the note will say a smaller size scores more
  function readLine(d, opts) {
    opts = opts || {};
    var x = d.exploit, t = x.says || x.traits, did = d.did.action, best = x.best, eq = x.gradedBy === 'exploit' ? x.eq : d.feat ? d.feat.eq : 0.5, river = d.street === 'river', facing = d.toCall > 0;
    if (t.calls === 'loose' && isAgg(best) && eq >= 0.45) {
      // an all in already bets as big as it gets: the tip has nothing to add
      if (isAgg(did) && d.did.covers) return '';
      // the read already names the habit: a calling station, or a line that says the player calls too often
      var said = opts.said || x.style === 'Calling Station' || /calling station|calls? (?:too often|too much|a lot)/i.test(x.who || '');
      return (said ? '' : 'This player calls too much. ') + 'Bet for value with more hands, even medium ones like a weak top pair.' + (opts.smaller ? '' : ' Bet bigger with your strong hands.');
    }
    // a hand with value against a balanced range is no bluff, even when this player's range has it beat
    if (t.calls === 'loose' && (isAgg(did) || d.missedBluff) && !isAgg(best) && eq < 0.45 && !valueHand(d)) return 'Against a player who rarely folds, skip the bluff.';
    if (t.bluffs === 'low' && facing && best === 'fold') return 'Against a player who rarely bluffs, a' + (river ? ' river' : '') + ' fold here is fine.';
    if (t.bluffs === 'high' && facing && best === 'call') return 'Against a player who bluffs a lot, call down lighter.';
    if (t.calls === 'tight' && isAgg(best) && eq < 0.45) return 'Against a player who folds too much, bluff more.';
    return '';
  }
  function valueHand(d) { return !!(d.feat && d.feat.eq >= 0.6); }
  // why the exploit's best play is another kind of play than the baseline's: the player's range, from the numbers
  // ('' when the range is not the reason)
  function xWhy(d) {
    var x = d.exploit, top = d.mix && d.mix[0] ? d.mix[0].action : null;
    if (!x || !top || actKind(top) === actKind(x.best) || !d.feat || !(d.feat.eq - x.eq >= 0.1) || d.toCall > 0) return '';
    return 'The hands ' + x.name + ' plays this way are stronger. Against them the hand has only about ' + P('eq', x.eq, { x: true }) + ' equity.';
  }
  // the baseline's own play when the hero's size is one it does not use: "moves all in", "bets half the pot (72.7bb)"
  function baseSize(d) {
    var r = d.sizeOff && d.sizeRef ? d.sizeRef : null, t = d.mix && d.mix[0];
    // a bet short of all in where the baseline moves all in is another play, even inside sizeOff's gap
    if (!r && isAgg(d.did.action) && d.did.action !== 'allin' && !d.did.covers && t && t.action === 'allin' && t.freq >= 0.5) r = t;
    if (!r || !d.bbChips) return '';
    return r.action === 'allin' ? 'moves all in' : verb3(r.action) + ' ' + sizeText(szOf(d), r.action, r.to / d.bbChips, 'long');
  }
  // a size counts as smaller than an all in that covers the opponent only when it leaves a real part of their stack behind
  function realSmaller(d, addBB) { var eff = d.did.effAddBB || d.did.addBB || 0; return !(eff > 0) || addBB <= 0.75 * eff; }
  // a better size is worth naming only when it gains at least 1.5bb and 3% of the pot
  function sizeGain(d, gain) { return gain >= Math.max(1.5, 0.03 * (d.pot || 0)); }
  // the table prior in one sentence: "Players at this table are mostly beginners, who call too often."
  function joinPrior(x, who) {
    var lead = cap(x.name) + ' ', k = who.indexOf('. ' + lead);
    if (x.state !== 'prior' || k < 0) return who;
    var rest = who.slice(k + 2 + lead.length), stop = rest.indexOf('.'), habit = rest.slice(0, stop), tail = rest.slice(stop + 1).trim();
    habit = habit.replace(/^((?:rarely|often|seldom) )?(\w+?)s\b/, '$1$2');
    return who.slice(0, k) + ', who ' + habit + '.' + (tail ? ' ' + tail : '');
  }
  function whoLine(x) {
    var st = STYLE_WORD[x.style] || 'a player', tw = x.tier === 'Beginner' ? 'a beginner' : x.tier === 'Casual' ? 'a casual player' : '';
    return x.name + ' is ' + (tw ? tw + (x.style === 'TAG' ? '' : ' and ' + st) : st) + '.';
  }
  // the sentences the exploit view adds to the review text
  // said: the head already opened with the read sentence
  function exploitText(d, said) {
    var x = d.exploit; if (!x) return '';
    var did = d.did.action, out = [], xb = x.info.bet, xh = x.info.hero;
    // a better size is named only when both plays bet, the gain is worth naming, and (against a covering all in)
    // the size leaves part of the opponent's stack behind
    var bothAgg = !!(isAgg(x.best) && isAgg(did) && xb && xb.to > 0), xbAdd = bothAgg ? xb.to / (d.bbChips || 1) - (d.heroIn || 0) : 0;
    var sizeOk = bothAgg && x.loss > 0.05 && sizeGain(d, x.loss) && (!d.did.covers || realSmaller(d, xbAdd));
    var smaller = !!(sizeOk && x.best === did && xh && xb.to < xh.to);
    var habitSaid = x.gradedBy === 'exploit' && x.state === 'prior' && /calls? too often\./.test(x.who);
    var rl = readLine(d, { said: habitSaid, smaller: smaller });
    if (x.gradedBy === 'exploit') {
      // the player's best play is another kind of play than the baseline's: the text says so, and why when the range explains it
      var top0 = d.mix && d.mix[0] ? d.mix[0].action : null, why = xWhy(d);
      if (!x.differ && !rl && x.baseGrade === d.grade && !(top0 && actKind(top0) !== actKind(x.best))) return '';
      var eq = x.eq;
      // a bluff the player's folds pay for: a loose caller who still folds the hands that missed
      var bluff = isAgg(x.best) && !isAgg(did) && xb && xb.fold != null && eq < 0.45 && !d.sizeFix;
      var who = bluff ? x.who.replace(/ ([^.]*) calls too often\./, function (m, w) { return ' ' + w + ' rarely folds a pair. A hand that missed the board often folds.'; }) : x.who;
      if (habitSaid && !bluff) who = joinPrior(x, who);
      if (!said) out.push(who); if (rl && !(d.sizeFix && d.sizeFix.tend)) out.push(rl);
      if (why) out.push(why);
      if (bluff) {
        var risk = xb.to / (d.bbChips || 1) - (d.heroIn || 0), need = risk > 0 ? risk / (d.potBB + risk) : 0;
        out.push('Against ' + x.name + ', a bet of ' + bbs(risk) + ' gets folds about ' + P('fold', xb.fold) + ' of the time.' + (need > 0 && (d.reason || '').indexOf('needs folds about') < 0 ? ' A bluff this size needs about ' + P('be', need, { bet: risk, pot: d.potBB }) + '.' : ''));
      }
      if (d.sizeFix || d.xSize) { /* the verdict already names the better size */ }
      else if (bothAgg && !sizeOk && x.loss > 0.05) out.push('Against ' + x.name + ', ' + verbIng(did) + ' is worth about ' + B('xev', x.heroEV, xo(d, did)) + '. Other sizes score about the same.');
      else if (sizeOk && x.best === did && xh) out.push('Against ' + x.name + ', a ' + (xb.to > xh.to ? 'bigger' : 'smaller') + ' ' + (did === 'raise' ? 'raise' : 'bet') + ' scores more: about ' + B('xev', x.bestEV, xo(d, x.best)) + ', against ' + B('xev', x.heroEV, xo(d, did)) + ' for yours.');
      else if (x.best !== did && x.loss > 0.05) out.push('Against ' + x.name + ', ' + verbIng(x.best) + ' is worth about ' + B('xev', x.bestEV, xo(d, x.best)) + ' and ' + verbIng(did) + ' about ' + B('xev', x.heroEV, xo(d, did)) + '.'
        + (d.grade === 'Good' && !x.edge ? ' The gap is too small to count as an error.' : ''));
      else out.push('Against ' + x.name + ', ' + verbIng(did) + ' is the best play here, worth about ' + B('xev', x.heroEV, xo(d, did)) + '.');
      if (x.baseGrade !== d.grade && !d.sizeFix) out.push('Against a balanced opponent, this would be ' + (x.baseGrade === 'Good' ? 'fine' : (x.baseGrade === 'Inaccuracy' ? 'an ' : 'a ') + x.baseGrade.toLowerCase()) + '.'
        + (x.baseGrade !== 'Good' && x.baseLost > 0.05 ? ' It would cost about ' + B('cost', x.baseLost) + ' there.' : '') + ' The grade follows ' + (x.state === 'prior' ? 'how ' + x.name + ' plays' : x.name + '\'s real play') + '.');
      return out.join(' ');
    }
    if (!x.differ) return '';
    out.push(x.who);
    out.push('Against ' + x.name + (x.state === 'prior' ? '\'s usual play, ' : '\'s real play, ') +(x.best === did ? verbIng(did) + ' scores best, worth about ' + B('xev', x.heroEV, xo(d, did)) + '.' : x.bestEV - x.heroEV < 0.3 ? verbIng(x.best) + ' and ' + verbIng(did) + ' score about the same.' : verbIng(x.best) + ' scores about ' + B('gain', x.bestEV - x.heroEV) + ' more than ' + verbIng(did) + '.'));
    out.push('The grade still follows the baseline. ' + (x.tier === 'Regular' ? 'A regular plays close to it.' : 'A strong player adjusts to how you play.'));
    return out.join(' ');
  }

  // a play the balanced baseline likes that this player's read would play another way. It stays Good; the gap is the
  // exploit edge. Three parts, in this order: Good by the baseline and the edge with its numbers, why the baseline
  // likes the play, then what to do here
  function exploitFirst(d, dr) {
    var x = d.exploit, did = d.did.action, best = x.best, eq = x.eq, river = d.street === 'river';
    var xb = x.info.bet, xg = x.info.hero || xb, Name = cap(x.name), out = [];
    var base = function (a) { return { allin: 'move all in' }[a] || a; };
    var bluffing = isAgg(did) && eq < 0.45 && !valueHand(d), outs = dr && dr.outs >= 4 && !river;
    // 1. the verdict against the table type, with the numbers
    out.push(d.grade === 'Good' && x.edge > 0 ? 'Good by the baseline. Against ' + x.name + ', ' + verbIng(best) + ' earns about ' + B('gain', x.edge) + ' more.' : d.grade + ' against ' + x.name + '.');
    if (d.feat) out.push(handLine(d.feat) + ' ' + xEqLine(d));
    if (isAgg(did) && xg && xg.fold != null && bluffing) out.push(Name + ' folds to this bet only about ' + P('fold', xg.fold) + ' of the time.');
    else if (isAgg(did) && xg && xg.eqVsCall != null) out.push('When ' + x.name + ' calls, the hand wins ' + (xg.eqVsCall < 0.5 ? 'only ' : '') + 'about ' + P('eqc', xg.eqVsCall) + '.' + (xg.eqVsCall < 0.5 && valueHand(d) ? ' ' + Name + ' calls mostly with better hands.' : ''));
    else if (isAgg(best) && xb && xb.fold != null && eq < 0.45) {
      var risk = xb.to / (d.bbChips || 1) - (d.heroIn || 0), need = risk > 0 ? risk / (d.potBB + risk) : 0;
      out.push('Against ' + x.name + ', a bet of ' + bbs(risk) + ' gets folds about ' + P('fold', xb.fold) + ' of the time.' + (need > 0 ? ' A bluff this size needs about ' + P('be', need, { bet: risk, pot: d.potBB }) + '.' : ''));
    } else if (isAgg(best) && xb && xb.eqVsCall != null) out.push('When ' + x.name + ' calls a bet, the hand wins about ' + P('eqc', xb.eqVsCall) + '.');
    var cost = d.evLost > 0 ? cap(verbIng(did)) + ' cost about ' + B('cost', d.evLost) + '.' : '';
    if (x.loss > 0.05) out.push(cap(verbIng(best)) + ' is worth about ' + B('xev', x.bestEV, xo(d, x.best)) + ', ' + verbIng(did) + ' about ' + B('xev', x.heroEV, xo(d, did)) + (cost ? ': ' + cost.charAt(0).toLowerCase() + cost.slice(1) : '.'));
    else if (cost) out.push(cost);
    // 2. the balanced view, and why the baseline plays it
    var f = shownPct(d) / 100, freq = f >= 0.97 ? 'almost always' : P('freq', f) + ' of the time';
    // the baseline's own size when it does not use the hero's: "betting is fine: the baseline moves all in almost always"
    var bs0 = isAgg(did) ? baseSize(d) : '';
    var size = bs0 ? '' : isAgg(did) && did !== 'allin' && d.did.toBB > 0 ? ' ' + sizeText(szOf(d), did, d.did.toBB, 'short') : '';
    var noun = bs0 ? verbIng(did) : { bet: 'the bet', raise: 'the raise', allin: 'the all-in', check: 'checking', call: 'the call', fold: 'the fold' }[did] || verbIng(did);
    if (x.baseGrade === 'Good') {
      var because = isAgg(did) ? (bluffing ? (river ? ', because a balanced opponent folds often enough to pay for it'
          : ', because the folds it gets plus ' + (outs ? 'your outs' : 'the hand\'s equity') + ' pay for it')
          : ', because worse hands and draws pay to continue')
        : isAgg(best) && eq < 0.45 ? ', because a balanced opponent folds too rarely to pay for a bluff' : '';
      out.push('Against a balanced opponent, ' + noun + ' is fine: the baseline ' + (bs0 || verb3(did) + size) + ' ' + freq + because + '.');
    } else out.push('Against a balanced opponent, this would be ' + (x.baseGrade === 'Inaccuracy' ? 'an ' : 'a ') + x.baseGrade.toLowerCase() + '.');
    // 3. what to do at this table: the table read joined to its habit, then the plan
    var who = x.who, lead = cap(x.name) + ' ';
    var k = who.indexOf('. ' + lead);
    if (x.state === 'prior' && k > 0) {
      var rest = who.slice(k + 2 + lead.length), stop = rest.indexOf('.'), habit = rest.slice(0, stop), tail = rest.slice(stop + 1).trim();
      habit = habit.replace(/^((?:rarely|often|seldom) )?(\w+?)s\b/, '$1$2');
      // the bluff it wants: a loose caller who still folds the hands that missed
      if (!isAgg(did) && isAgg(best) && eq < 0.45 && habit === 'call too often') { habit = 'rarely fold a pair'; tail = ('A hand that missed the board often folds. ' + tail).trim(); }
      who = who.slice(0, k) + ', who ' + habit + '.' + (tail ? ' ' + tail : '');
    }
    out.push(who);
    var rl = readLine(d, { said: x.state === 'prior' && /, who call too often\./.test(who) }), plan;
    if (isAgg(did) && !isAgg(best) && eq < 0.45 && valueHand(d)) plan = cap(base(best)) + ' rather than bet here.';
    else if (isAgg(did) && !isAgg(best) && eq < 0.45) plan = (outs ? 'With nothing but outs, ' : 'With a weak hand, ') + base(best) + ' rather than bluff.';
    else if (rl) plan = cap(rl.replace(/^Against a player who [^,]*, /, ''));
    else plan = cap(base(best)) + ' rather than ' + base(did) + ' here.';
    out.push(plan);
    return out.join(' ');
  }

  // ---------------------------------------------------------------- reasons and the glossary
  // every concept a reason can name, with the phrases that mark it in the text (the review panel makes them tappable)
  var GLOSSARY = {
    mixed: { term: 'mixed spot', phrases: ['mixed spot'], def: 'A spot where the best strategy plays a hand more than one way. Each option the mix uses scores about the same.' },
    potOdds: { term: 'pot odds', phrases: ['pot odds'], def: 'The price of a call against the pot you can win. A 2bb call that brings the pot to 7.5bb must win 2 times in 7.5, about 27%.' },
    mdf: { term: 'minimum defense frequency', phrases: ['minimum defense frequency'], def: 'The share of your range you must keep against a bet so that a pure bluff does not profit at once. Against a bet of B into a pot of P it is P / (P + B).' },
    rangeAdv: { term: 'range advantage', phrases: ['range advantage'], def: 'Your whole range has more equity than the opponent\'s on this board. The player with it can bet more often.' },
    nutAdv: { term: 'nut advantage', phrases: ['nut advantage'], def: 'One range holds more of the very strong hands (two pair or better). That side can bet bigger and bluff more.' },
    valueBet: { term: 'value bet', phrases: ['thin value bet', 'value bet', 'for value'], def: 'A bet you want called, because worse hands call it. A thin value bet wins only a little more than half the time when called.' },
    semiBluff: { term: 'semi-bluff', phrases: ['semi-bluff'], def: 'A bet or raise with a hand that is behind now but can improve. It wins when the opponent folds, and sometimes when called.' },
    bluff: { term: 'bluff', phrases: ['bluff', 'showdown value'], def: 'A bet with a hand that rarely wins at showdown (little showdown value). It profits only when the opponent folds often enough.' },
    protection: { term: 'protection', phrases: ['protection', 'protects'], def: 'Betting a hand that is ahead but can be outdrawn. Draws and weaker hands must pay to see the next card or fold their equity away.' },
    potControl: { term: 'pot control', phrases: ['pot control'], def: 'Checking a medium-strength hand to keep the pot small. Mostly better hands would call a bet.' },
    spr: { term: 'SPR', phrases: ['SPR'], def: 'Stack-to-pot ratio: the chips left behind divided by the pot. With a low SPR, a good hand should usually get all in.' },
    slowPlay: { term: 'slow play', phrases: ['slow play'], def: 'Checking or calling with a strong hand instead of betting or raising. It keeps weaker hands and bluffs in the pot for later streets.' },
    checkRaise: { term: 'check-raise', phrases: ['check-raise'], def: 'Checking, then raising after the opponent bets. It builds the pot with strong hands and draws from out of position.' },
    blockers: { term: 'blockers', phrases: ['blockers', 'block'], def: 'Cards in your hand that the opponent cannot hold. Holding them makes some of their hands less likely.' },
    icm: { term: 'ICM risk premium', phrases: ['ICM risk premium', 'ICM'], def: 'In a tournament the chips you lose are worth more than the chips you win. A call needs that much extra equity on top of the pot odds.' },
    station: { term: 'calling station', phrases: ['calling station'], def: 'A player who calls far too often and rarely raises or bluffs. Bet your good hands bigger against one, and do not bluff.' },
    maniac: { term: 'maniac', phrases: ['maniac'], def: 'A player who bets, raises and bluffs far too often. Call down lighter and let the maniac bet into you.' },
    nit: { term: 'nit', phrases: ['nit'], def: 'A player who plays very few hands and rarely bluffs. When a nit bets big, believe it and fold the hands that only beat a bluff.' },
    nash: { term: 'Nash push/fold', phrases: ['Nash push/fold'], def: 'At 15bb or less, play is close to shove or fold. The Nash ranges are the shoves and calls that no opponent can exploit.' },
    limp: { term: 'limper', phrases: ['limper'], def: 'A player who only calls the big blind before the flop instead of raising. Limpers often hold weak or speculative hands.' },
    realized: { term: 'realized equity', phrases: ['realized equity'], def: 'The share of the pot a hand really wins once later streets bring more bets. Hands out of position, against several players, or with few ways to improve keep less than their raw equity.' },
    position: { term: 'position', phrases: ['out of position', 'in position'], def: 'In position means you act after your opponent on every street after the flop. Out of position means you act first, with less to go on.' },
    dominated: { term: 'dominated', phrases: ['dominated'], def: 'Your hand is dominated when an opponent holds one of your cards with a better second card, such as AJ against J8. When you both hit, you win small pots and lose big ones.' },
    // the words any review line can use: hands, draws, boards, betting lines, seats and numbers
    equity: { term: 'equity', phrases: ['equity'], def: 'Your share of the pot if all the cards were dealt out with no more betting. A hand with 40% equity wins about 4 times in 10.' },
    range: { term: 'range', phrases: ['range'], def: 'All the hands a player could hold after acting the way they did. Good players think about the whole range, not one guessed hand.' },
    ev: { term: 'EV', phrases: ['EV'], def: 'Expected value: what a play wins or loses on average over many tries. The review measures it in big blinds.' },
    broadway: { term: 'Broadway', phrases: ['broadway'], def: 'The cards ten through ace (T, J, Q, K, A). A Broadway hand is two of them, like KQ or AJ.' },
    suited: { term: 'suited', phrases: ['suited'], def: 'Both of your cards share a suit, like K♥ 7♥. Suited hands can make flushes.' },
    offsuit: { term: 'offsuit', phrases: ['offsuit'], def: 'Your two cards are of different suits, like K♣ 7♥. Offsuit hands rarely make flushes.' },
    connector: { term: 'suited connector', phrases: ['suited connector', 'suited one-gapper', 'one-gapper', 'connector'], def: 'Two suited cards next to each other in rank, like 8♠ 7♠. A one-gapper skips a rank, like 8♠ 6♠.' },
    pocketPair: { term: 'pocket pair', phrases: ['pocket pair'], def: 'Two cards of the same rank in your hand, like 7♣ 7♦. It makes a set on about 1 flop in 8.' },
    overcards: { term: 'overcards', phrases: ['overcard'], def: 'Cards higher than every card on the board. Two overcards have no pair yet but can pair up to the best one.' },
    topPair: { term: 'top pair', phrases: ['top pair', 'second pair', 'middle pair', 'bottom pair', 'weak pair'], def: 'A pair made with the highest card on the board. Second pair uses the next card down, and a weak pair a lower one.' },
    overpair: { term: 'overpair', phrases: ['overpair'], def: 'A pocket pair higher than every card on the board, like QQ on J-7-2. It beats any one pair made with a board card.' },
    underpair: { term: 'underpair', phrases: ['underpair', 'pocket pair below the top card'], def: 'A pocket pair lower than the top card on the board, like 66 on K-9-2. Anyone holding a king beats it.' },
    kicker: { term: 'kicker', phrases: ['kicker'], def: 'Your other card when you have a pair. When two players hold the same pair, the higher kicker wins.' },
    set: { term: 'set', phrases: ['set of'], def: 'Three of a kind made with a pocket pair and one matching card on the board. Sets are strong and hard to see coming.' },
    trips: { term: 'trips', phrases: ['trips', 'trip'], def: 'Three of a kind made with one card in your hand and a pair on the board. Another player can hold the same card, which makes the kicker matter.' },
    nuts: { term: 'the nuts', phrases: ['nuts', 'nut flush', 'nut straight'], def: 'The best possible hand on this board (a nut flush is the highest flush it allows). Another hand can still tie the nuts and split the pot.' },
    draw: { term: 'draw', phrases: ['draw', 'drawing'], def: 'A hand that is not made yet but can improve to a strong one, like four cards to a flush. It needs the right card to come.' },
    flushDraw: { term: 'flush draw', phrases: ['nut flush draw', 'flush draw'], def: 'Four cards of one suit, needing a fifth. Nine cards complete it.' },
    straightDraw: { term: 'straight draw', phrases: ['open-ended straight draw', 'open-ended', 'straight draw'], def: 'Four cards toward a straight. An open-ended draw like 9-8-7-6 completes with a card at either end: eight outs.' },
    gutshot: { term: 'gutshot', phrases: ['gutshot'], def: 'A straight draw missing a card in the middle, like 9-8-6-5 needing a 7. Only four cards complete it.' },
    backdoor: { term: 'backdoor draw', phrases: ['backdoor'], def: 'A draw that needs help on both the turn and the river, like three cards of one suit on the flop. It adds a little equity.' },
    outs: { term: 'outs', phrases: ['outs'], def: 'The cards left in the deck that improve your hand to a likely winner. Nine outs on the flop hit by the river about 35% of the time.' },
    showdown: { term: 'showdown', phrases: ['showdown'], def: 'The end of the hand, when the players still in show their cards. The best hand wins the pot.' },
    bluffCatcher: { term: 'bluff-catcher', phrases: ['bluff-catcher', 'bluff-catch'], def: 'A hand that beats only bluffs. It loses to a value bet and wins against a bluff.' },
    open: { term: 'open', phrases: ['open', 'opener', 'first in'], def: 'The first raise before the flop, after everyone before you folded. The opener is the player who made it.' },
    limpIn: { term: 'limp', phrases: ['limp', 'limped pot'], def: 'Calling the big blind before the flop instead of raising. A limped pot is one where nobody raised.' },
    iso: { term: 'iso-raise', phrases: ['iso-raise', 'isolation raise', 'isolate'], def: 'A raise over one or more limpers. It aims to play the pot against the limper alone, often in position.' },
    threeBet: { term: '3-bet', phrases: ['3-bet', '3-bettor', 're-raise'], def: 'The first re-raise before the flop. The big blind counts as the first bet and the open as the second.' },
    fourBet: { term: '4-bet', phrases: ['4-bet', '5-bet'], def: 'A raise over a 3-bet. A 5-bet raises again over that, often all in.' },
    squeeze: { term: 'squeeze', phrases: ['squeeze', 'squeezing'], def: 'A 3-bet after an open and at least one call. The callers rarely hold strong hands, which makes it fold often.' },
    coldCall: { term: 'cold call', phrases: ['cold call'], def: 'Calling a raise with no money in the pot yet on this street.' },
    shove: { term: 'shove', phrases: ['shove', 'shoving', 'reshove', 're-shove', 'jam', 'jamming', 'all in'], def: 'Betting or raising all your chips. A jam means the same.' },
    singleRaised: { term: 'single-raised pot', phrases: ['single-raised pot'], def: 'A pot where one player raised before the flop and the others only called.' },
    multiway: { term: 'multiway', phrases: ['multiway'], def: 'A pot with three or more players. Each hand wins less often, and a bluff has more players to get past.' },
    headsUp: { term: 'heads-up', phrases: ['heads-up'], def: 'Only two players are in the hand.' },
    cbet: { term: 'c-bet', phrases: ['c-bet', 'c-betting'], def: 'A continuation bet: the last raiser before the flop bets again on the flop.' },
    barrel: { term: 'barrel', phrases: ['barrel'], def: 'Betting again on the turn or river after betting the street before. A second bet in a row is a second barrel.' },
    donk: { term: 'lead (donk bet)', phrases: ['donk bet', 'donk', 'lead decision'], def: 'Betting first into the player who raised last on the street before. Players also call it a donk bet.' },
    overbet: { term: 'overbet', phrases: ['overbet', 'overbetting'], def: 'A bet larger than the pot. It suits very strong hands and bluffs, not medium ones.' },
    polar: { term: 'polarised', phrases: ['polarised', 'polarized'], def: 'A range made of very strong hands and bluffs, with few medium hands. Big bets usually come from a polarised range.' },
    capped: { term: 'capped', phrases: ['capped'], def: 'A range with few very strong hands, because the player would have raised those earlier. A capped range struggles against big bets.' },
    texture: { term: 'dry or wet board', phrases: ['dry', 'wet'], def: 'A dry board offers few draws, like K-7-2 in three suits. A wet board offers many, like J-T-8 with two hearts.' },
    suits: { term: 'rainbow board', phrases: ['rainbow', 'two-tone', 'monotone'], def: 'Rainbow means every board card has a different suit. Two-tone has two cards of one suit, and monotone three.' },
    btn: { term: 'BTN', phrases: ['BTN', 'button'], def: 'The button (dealer) seat. It acts last after the flop, which makes it the best seat at the table.' },
    sb: { term: 'SB', phrases: ['SB', 'small blind'], def: 'The small blind posts half a big blind before the cards are dealt. After the flop it acts first.' },
    bb: { term: 'BB', phrases: ['BB', 'big blind'], def: 'The big blind posts one big blind before the cards are dealt. Amounts in bb count big blinds.' },
    utg: { term: 'UTG', phrases: ['UTG', 'UTG1', 'UTG2', 'under the gun'], def: 'Under the gun: the first seat to act before the flop. With the whole table still to act, it plays the fewest hands.' },
    lj: { term: 'LJ', phrases: ['LJ'], def: 'The lojack: the seat two to the right of the cutoff. It plays a few more hands than UTG.' },
    hj: { term: 'HJ', phrases: ['HJ'], def: 'The hijack: the seat two to the right of the button. It opens a bit wider than the earlier seats.' },
    co: { term: 'CO', phrases: ['CO'], def: 'The cutoff: the seat just right of the button. Only the button and the blinds act after it before the flop.' },
    vpip: { term: 'VPIP', phrases: ['VPIP'], def: 'The share of hands a player chooses to put money in before the flop, by calling or raising. A high VPIP means a loose player.' },
    pfr: { term: 'PFR', phrases: ['PFR'], def: 'The share of hands a player raises before the flop. A PFR far below the VPIP means a player who calls a lot.' },
    tag: { term: 'tight-aggressive', phrases: ['tight-aggressive', 'loose-aggressive'], def: 'Tight means playing few hands, loose means playing many. Aggressive players bet and raise more than they call.' },
    rock: { term: 'rock', phrases: ['rock'], def: 'A player who plays very few hands and almost never bluffs. A rock that raises nearly always has a strong hand.' },
    trappy: { term: 'trappy', phrases: ['trappy'], def: 'A player who often checks or calls strong hands to trap you. Their checks are less safe to bet into.' },
    af: { term: 'AF', phrases: ['AF'], def: 'Aggression factor: bets and raises divided by calls after the flop. Above 3 is aggressive, and below 1 is passive.' }
  };
  // links the first mention of each glossary term in one paragraph: the reason's own concepts claim their phrases first,
  // then every other entry. Plurals and -ing/-ed forms count; whole words only; a phrase in capitals (BB, CO, EV) must match its case.
  var termRe = {};
  function linkTerms(text, keys, wrap) {
    var id = (keys || []).join(','), m = termRe[id];
    if (!m) {
      var by = {}, list = [];
      (keys || []).concat(Object.keys(GLOSSARY)).forEach(function (k) {
        if (GLOSSARY[k]) GLOSSARY[k].phrases.forEach(function (p) { var l = p.toLowerCase(); if (!by[l]) { by[l] = { k: k, p: p }; list.push(p); } });
      });
      list.sort(function (a, b) { return b.length - a.length; });
      m = termRe[id] = { by: by, re: new RegExp('\\b(' + list.map(function (p) { return p.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&'); }).join('|') + ')(s|es|ing|ed)?\\b', 'gi') };
    }
    var used = {};
    return text.replace(m.re, function (all, p) {
      var e = m.by[p.toLowerCase()];
      if (!e || used[e.k] || (/^[A-Z0-9]+$/.test(e.p) && p !== e.p)) return all;
      used[e.k] = true;
      return wrap(all, e.k);
    });
  }
  function handDesc(name) {
    var r = 'AKQJT98765432', a = r.indexOf(name[0]), b = r.indexOf(name[1]), s = name[2] === 's';
    if (name.length === 2) return a <= 4 ? 'a big pocket pair' : a <= 7 ? 'a middle pocket pair' : 'a small pocket pair';
    if (a <= 4 && b <= 4) return s ? 'a suited broadway hand' : 'an offsuit broadway hand';
    if (a === 0) return s ? 'a suited ace' : 'an offsuit ace';
    if (s && b - a <= 2) return b - a === 1 ? 'a suited connector' : 'a suited one-gapper';
    return s ? 'a suited hand' : 'an offsuit hand';
  }
  // ---- against limpers: why the chart plays the hand its way, from the position, the number of limpers and the kind of hand
  var RANK_WORD = { A: 'an ace', K: 'a king', Q: 'a queen', J: 'a jack', T: 'a ten', 9: 'a nine', 8: 'an eight', 7: 'a seven', 6: 'a six', 5: 'a five', 4: 'a four', 3: 'a three', 2: 'a two' };
  function handCat(name) {
    var a = 'AKQJT98765432'.indexOf(name[0]);
    if (name.length === 2) return a <= 4 ? 'premium' : a <= 7 ? 'midPair' : 'smallPair';
    if (/^A[KQ]/.test(name) || name === 'AJs' || name === 'KQs') return 'premium';
    return name[2] === 's' ? 'suited' : 'offsuit';
  }
  // the limper text lives in the shared preflop builder (FF.PreWhy), which the drill also uses
  function limpWhy(h, seat, d) {
    return W.limp({ hand: d.hand, pos: h.pos[seat], top: d.mix[0] ? d.mix[0].action : 'check', limpers: d.limpers, ip: d.limpIP });
  }
  // the facts the shared builder needs about a raised pot: the last raiser, the callers after it, position, who closes
  function preCtx(h, seat, e) {
    var n = h.order.length, ord = function (s) { return (s - h.button - 1 + n) % n; }, folded = {}, allin = {}, last = null, matched = {};
    h.log.slice(0, e.n).forEach(function (x) {
      if (x.ev !== 'act' || x.street !== 'preflop') return;
      if (x.type === 'fold') folded[x.seat] = true;
      if (x.type === 'allin') allin[x.seat] = true;
      if (x.type === 'raise' || x.type === 'bet' || (x.type === 'allin' && x.to > (last ? last.to : 0))) { last = x; matched = {}; matched[x.seat] = true; }
      else if (x.type === 'call' || x.type === 'allin') matched[x.seat] = true;
    });
    var live = h.order.filter(function (s) { return s !== seat && !folded[s]; });
    var callers = last ? Object.keys(matched).filter(function (s) { return +s !== last.seat; }).length : 0;
    var ip = live.length > 0 && live.every(function (s) { var a = h.pos[s], b = h.pos[seat]; return postOrd(a) < postOrd(b); });
    var closes = live.every(function (s) { return matched[s] || allin[s]; });
    return { vill: last ? h.pos[last.seat] : null, callers: callers, ip: ip, closes: closes };
  }
  var POST_ORDER = ['SB', 'BB', 'UTG', 'HJ', 'CO', 'BTN'];
  function postOrd(p) { var i = POST_ORDER.indexOf(p); return i < 0 ? 2 : i; }
  var WHY_KIND = { rfi: 'rfi', vsOpen: 'vsOpen', squeeze: 'squeeze', vs3bet: 'vs3bet', vs4bet: 'vs4bet' };
  // why the chart's play beats the hero's (the shared builder), for a preflop decision off the chart
  function preWhy(h, seat, e, d, o) {
    var kind = WHY_KIND[d.chartKind], top = d.mix[0] && d.mix[0].action;
    if (!kind || !d.hand || !top) return { text: '', concepts: [] };
    var c = preCtx(h, seat, e), po = F(d.factors, 'potOdds');
    return W.why({ hand: d.hand, pos: h.pos[seat], kind: kind, did: d.did.action, top: top, vill: c.vill, callers: c.callers, ip: c.ip, closes: c.closes,
      depth: d.depth, need: po ? po.need : 0, saidPrice: !!po, realized: !!(o && o.realized), committed: !!F(d.factors, 'committed'), pct: P });
  }
  function actWords(m) { return m.action === 'allin' ? 'moves all in' : verb3(m.action); }
  function reasonPre(h, seat, d) {
    var out = [], K = [], f = d.factors, po = F(f, 'potOdds'), icm = F(f, 'icm'), hand = d.hand, pos = h.pos[seat], good = d.grade === 'Good';
    var did = d.did.action, kind = d.chartKind, share = d.chartShare, inside = d.chartIn >= 0.5;
    function k(x) { if (K.indexOf(x) < 0) K.push(x); }
    if (good && d.heroFreq < 0.7 && d.mix[1] && d.mix[1].freq >= GOOD_FREQ) {
      out.push('This is a mixed spot. The chart plays ' + hand + ' both ways here, and the options are close.'); k('mixed');
      if (d.limpers && hand) { var lm = limpWhy(h, seat, d); if (lm.text) out.push(lm.text); lm.concepts.forEach(k); }
      return { text: out.join(' '), concepts: K };
    }
    if (!kind || kind === 'walk') return { text: '', concepts: K };
    if (kind === 'vsJam' && po) {
      out.push('The pot odds say a call needs ' + P('need', po.need) + ' equity. ' + hand + ' has about ' + P('have', po.have) + ' against the shoving range.'); k('potOdds');
      if (icm && icm.premium > 0.01) { out.push('The ICM risk premium raises the price to ' + P('needIcm', po.need + icm.premium) + '.'); k('icm'); }
      return { text: out.join(' '), concepts: K };
    }
    var desc = hand + ' (' + handDesc(hand) + ') is ' + (inside ? 'inside' : d.chartIn >= 0.25 ? 'at the edge of' : 'outside') + ' that range.';
    if (kind === 'push' || kind === 'reshove') {
      out.push('At about ' + d.depth + 'bb, the Nash push/fold range ' + (kind === 'push' ? 'from ' + pos + ' shoves' : 'against this raise re-shoves') + ' about ' + P('share', share) + ' of hands. ' + desc); k('nash');
    } else if (kind === 'rfi') out.push('The chart opens about ' + P('share', share) + ' of hands from ' + pos + '. ' + desc);
    else if (kind === 'bbVsLimp' || kind === 'isolate') {
      // a chart that only raises or folds says so, and names the hand's one action
      if (!(d.chartCall > 0.005) && d.mix.length === 1) { out.push('The chart raises about ' + P('share', share) + ' of hands here and folds the rest. ' + hand + ' is ' + (d.mix[0].action === 'fold' ? 'a fold' : 'a raise') + '.'); d.saidAct = true; }
      else out.push('The chart raises about ' + P('share', share) + ' of hands here. ' + desc);
      if (d.limpers && hand) { var lw = limpWhy(h, seat, d); if (lw.text) out.push(lw.text); lw.concepts.forEach(k); }
    }
    else {
      // a priced spot: the share of all hands means little after a small raise, so the line names the hand's action
      if (d.priced && po) { out.push('The pot odds say a call needs ' + P('need', po.need) + ' equity. ' + hand + ' has about ' + P('have', po.have) + ' against the raiser\'s range.'); k('potOdds'); }
      else out.push('The chart continues with about ' + P('share', share) + ' of hands here. ' + desc);
      if (po && !d.priced && !good && (did === 'call' || d.bestAction === 'call')) { out.push('The pot odds say a call needs ' + P('need', po.need) + ' equity. ' + hand + ' has about ' + P('have', po.have) + ' against the raiser\'s range.'); k('potOdds'); }
    }
    return { text: out.join(' '), concepts: K };
  }
  function reasonPost(h, seat, d) {
    // an EV split is Good, but its reason makes the case for the baseline's play
    var out = [], K = [], f = d.factors, good = d.grade === 'Good' && !d.evSplit, did = d.did.action, act = good ? did : d.mix[0] && d.mix[0].freq >= 0.5 ? d.mix[0].action : d.bestAction;
    var po = F(f, 'potOdds'), mdf = F(f, 'mdf'), na = F(f, 'nutAdv'), ra = F(f, 'rangeAdv'), dr = F(f, 'draw'), spr = F(f, 'spr'), bl = F(f, 'blocker');
    var icm = F(f, 'icm'), mw = F(f, 'multiway'), bs = F(f, 'betSize'), info = d.info || {}, bet = isAgg(did) ? (info.hero || info.bet || info.raise) : info.bet;
    var eq = d.feat ? heroEq(d) : 0, hk = d.feat ? d.feat.hand.kind : 'air', outs = dr && d.street !== 'river' ? dr.outs : 0, river = d.street === 'river';
    var checkedFirst = /after checking/.test(d.spot), ipS = / in position/.test(d.spot), oopS = /out of position/.test(d.spot), prem = icm && icm.premium > 0.01 ? icm.premium : 0;
    var items = [], opp = mw ? 'the other ranges' : 'the opponent\'s';
    // each item is one or two sentences with the concepts it names; a Good play keeps only the first item
    function k(x) { var it = items[items.length - 1]; if (it && it.k.indexOf(x) < 0) it.k.push(x); }
    // ctx marks the background items (range and nut advantage): the note puts them last, after the deciding reasons
    function say(s, x, ctx) { items.push({ s: s, k: [], ctx: !!ctx }); if (x) k(x); }
    function done() {
      var back = [];
      (good ? items.slice(0, 1) : items).forEach(function (it, i) { (it.ctx && !(good && i === 0) ? back : out).push(it.s); it.k.forEach(function (x) { if (K.indexOf(x) < 0) K.push(x); }); });
      return { text: out.join(' '), concepts: K, ctx: back.join(' ') };
    }
    // a mixed spot whose two plays include the hero's; the EV lean is named only when the EV sketch itself prefers that play
    var inMix = d.mix[1] && [d.mix[0], d.mix[1]].some(function (m) { return m.action === did || (isAgg(did) && isAgg(m.action)); });
    var lean = d.bestAction && d.bestAction !== did && !d.freqFloor && !d.evSplit && d.heroEVUsed != null && d.bestEV > d.heroEVUsed;
    if (good && d.heroFreq < 0.7 && d.mix[1] && d.mix[1].freq >= GOOD_FREQ && inMix) {
      say('This is a mixed spot. The baseline ' + actWords(d.mix[0]) + ' or ' + actWords(d.mix[1]) + ' here' + ((d.cost || 0) <= Math.max(0.3, 0.06 * d.potBB) ? ', and the options are close.' : '.' + (d.heroFreq < d.mix[0].freq - 0.05 ? ' Your choice is the less common one.' : '') + (lean ? ' The EV estimate leans toward ' + verbIng(d.bestAction) + '.' : '')), 'mixed');
      return done();
    }
    if (po) {
      var need = po.need + prem, cr = checkedFirst ? 'This check-raise' : 'This raise';
      // graded against a player model: quote the equity against how that player bets, the balanced one beside it
      var xq = d.exploit && d.exploit.gradedBy === 'exploit' && !prem && (act === 'fold' || act === 'call');
      if (xq) say(xEqLine(d), 'potOdds');
      else if (act === 'fold') {
        if (prem && po.have >= po.need) say('The ICM risk premium raises the price of a call from ' + P('need', po.need) + ' to ' + P(prem ? 'needIcm' : 'need', need) + '. The hand has about ' + P('have', po.have) + ' against the betting range.', 'icm');
        // "only about" only when the printed figures differ: 20% against 20% reads as a hair short
        else if (po.have < po.need) say('The pot odds say a call needs ' + P('need', po.need) + ' equity. The hand has ' + (pc(po.have) === pc(po.need) ? 'about ' + P('have', po.have) + ' against the betting range, just short of the price.' : 'only about ' + P('have', po.have) + ' against the betting range.'), 'potOdds');
        // "still folds it" only when the baseline's top play is a fold; a fold the baseline rarely makes clears the price
        else if (d.mix[0] && d.mix[0].action === 'fold') say('The pot odds say a call needs ' + P('need', po.need) + ' equity. The hand has about ' + P('have', po.have) + ', but the baseline still folds it at this size.', 'potOdds');
        else say('The pot odds say a call needs ' + P('need', po.need) + ' equity. The hand has about ' + P('have', po.have) + '. That ' + (po.have - po.need < 0.05 ? 'only just clears' : 'clears') + ' the price.', 'potOdds');
      }
      if (act === 'fold') {
        if (!good && did === 'call' && !river && oopS && po.have >= 0.85 * po.need) say('You are out of position, with more streets to play. You act first on each one. A thin call here often has to fold to the next bet.', 'position');
      } else if (act === 'call') {
        if (xq) { /* the equity line above */ }
        else if (po.have >= need) {
          say('The pot odds say a call needs ' + P(prem ? 'needIcm' : 'need', need) + ' equity' + (prem ? ' with the ICM risk premium' : '') + '. The hand has about ' + P('have', po.have) + ' against the betting range.', 'potOdds');
          if (prem) k('icm');
        } else if (mdf && !mw && !lowBluff(d)) say('The hand is short of the price. The baseline still calls with it. Against this size it keeps at least ' + P('mdf', mdf.mdf) + ' of its hands (the minimum defense frequency). Folding more would let the bettor bluff with any two cards.', 'mdf');
        else say('The pot odds say a call needs ' + P(prem ? 'needIcm' : 'need', need) + ' equity. The hand has about ' + P('have', po.have) + ' against the betting range' + (po.have >= 0.85 * need ? ', close to the price.' : '.'), 'potOdds');
        if (!good && did === 'fold' && !river && ipS && !mw) say('You are in position. You act last on the later streets. That makes a close call easier to play.', 'position');
        if (spr && spr.spr <= 1.5 && eq >= 0.4 && !good) say('The SPR is only about ' + spr.spr + '. With so little left behind, this hand should not fold.', 'spr');
      } else if (isAgg(act)) {
        if (po.have >= 0.55) { say((checkedFirst ? 'This is a check-raise for value.' : 'This raise is for value.') + ' The hand has about ' + P('have', po.have) + ' against the betting range.', 'valueBet'); if (checkedFirst) k('checkRaise'); }
        else if (outs >= 8) { say(cr + ' is a semi-bluff. It can win the pot now. When called, the ' + dr.label + ' has ' + outs + ' outs to improve.', 'semiBluff'); if (checkedFirst) k('checkRaise'); }
        else { say('The hand has about ' + P('have', po.have) + ' against the betting range. ' + cr + ' turns it into a bluff.', 'bluff'); if (checkedFirst) k('checkRaise'); }
      }
      return done();
    }
    var evc = bet && bet.eqVsCall != null ? eqcN(bet) : null;
    // graded against one player: the win rate when called is that player's, and the text says whose it is
    var xw = d.exploit && d.exploit.gradedBy === 'exploit' && isAgg(did) ? d.exploit.info.hero || d.exploit.info.bet : null;
    var wc = xw && xw.eqVsCall != null ? xw.eqVsCall : evc, whenC = xw && xw.eqVsCall != null ? 'When ' + d.exploit.name + ' calls' : 'When called';
    // a bet that puts the opponent all in says so, and its win rate follows a colon ("All in for value: when called, ...")
    var cov = isAgg(did) && d.did.covers, lc = function (t) { return t.charAt(0).toLowerCase() + t.slice(1); };
    function covLine(thin, when, eqT) {
      var lead = did === 'allin' ? 'All in ' + (thin ? 'as a thin value bet' : 'for value') : 'Your ' + (did === 'raise' ? 'raise' : 'bet') + ' puts them all in ' + (thin ? 'as a thin value bet' : 'for value');
      return lead + (when ? ': ' + lc(when) + ', you win about ' + eqT + ' of the time.' : '.');
    }
    function vwin(thin, still) { return cov ? covLine(thin, whenC, P('eqc', wc)) : vbet(thin) + ' ' + whenC + ', the hand ' + (still ? 'still ' : '') + 'wins about ' + P('eqc', wc) + ' of the time.'; }
    function vbet(thin) { if (cov) return covLine(thin); return isAgg(did) ? 'Your ' + (did === 'raise' ? 'raise' : 'bet') + ' is a ' + (thin ? 'thin ' : '') + 'value bet.' : thin ? 'Betting here is a thin value bet.' : 'Betting here is for value.'; }
    if (isAgg(act)) {
      if (eq >= 0.6) {
        // graded against one player: that player's win rate picks the sentence, so the text never says "still wins" about a loser
        var xc = !!(xw && xw.eqVsCall != null), ec = xc ? wc : evc;
        // nearly every caller beats it (a weak pair on a multiway river): the bet wins by folds, not for value
        if (!xc && calledTiny(d)) say('The bet wins by folds. It takes the pot at once about ' + P('fold', bet.fold, { base: true }) + ' of the time. When called, the hand wins ' + (evc < 0.01 ? '' : 'only about ') + P('eqc', evc) + ' of the time.', 'bluff');
        else if (xc && wc < 0.5) say('Against a balanced range, your ' + (did === 'raise' ? 'raise' : 'bet') + ' is a value bet. ' + whenC + ', the hand wins only about ' + P('eqc', wc) + ' of the time. ' + cap(d.exploit.name) + ' calls mostly with better hands.', 'valueBet');
        else if (!xc && !river && evc != null && evc < 0.5) say('A bet protects a hand with about ' + P('eq', eq) + ' equity. Weaker hands and draws must pay to see the next card.', 'protection');
        else if (!xc && evc != null && evc < 0.5) say('A bet takes the pot at once about ' + P('fold', bet.fold, { base: true }) + ' of the time. When called, the hand still wins about ' + P('eqc', evc) + '.');
        else if (ec != null && ec < 0.6) say(vwin(true), 'valueBet');
        else if (ec != null) say(vwin(false, true), 'valueBet');
        else say(vbet(false) + ' The hand has about ' + P('eq', eq) + ' equity against the opponent\'s range.', 'valueBet');
        if (!good && na && na.value >= 0.05) say('Your range also has the nut advantage: ' + P('nut', na.mine) + ' strong hands against ' + P('nut', na.theirs) + '.', 'nutAdv', true);
        if (!good && spr && spr.spr <= 1.5) say('The SPR is only about ' + spr.spr + '. With so little left behind, this hand should get all in.', 'spr');
      } else if (outs >= 8) {
        say('A bet is a semi-bluff. It can win the pot now. When called, the ' + dr.label + ' has ' + outs + ' outs to improve.', 'semiBluff');
      } else if (eq < 0.35) {
        say('Checking would rarely win the pot. Betting turns the hand into a bluff.', 'bluff');
        if (na && na.value >= 0.05) say('Your range holds more strong hands (' + P('nut', na.mine) + ' against ' + P('nut', na.theirs) + '). That nut advantage makes the bluff believable.', 'nutAdv', true);
        else if (ra && ra.value >= 0.04 && d.street === 'flop') say('Your range has about ' + P('rangeEq', 0.5 + ra.value) + ' equity against ' + opp + '. That range advantage lets you bet often.', 'rangeAdv', true);
        if (bl && river) say('Your cards also block some of the opponent\'s strong hands.', 'blockers');
      } else if (ra && ra.value >= 0.04 && d.street === 'flop') {
        say('Your range has about ' + P('rangeEq', 0.5 + ra.value) + ' equity against ' + opp + '. That range advantage lets you bet often, even with middling hands.', 'rangeAdv');
      } else if (evc != null && evc >= 0.5) say(vwin(true), 'valueBet');
      else if (!river) say('A bet protects a hand with about ' + P('eq', eq) + ' equity. Weaker hands and draws must pay to see the next card.', 'protection');
      else if (bet && bet.fold != null) say('A bet wins the pot at once about ' + P('fold', bet.fold, { base: true }) + ' of the time. It works as a bluff against better hands.', 'bluff');
      return done();
    }
    // checking
    var strong = hk === 'monster' || hk === 'set' || hk === 'trips' || hk === 'twopair', lead = /lead decision/.test(d.spot);
    if (lead && ra && ra.value <= -0.03) say('The opponent has the range advantage: about ' + P('rangeEq', 0.5 - ra.value) + ' equity against yours. A lead bets into the stronger range.', 'rangeAdv', true);
    else if (lead) say('The opponent was the last to bet or raise. The baseline leaves the betting to that player.');
    if (mw && eq < 0.35 && underTop(d)) say('With ' + (mw.players - 1) + ' opponents, one of them often has ' + topRanks(d.board) + ' and will not fold.', 'bluff');
    else if (outs >= 8 && eq < 0.6) say('Checking with the ' + dr.label + ' is pot control. It keeps the price of the next card low.', 'potControl');
    else if (eq >= 0.35 && evc != null && evc < 0.5) say('Checking is pot control. A bet would win only about ' + P('eqc', evc) + ' of the time when called.', 'potControl');
    else if (eq >= 0.6) say('Checking a hand with about ' + P('eq', eq) + ' equity is a slow play. It keeps the opponent\'s bluffs and weaker hands in the pot.', 'slowPlay');
    else if (eq >= 0.35) say('Checking is pot control with a medium-strength hand (about ' + P('eq', eq) + ' equity).', 'potControl');
    if (!good && isAgg(did) && !river && ipS && /checked to you/.test(d.spot) && eq >= 0.35 && eq < 0.6 && !mw) say('You are in position. A check here ends the street and shows you the next card for free.', 'position');
    else if (bet && bet.fold != null && bs && underTop(d)) {
      var be = bs.amount / (d.potBB + bs.amount);
      // "only" only when the expected folds print lower than the need
      if (bet.fold < be) say('A bluff this size needs folds about ' + P('be', be, { bet: bs.amount, pot: d.potBB }) + ' of the time. The baseline expects ' + (pc(bet.fold) === pc(be) ? 'about the same, ' + P('fold', bet.fold, { base: true }) : 'only about ' + P('fold', bet.fold, { base: true })) + '.', 'bluff');
      else say('The baseline does not bluff with every weak hand. ' + (d.heroFreq != null && d.heroFreq < 0.5 ? 'It checks this one some of the time.' : 'This one is in its checking range.'), 'bluff');
    } else say('The hand has too little equity to bet for value.', 'valueBet');
    var tx = F(f, 'texture');
    if (!good && na && na.value <= -0.05) say('The opponent also has the nut advantage' + (tx && d.street === 'flop' ? ' on this ' + tx.label + ' board' : '') + ': ' + P('nut', na.theirs) + ' strong hands against your ' + P('nut', na.mine) + '.', 'nutAdv', true);
    return done();
  }
  // the board's two highest ranks, for what a caller often holds ("an ace or a king")
  function topRanks(board) {
    var rs = [];
    (board || []).forEach(function (c) { var r = C.cardStr(c)[0]; if (rs.indexOf(r) < 0) rs.push(r); });
    rs.sort(function (a, b) { return 'AKQJT98765432'.indexOf(a) - 'AKQJT98765432'.indexOf(b); });
    return rs.length >= 2 ? RANK_WORD[rs[0]] + ' or ' + RANK_WORD[rs[1]] : rs.length ? RANK_WORD[rs[0]] : 'a pair';
  }
  // the hand's equity for its role and the bluff lines: per opponent in a multiway pot (the chance to beat every range at
  // once understates a strong hand), the plain equity heads-up
  function heroEq(d) { var ft = d.feat; return !ft ? null : ft.eqN != null ? ft.eqN : ft.eq; }
  // the hero's bet almost never wins when called (under CALLED_TINY against each caller): whatever its equity against
  // the whole range, it wins by folds. A straight or better that wins half the time against each range is left out.
  var CALLED_TINY = 0.1;
  function calledTiny(d) {
    var i = d.info || {}, b = isAgg(d.did.action) ? (i.hero || i.bet || i.raise) : null, ft = d.feat;
    return !!(b && b.eqVsCall != null && b.fold != null && ft && eqcN(b) < CALLED_TINY && !(ft.hand.kind === 'monster' && heroEq(d) >= 0.5));
  }
  // weaker than top pair: the hands a caller's top pair beats, and the ones a multiway bluff line can name
  var UNDER_TOP = { air: 1, lowpair: 1, midpair: 1, underpair: 1, board: 1 };
  function underTop(d) { return !d.feat || !!UNDER_TOP[d.feat.hand.kind]; }
  function lowBluff(d) { return !!(d.exploit && d.exploit.traits.bluffs === 'low'); }
  function reasonFor(h, seat, d) {
    var r = d.street === 'preflop' ? reasonPre(h, seat, d) : reasonPost(h, seat, d);
    d.concepts = r.concepts; d.reasonCtx = r.ctx || '';
    return r.text;
  }
  // why a grade stops short of the cost the model shows, and where a frequency-only cost comes from
  function trustNote(d) {
    if (d.capped === 'bluff') return 'This grade stops at Inaccuracy. A bluff\'s value rests on how often the opponent folds, the least certain number in the estimate.';
    if (d.capped === 'estimate') return 'The cost is a rough estimate. Without a solved spot, the grade stops at Mistake.';
    return '';
  }

  // ---------------------------------------------------------------- prose
  // the hand and its job here: a value hand, a draw, a bluff, a bluff catcher or a showdown hand, with its equity
  // (the equity is left out when the reason already gives that number)
  // where the hand ranks among every two cards it could face on this board: { better: distinct hands that beat it, names }.
  // A name is the two ranks (85, 77), or 'a flush' or 'a straight flush' when the suits make the beater. Null when
  // more than two hands beat it and more than two names cover them.
  function nutRank(hole, board) {
    if (!hole || hole.length !== 2 || board.length < 3) return null;
    var st = C.boardState(board), hs = C.evalWith(st, hole[0], hole[1]), dead = new Uint8Array(52), scores = {}, names = [], nb = 0;
    hole.concat(board).forEach(function (c) { dead[c] = 1; });
    for (var i = 0; i < C.NC; i++) {
      var a = C.C1[i], b = C.C2[i];
      if (dead[a] || dead[b]) continue;
      var sc = C.evalWith(st, a, b);
      if (sc <= hs) continue;
      if (!scores[sc]) { scores[sc] = 1; nb++; }
      var cat = C.category(sc), hi = Math.max(a >> 2, b >> 2), lo = Math.min(a >> 2, b >> 2);
      var nm = cat === 8 ? 'a straight flush' : cat === 5 ? 'a flush' : C.RANKS[hi] + C.RANKS[lo];
      if (names.indexOf(nm) < 0) names.push(nm);
      if (nb > 2 && names.length > 2) return null;
    }
    return { better: nb, names: names };
  }
  function nutWords(nr) {
    if (!nr) return null;
    if (!nr.better) return { role: 'the nuts', tail: '' };
    // past third best, only the few names that beat it: several flushes, say, still read as 'Only a flush beats it.'
    var role = nr.better > 2 ? null : (nr.better === 1 ? 'the second-best' : 'the third-best') + ' hand possible';
    if (nr.names.length > 2) return { role: role, tail: '' };
    return { role: role, tail: ' Only ' + nr.names.join(' and ') + (nr.names.length > 1 ? ' beat it.' : ' beats it.') };
  }
  // the holdings that beat the hand right now (every two live cards, not a range; ties and draws aside), named by at most
  // two keys: one card ('the Q♥': every holding with it beats the hand), two ranks ('KK', 'K9'), their suited or offsuit
  // combos ('K9s'), or one exact combo ('Q♥T♥'). Fewest keys first, then the broadest. 'the Q♥ or T♥', or null when the
  // hand is the nuts or more than two keys are needed. Cached by cards and mode: a hand's review asks once per decision.
  var SUIT_SYM = ['♣', '♦', '♥', '♠'], keyCache = {}, keyCacheN = 0;
  function cardName(c) { return C.RANKS[c >> 2] + SUIT_SYM[c & 3]; }
  function handKeys(hole, board, mode) {
    if (!hole || hole.length !== 2 || board.length < 3) return null;
    var ck = mode + ':' + hole.concat(board).join(',');
    if (ck in keyCache) return keyCache[ck];
    if (keyCacheN > 500) { keyCache = {}; keyCacheN = 0; }
    keyCacheN++;
    return (keyCache[ck] = keyCover(hole, board, mode));
  }
  function beatKeys(hole, board) {
    var r = handKeys(hole, board, 'beat');
    return r && r.cv ? keyWords(r.cv) : null;
  }
  // the nuts can still be tied: ' Only another 87 ties it.', ' Any other ten ties it.', ' Other hands can tie it.', or ''
  function tieTail(hole, board) {
    var r = handKeys(hole, board, 'tie');
    if (!r) return '';
    return r.cv ? ' ' + tieWords(r.cv, hole) + ' ties it.' : ' Other hands can tie it.';
  }
  // the cover of the live holdings that beat the hand (mode 'beat') or score the same (mode 'tie'): { cv: one or two keys,
  // or null when more are needed, n: holdings }. Null when there are none. Only the tie search uses rank keys.
  function keyCover(hole, board, mode) {
    var st = C.boardState(board), hs = C.evalWith(st, hole[0], hole[1]), dead = new Uint8Array(52), hit = new Uint8Array(C.NC), B = [];
    var tie = mode === 'tie';
    hole.concat(board).forEach(function (c) { dead[c] = 1; });
    for (var i = 0; i < C.NC; i++) {
      var a = C.C1[i], b = C.C2[i];
      if (dead[a] || dead[b]) continue;
      var sc = C.evalWith(st, a, b);
      if (tie ? sc !== hs : sc <= hs) continue;
      hit[i] = 1; B.push(i);
    }
    if (!B.length) return null;
    // a single-card key holds at most 47 holdings, a rank key at most 178: past two of those, no two keys can cover them
    if (B.length > (tie ? 356 : 94)) return { cv: null, n: B.length };
    // the live holdings of a key: kind 0 a card, 1 two ranks, 2 their suited (s) or offsuit (o) combos, 3 one combo,
    // 4 every live card of one rank (with any other card)
    function members(k) {
      var out = [];
      if (k.kind === 0) { for (var x = 0; x < 52; x++) if (!dead[x] && x !== k.c) out.push(C.comboIndex(k.c, x)); return out; }
      if (k.kind === 3) return [k.i];
      if (k.kind === 4) {
        var seen = new Uint8Array(C.NC);
        for (var s = 0; s < 4; s++) {
          var c = k.r * 4 + s;
          if (dead[c]) continue;
          for (var y = 0; y < 52; y++) {
            if (dead[y] || y === c) continue;
            var j = C.comboIndex(c, y);
            if (!seen[j]) { seen[j] = 1; out.push(j); }
          }
        }
        return out;
      }
      for (var s1 = 0; s1 < 4; s1++) for (var s2 = 0; s2 < 4; s2++) {
        var p = k.hi * 4 + s1, q = k.lo * 4 + s2;
        if (dead[p] || dead[q] || (k.hi === k.lo && s1 >= s2)) continue;
        if (k.kind === 2 && (s1 === s2) !== (k.sub === 's')) continue;
        out.push(C.comboIndex(p, q));
      }
      return out;
    }
    // the keys that hold a holding and match the mode in every live holding they hold
    function keysOf(i) {
      var a = C.C1[i], b = C.C2[i], hi = Math.max(a >> 2, b >> 2), lo = Math.min(a >> 2, b >> 2);
      var ks = [{ kind: 0, c: Math.max(a, b) }, { kind: 0, c: Math.min(a, b) }, { kind: 1, hi: hi, lo: lo }];
      if (hi !== lo) ks.push({ kind: 2, hi: hi, lo: lo, sub: (a & 3) === (b & 3) ? 's' : 'o' });
      ks.push({ kind: 3, i: i });
      if (tie) { ks.push({ kind: 4, r: hi }); if (hi !== lo) ks.push({ kind: 4, r: lo }); }
      return ks.filter(function (k) { k.m = members(k); return k.m.length && k.m.every(function (j) { return hit[j]; }); });
    }
    // every cover has a key with the first holding, and a key with the first holding that key leaves out
    var best = null;
    keysOf(B[0]).forEach(function (k1) {
      var got = new Uint8Array(C.NC);
      k1.m.forEach(function (j) { got[j] = 1; });
      var rest = B.filter(function (j) { return !got[j]; });
      var covers = !rest.length ? [[k1]] : keysOf(rest[0]).filter(function (k2) {
        var g2 = new Uint8Array(C.NC); k2.m.forEach(function (j) { g2[j] = 1; });
        return rest.every(function (j) { return g2[j]; });
      }).map(function (k2) { return [k1, k2]; });
      covers.forEach(function (cv) {
        cv.sort(function (x, y) { return kindOrd(x) - kindOrd(y) || keyRank(y) - keyRank(x); });
        if (!best || coverBefore(cv, best)) best = cv;
      });
    });
    return { cv: best, n: B.length };
  }
  // a rank key is the broadest kind: it sorts before a card
  function kindOrd(k) { return k.kind === 4 ? -1 : k.kind; }
  function keyRank(k) { return k.kind === 0 ? k.c : k.kind === 4 ? k.r : k.kind === 3 ? Math.max(C.C1[k.i], C.C2[k.i]) * 64 + Math.min(C.C1[k.i], C.C2[k.i]) : k.hi * 16 + k.lo; }
  // fewer keys first, then broader kinds key by key
  function coverBefore(a, b) {
    if (a.length !== b.length) return a.length < b.length;
    for (var i = 0; i < a.length; i++) if (a[i].kind !== b[i].kind) return kindOrd(a[i]) < kindOrd(b[i]);
    return false;
  }
  function keyWords(cv) {
    return cv.map(function (k, n) {
      if (k.kind === 0) return (n && cv[0].kind === 0 ? '' : 'the ') + cardName(k.c);
      if (k.kind === 3) { var a = C.C1[k.i], b = C.C2[k.i]; return cardName(Math.max(a, b)) + cardName(Math.min(a, b)); }
      return C.RANKS[k.hi] + C.RANKS[k.lo] + (k.kind === 2 ? k.sub : '');
    }).join(' or ');
  }
  // a tie cover in words, with its opening: 'Only another 87', 'Only 87 or 65', 'Any other ten'. 'another' and 'other'
  // when the hero holds that hand or that rank
  function tieWords(cv, hole) {
    var hi = Math.max(hole[0] >> 2, hole[1] >> 2), lo = Math.min(hole[0] >> 2, hole[1] >> 2), suited = (hole[0] & 3) === (hole[1] & 3);
    var w = cv.map(function (k, n) {
      if (k.kind === 4) return 'any ' + (k.r === hi || k.r === lo ? 'other ' : '') + RANK_LC[k.r];
      if (k.kind === 0) return (n && cv[0].kind === 0 ? '' : 'the ') + cardName(k.c);
      var mine = (k.kind === 1 || (k.kind === 2 && (k.sub === 's') === suited)) && k.hi === hi && k.lo === lo;
      return (mine ? 'another ' : '') + keyWords([k]);
    }).join(' or ');
    return cv[0].kind === 4 ? cap(w) : 'Only ' + w;
  }
  function roleLine(h, seat, d, why, po, mw, best) {
    var ft = d.feat, f = d.factors, dr = F(f, 'draw'), eq = po ? po.have : heroEq(d), did = d.did.action, agg = isAgg(did) || isAgg(best);
    var outs = dr && d.street !== 'river' ? dr.outs : 0, uw = unmark(why), hole = h.players[seat] && h.players[seat].hole;
    var drawy = outs >= 8 && (ft.hand.cat || 0) <= 1 && eq < 0.7;
    // a straight or better that wins half the time against each range is never a bluff or a showdown hand
    var big = ft.hand.kind === 'monster' && heroEq(d) >= 0.5;
    // a bet that nearly every caller beats is a bluff, even with a pair that beats most of the whole range
    var bluffC = !po && !drawy && !big && eq >= 0.35 && calledTiny(d);
    var role = drawy ? 'a draw' : bluffC ? 'a bluff' : big || (po ? po.have >= 0.55 : eq >= 0.6) ? 'a value hand' : eq < 0.35 ? (agg ? 'a bluff' : 'a weak hand') : po ? 'a bluff-catcher' : 'a showdown hand';
    var name = hole && hole.length === 2 ? 'Your ' + C.CLASS_NAME[C.classOfCards(hole[0], hole[1])] : 'Your hand';
    // a value hand at the top of what the board allows says so, and names the few hands that beat it
    var vh = role === 'a value hand' && ft.hand.kind !== 'board', nr = vh ? nutRank(hole, d.board) : null, nw = nutWords(nr);
    if (nw && nw.role) role = nw.role;
    // one or two keys cover every holding that beats it: name them ('Only the Q♥ or T♥ beats it.')
    var bk = vh && !(nr && !nr.better) ? beatKeys(hole, d.board) : null;
    if (bk) nw = { role: nw && nw.role, tail: ' Only ' + bk + ' beats it.' };
    // the nuts can still split the pot: name the hands that tie it ('Only another 87 ties it.')
    if (vh && nr && !nr.better) nw = { role: nw.role, tail: tieTail(hole, d.board) };
    // graded against a player model when facing a bet: the equity line gives that player's number and the balanced one
    var xl = po && d.exploit && d.exploit.gradedBy === 'exploit' && uw.indexOf('against a balanced range') < 0 ? ' ' + xEqLine(d) : '';
    var eqT = xl ? '' : uw.indexOf(pc(eq) + ' equity') >= 0 || uw.indexOf(pc(eq) + ' against') >= 0 ? '' : 'about ' + (po ? P('have', eq) : P('eq', eq, { mw: mw })) + ' equity against ' + (po ? 'the range that bets here' : mw ? 'each other range' : 'the opponent\'s range');
    var lab = ft.hand.label.replace('of its own', 'of your own');
    if (drawy) lab += ' and ' + (/^(a|an|the) /.test(dr.label) ? dr.label : /^nut/.test(dr.label) ? 'the ' + dr.label : an(dr.label)) + ' with ' + outs + ' outs';
    // a bluff with equity against the whole range: that figure is the range's, the callers beat it
    var s2 = bluffC ? (ft.hand.kind === 'board' ? 'Its best five cards are on the board.' : 'It has ' + lab + '.') + (eqT ? ' Against ' + (mw ? 'each other range alone' : 'the opponent\'s whole range') + ', it has about ' + P('eq', eq, { mw: mw }) + ' equity.' : '') + ' Nearly every hand that calls beats it.'
      : ft.hand.kind === 'board' ? 'Its best five cards are on the board.' + (eqT ? ' It has ' + eqT + '.' : '') : 'It has ' + lab + (eqT ? (drawy ? '. Its equity is ' + eqT.replace(/ equity against /, ' against ') : ' and ' + eqT) : '') + '.';
    return name + ' is ' + role + ' here.' + (nw ? nw.tail : '') + ' ' + s2 + xl;
  }
  // short sentences that end on a plain fact; only the deciding factors, with numbers
  function explain(h, seat, e, d) {
    var out = [], f = d.factors, pos = h.pos[seat], did = d.did.action, best = d.grade === 'Good' ? did : d.bestAction, mt = mixText(d.mix);
    if (d.street === 'preflop') return explainPre(h, seat, e, d, f, pos);
    var hand = d.hand, po = F(f, 'potOdds'), mdf = F(f, 'mdf'), rp = F(f, 'rangePct'), dr = F(f, 'draw'), tex = F(f, 'texture'), bs = F(f, 'betSize'), br = F(f, 'bluffRatio');
    var icm = F(f, 'icm'), mw = F(f, 'multiway'), bl = F(f, 'blocker'), na = F(f, 'nutAdv'), ra = F(f, 'rangeAdv');
    var info = d.info || {}, hero = info.hero || info.bet || info.raise;
    var top = d.mix[0] ? d.mix[0].action : did, single = !d.mix[1] || d.mix[1].freq < 0.05;
    var pref = single || d.mix[0].freq >= 0.9 ? 'The baseline ' + verb3(top) + ' here' + topTail(d) + '.' : 'The baseline prefers ' + verbIng(top) + ' here: ' + mt + '.';
    // the reason comes right after the grade word; the fact lines below skip what it already says
    var why = reasonFor(h, seat, d), uw = unmark(why), K = d.concepts, has = function (x) { return K.indexOf(x) >= 0; };
    d.reason = why;
    var dup = why && uw.indexOf('The baseline ' + verb3(top) + ' ') >= 0;
    var sf = d.sizeFix = sizeFix(d), sfw = sf ? sizingWhy(d, sf.frac, tex) : '';
    // graded against the table, not the baseline: the verdict and its numbers first, then the balanced view, then the plan
    var xf = d.exploit;
    // a play the baseline calls Good that the read would play another way: Good first, then the edge against the player
    if (xf && xf.gradedBy === 'exploit' && xf.edge > 0 && d.grade === 'Good' && !sf && !d.evSplit && xf.best !== did && d.feat) {
      d.multiway = !!mw;
      return [exploitFirst(d, dr), mapNote(d), closestNote(d), trustNote(d)].filter(Boolean).join(' ').replace(/about (\uE000[^\uE001]*\uE001)?(over|under) /g, '$1$2 ');
    }
    var head = sf ? d.grade + '. ' + cap(verbIng(sf.noun)) + ' was right. The size was too ' + (sf.bigger ? 'small' : 'big') + '. '
        + (sf.who ? sizeVs(sf, d.exploit.who)
          : 'The baseline ' + (sf.action === 'allin' ? 'moves all in' : verb3(sf.noun) + ' ' + sizeAmt(sf, 'verb')) + ' here.')
        + (d.feat ? ' ' + handLine(d.feat) : '') + (sfw ? ' ' + sfw : '') + (why ? ' ' + why : '')
      : d.evSplit ? d.grade + (smallGap(d, d.evSplit) ? '. This spot is close.' : '. The two models disagree here.') + ' The baseline ' + verb3(top) + ' here' + (topTail(d) || ' almost always') + ', but its EV estimate rates ' + verbIng(did) + ' ' + (d.evSplit < 1 ? 'slightly' : 'about ' + B('split', d.evSplit)) + ' higher.' + (why ? ' The case for ' + verbIng(top) + ': ' + why.charAt(0).toLowerCase() + why.slice(1) : '')
      : d.grade !== 'Good' ? d.grade + '. ' + (why ? why + (dup ? '' : ' ') : '') + (dup ? '' : pref)
      : has('mixed') ? 'Good. ' + why + ' The mix is ' + mt + '.'
      // a size the baseline does not use: the size line below names the baseline's play
      : d.heroFreq >= 0.7 ? 'Good. ' + (baseSize(d) ? why + (d.sizeOff ? '' : (why ? ' ' : '') + 'The baseline ' + baseSize(d) + ' here.') : (why ? why + ' ' : '') + cap(verbIng(did)) + ' is the baseline play.')
      : d.heroFreq >= GOOD_FREQ ? 'Good. ' + (why ? why + ' ' : '') + 'The baseline mixes here: ' + mt + '.'
      : d.exploit && d.exploit.gradedBy === 'exploit' && d.exploit.baseGrade !== 'Good' ? 'Good. ' + (why ? why + (dup ? '' : ' ') : '') + (dup ? '' : pref) + ' ' + cap(verbIng(did)) + (d.exploit.best === did ? ' scores better' : ' is close') + ' against this player.'
      // a play the bar shows under 15%: one of the baseline's plays, the less common one
      : d.shownOk ? 'Good. ' + cap(verbIng(did)) + ' is the baseline\'s less common play here. ' + (why ? why + (dup ? '' : ' ') : '') + (dup ? '' : pref)
      // a play the baseline rarely makes, graded Good: say it is close and why, then how little the baseline's play gains
      : 'Good. ' + cap(verbIng(did)) + ' is close here. ' + (why ? why + (dup ? '' : ' ') : '') + (dup ? '' : pref) + ' '
        + ((d.cost || 0) < 0.1 ? cap(verbIng(top)) + ' scores about the same in EV.' : cap(verbIng(top)) + ' gains only about ' + B('gain', d.cost) + '. That is too small to count as an error.');
    // the hand and what it is here come right after the grade word
    var role = !sf && !d.evSplit && d.feat ? roleLine(h, seat, d, why, po, mw, best) : '';
    if (role) { head = head.replace(/^(Good|Inaccuracy|Mistake|Blunder)\. /, '$1. ' + role + ' '); uw += ' ' + unmark(role); }
    // Good by the baseline, but the read wants another size: the edge comes first, with no mark-down
    var xs = d.xSize = !sf && xf && xf.held && xf.edge > 0 && d.grade === 'Good' && xf.best === did ? sizeFix(d, true) : null;
    if (xf && xf.held && xf.edge > 0 && d.grade === 'Good' && xf.best === did) {
      head = head.replace(/^Good\. /, 'Good by the baseline. Against ' + xf.name + ', ' + (xs ? (xs.action === 'allin' ? 'moving all in' : verbIng(xs.noun) + ' ' + sizeAmt(xs, 'verb')) : verbIng(did) + ' another size')
        + ' earns about ' + B('gain', xf.edge) + ' more. ');
    }
    out.push(head);
    var back = []; // range, nut advantage and texture: last, after the deciding reasons
    var xt = exploitText(d, !!(sf && sf.who));
    if (xt) {
      out.push(xt);
      [['station', 'calling station'], ['maniac', 'maniac'], ['nit', ' nit']].forEach(function (c) { if (xt.indexOf(c[1]) >= 0 && K.indexOf(c[0]) < 0) K.push(c[0]); });
    }
    // graded Good against the player: the line still names the baseline's size, without the baseline's case for it
    var xGood = !!(d.exploit && d.exploit.gradedBy === 'exploit' && d.grade === 'Good');
    if (d.sizeOff && !sf && d.did.size != null && (!xGood || baseSize(d))) {
      var rf = d.sizeRef ? potFrac(d, d.sizeRef) : bs ? bs.size : null, sw = rf != null && !xGood ? sizingWhy(d, rf, tex) : '', szr = szOf(d), rv = did === 'raise';
      var refTo = d.sizeRef ? d.sizeRef.to / d.bbChips : bs ? (d.heroIn || 0) + bs.amount : null, refAct = d.sizeRef ? d.sizeRef.action : rv ? 'raise' : 'bet';
      out.push('You ' + (rv ? 'raised ' : 'bet ') + sizeText(szr, did, d.did.toBB, 'long') + '. The baseline '
        + (refTo != null ? (refAct === 'allin' ? 'moves all in' : verb3(rv ? 'raise' : 'bet') + ' ' + sizeText(szr, rv ? 'raise' : 'bet', refTo, 'long')) : 'uses a different size') + ' here.' + (sw ? ' ' + sw : ''));
    }
    if (mapNote(d)) out.push(mapNote(d));
    if (closestNote(d)) out.push(closestNote(d));
    if (po) {
      out.push('The bet was ' + bbs(d.toCall) + ' into ' + bbs(d.potBB) + '.' + (has('potOdds') || has('icm') || uw.indexOf('A call needs') >= 0 ? '' : ' A call needed ' + P('need', po.need) + ' equity.'));
      var pe = uw.indexOf(pc(po.have)) >= 0 ? '' : 'The hand has about ' + P('have', po.have) + ' equity against the range that bets here.';
      if (!role && (!sf || pe)) out.push(((sf ? '' : handLine(d.feat) + ' ') + pe).trim());
      if (icm && icm.premium > 0.01 && !has('icm')) out.push('The payouts add an ICM premium of ' + P('icm', icm.premium) + '. That raises the equity a call needs to ' + P('needIcm', po.need + icm.premium) + '.');
      if (lowBluff(d)) { /* the bettor rarely bluffs: defending a share of the range does not apply */ }
      else if (mdf && !mw && (did === 'fold' || best === 'fold') && mdf.mdf - mdf.defend > 0.04 && d.street !== 'river') out.push('Against this size the baseline defends ' + P('defend', mdf.defend) + ' of your range. ' + rankLine(rp.pct));
      else if (mdf && !mw && d.street === 'river' && (did === 'fold' || did === 'call')) out.push((has('mdf') ? '' : 'This size asks you to defend ' + P('mdf', mdf.mdf) + ' of your range. ') + rankLine(rp.pct));
      if (dr && dr.outs >= 4 && d.street !== 'river' && uw.indexOf(' outs') < 0) out.push('The ' + dr.label + ' has ' + dr.outs + ' outs.');
      if (isAgg(did) && hero && hero.fold != null) out.push('The raise gets folds about ' + P('fold', hero.fold, { base: true }) + ' of the time.');
    } else {
      var eqs = pc(d.feat ? d.feat.eq : 0);
      // a reason that already gives the win rate when called needs no second equity number
      var pe2 = uw.indexOf(eqs + ' equity') >= 0 || / wins? about [^.]* of the time\./.test(uw) ? '' : 'The hand has about ' + P('eq', d.feat ? d.feat.eq : 0, { mw: mw }) + ' equity against ' + (mw ? 'the other ranges.' : 'the opponent\'s range.');
      if (!role && (!sf || pe2)) out.push(((sf ? '' : handLine(d.feat) + ' ') + pe2).trim());
      if (isAgg(did) || isAgg(best)) {
        if (tex && d.street === 'flop' && (d.reasonCtx || '').indexOf(' ' + tex.label + ' board') < 0) back.push('The board is ' + tex.desc + ', which counts as ' + tex.label + '.');
        if (has('nutAdv') || has('rangeAdv')) { /* the reason already names it */ }
        else if (na && Math.abs(na.value) >= 0.05 && isAgg(best)) back.push(na.value > 0 ? 'Your range has more strong hands here: ' + P('nut', na.mine) + ' against ' + P('nut', na.theirs) + '.'
          : 'The opponent\'s range has more strong hands here: ' + P('nut', na.theirs) + ' against your ' + P('nut', na.mine) + '.');
        else if (ra && Math.abs(ra.value) >= 0.04 && d.street === 'flop') back.push('Your range has ' + P('rangeEq', 0.5 + ra.value) + ' equity against ' + (mw ? 'the other ranges.' : 'the opponent\'s range.'));
      }
      var xg = d.exploit && d.exploit.gradedBy === 'exploit' ? d.exploit.info.hero || d.exploit.info.bet : null;
      if (xg && isAgg(did)) {
        if (d.feat && heroEq(d) < 0.35) out.push(cap(d.exploit.name) + ' folds to this bet about ' + P('fold', xg.fold) + ' of the time.');
        else if (xg.eqVsCall != null && uw.toLowerCase().indexOf('when ' + d.exploit.name.toLowerCase() + ' calls') < 0) out.push('When ' + d.exploit.name + ' calls, the hand wins about ' + P('eqc', xg.eqVsCall) + '.');
      } else if (isAgg(did) && hero && hero.fold != null) {
        var bet = d.did.add / h.bb, be = bet / (d.potBB + bet);
        if (uw.indexOf('needs folds') >= 0 || uw.indexOf(pc(eqcN(hero) || 0) + ' of the time') >= 0) { /* said in the reason */ }
        else if (d.feat && heroEq(d) < 0.35 && underTop(d)) out.push('A bluff this size needs folds about ' + P('be', be, { bet: bet, pot: d.potBB }) + ' of the time. The baseline expects about ' + P('fold', hero.fold, { base: true }) + '.');
        else if (hero.eqVsCall != null) out.push('When called, the hand has about ' + P('eqc', eqcN(hero)) + ' against ' + (mw ? 'each calling range.' : 'the calling range.'));
      } else if (xt && d.exploit.gradedBy === 'exploit' && isAgg(best) && did === 'check') { /* the exploit sentences give the player's fold rate */
      } else if (isAgg(best) && did === 'check' && info.bet) {
        if (uw.indexOf(pc(eqcN(info.bet)) + ' of the time') >= 0 || has('semiBluff') || has('protection')) { /* said in the reason */ }
        else if (d.feat && heroEq(d) >= 0.6 && eqcN(info.bet) >= 0.5) out.push('A bet of ' + betOf(d, bs) + ' gets called by worse hands. It wins about ' + P('eqc', eqcN(info.bet)) + ' when called.');
        else if (d.feat && d.feat.eq >= 0.6) out.push('A bet of ' + betOf(d, bs) + (d.street === 'river' ? ' takes' : ' makes the draws pay. It takes') + ' the pot at once about ' + P('fold', info.bet.fold, { base: true }) + ' of the time.');
        else if (dr && dr.outs >= 8) out.push('The ' + dr.label + ' has ' + dr.outs + ' outs. A bet wins the pot at once about ' + P('fold', info.bet.fold, { base: true }) + ' of the time.');
        else out.push('A bet wins the pot at once about ' + P('fold', info.bet.fold, { base: true }) + ' of the time.' + (d.missedBluff && d.grade !== 'Good' && !d.capped && !d.evSplit ? ' This estimate depends on how often the opponent folds.' : ''));
      } else if (dr && dr.outs >= 8 && d.street !== 'river' && uw.indexOf(' outs') < 0) out.push('The ' + dr.label + ' has ' + dr.outs + ' outs.');
      if (bl && d.street === 'river' && isAgg(did) && heroEq(d) < 0.35 && !has('blockers')) out.push('Your cards block some of the opponent\'s strong hands.');
    }
    if (mw && uw.indexOf(' players in the pot') < 0 && !/With \d+ opponents/.test(uw)) out.push('With ' + mw.players + ' players in the pot, the baseline ' + (underTop(d) ? 'bets and bluffs less.' : 'bets less often.'));
    if (d.reasonCtx) out.push(d.reasonCtx);
    back.forEach(function (x) { out.push(x); });
    if (d.evLost > 0 && d.grade !== 'Good' && sf) out.push(cap(verbIng(sf.noun)) + ' ' + sizeAmt(sf, 'mine') + ' instead of ' + (sf.action === 'allin' ? 'moving all in' : sizeAmt(sf, 'cost')) + ' cost about ' + B('cost', d.evLost) + ' against ' + (sf.who || 'the baseline') + '.');
    else if (d.evLost > 0 && d.grade !== 'Good' && !d.evSplit) out.push(d.exploit && d.exploit.gradedBy === 'exploit' && !d.exploit.held ? cap(verbIng(did)) + ' cost about ' + B('cost', d.evLost) + ' against ' + d.exploit.name + '.' : costLine(d, unmark(out.join(' '))));
    if (trustNote(d)) out.push(trustNote(d));
    return out.join(' ').replace(/about (\uE000[^\uE001]*\uE001)?(over|under) /g, '$1$2 ');
  }
  // the hero bet or raised as the grade wants, at a size that cost enough to mark it down: the better size, and whose play
  // it is better against (null when the grade looks only at the baseline). Baseline grades count a size only past sizeOff's gap;
  // an exploit grade counts any size the player's real play punishes.
  // xs: a Good play whose size the read would change (the exploit edge), named but not marked down
  function sizeFix(d, xs) {
    var did = d.did.action, x = d.exploit, bb = d.bbChips, m = null, who = null;
    if ((d.grade === 'Good' && !xs) || d.street === 'preflop' || !isAgg(did) || !(d.did.to > 0) || !bb || d.evSplit) return null;
    if (x && x.gradedBy === 'exploit' && (!x.held || xs)) { if (!isAgg(x.best) || !(x.loss > 0) || !x.info.bet) return null; m = { action: x.best, to: x.info.bet.to }; who = x.name; }
    else { if (!d.sizeOff || !(d.heroFreq >= GOOD_FREQ) || !d.sizeRef) return null; m = d.sizeRef; }
    var add = m.to / bb - (d.heroIn || 0), mine = d.did.effAddBB || d.did.addBB;
    if (!(m.to > 0) || !(d.pot > 0) || Math.abs(add - mine) < 0.1) return null;
    if (d.did.covers && !realSmaller(d, add)) return null;
    var noun = did === 'raise' || (did === 'allin' && d.toCall > 0) ? 'raise' : 'bet';
    var sf = { action: m.action, noun: noun, add: rd(add, 1), toBB: rd(m.to / bb, 1), frac: add / d.pot, mine: mine, mineTo: d.did.toBB, bigger: add > mine, who: who, sz: szOf(d) };
    if (who) {
      // does the baseline play the same size? its played size nearest the better one, within 15%
      var br = sizeRef(d.mix, { to: m.to }), bAdd = br ? br.to / bb - (d.heroIn || 0) : null;
      sf.baseSame = m.action === 'allin' ? !!(br && br.action === 'allin') : !!(br && br.action !== 'allin' && Math.abs(bAdd / add - 1) <= 0.15);
      sf.base = br ? { action: br.action, noun: noun, add: rd(bAdd, 1), toBB: rd(br.to / bb, 1), frac: bAdd / d.pot, sz: sf.sz } : null;
      sf.baseFine = x.baseGrade === 'Good';
      // the player's tendency, when it is what makes the size better
      var t = x.says || x.traits || {};
      sf.tend = t.calls === 'loose' && sf.bigger ? 'who calls too often' : t.calls === 'tight' && !sf.bigger ? 'who folds too often' : '';
    }
    return sf;
  }
  // an exploit-graded size verdict: whether the baseline plays the same size, then what the player's real play adds
  function sizeVs(sf, read) {
    var who = (read ? read + ' ' : '') + 'Against ' + sf.who + (sf.tend ? ', ' + sf.tend + ',' : '\'s real play,'), better = sf.action === 'allin' ? 'moving all in' : verbIng(sf.noun) + ' ' + sizeAmt(sf, 'verb');
    if (sf.baseSame) return 'The baseline also ' + (sf.action === 'allin' ? 'moves all in' : verb3(sf.noun) + ' ' + sizeAmt(sf, 'verb')) + ' here. ' + who + ' the ' + (sf.action === 'allin' ? 'all-in' : (sf.bigger ? 'bigger ' : 'smaller ') + sf.noun) + ' gains even more.';
    var bal = sf.baseFine ? 'Against a balanced player, ' + verbIng(sf.noun) + ' ' + sizeAmt(sf, 'mine') + ' is fine.'
      : sf.base ? 'The baseline ' + (sf.base.action === 'allin' ? 'moves all in' : verb3(sf.noun) + ' ' + sizeAmt(sf.base, 'verb')) + ' here.' : '';
    return (bal ? bal + ' ' : '') + who + ' ' + better + ' gains more.';
  }
  // the sizes in words. 'verb': "three-quarters of the pot (6.9bb)" / "to 3x (18bb)"; 'cost': the same without "to";
  // 'mine': the hero's size, "a third of the pot (4.6bb)" / "to 2x (13bb)"
  function sizeAmt(sf, mode) {
    var r = sf.noun === 'raise', act = r ? 'raise' : 'bet';
    if (mode === 'mine') return sizeText(sf.sz, act, sf.mineTo, 'long');
    var t = sizeText(sf.sz, act, sf.toBB, 'long');
    return mode === 'cost' ? t.replace(/^to /, '') : t;
  }
  // the Estimate's own bet size in words, for "A bet of ..." lines
  function betOf(d, bs) {
    if (!bs) return 'this size';
    return d.pot > 0 ? sizeWord(bs.amount / d.pot) + ' (' + bbs(bs.amount) + ')' : bbs(bs.amount);
  }
  // the cost sentence; when the EV sketch calls two plays close, the grade comes from the baseline's frequencies instead
  function costLine(d, said) {
    var did = d.did.action;
    var hv = evOf(d.ev, did), bv = evOf(d.ev, d.bestAction), above = hv != null && bv != null && hv - bv > 0.3;
    // the EV edge of a bet or raise that rests on folds past its break-even share (d.splitCap): say so, with that share
    var inf = d.info || {}, hb = inf.hero || inf.raise || inf.bet, hp = hb && hb.parts, bbc = (inf.parts && inf.parts.bb) || d.bbChips || 1;
    var left = d.splitCap != null && bv != null ? (d.splitCap - bv < 0.05 ? 'the edge is gone.' : 'the edge is small.') : '';
    var capT = !(above && left) ? '' : (said || '').indexOf('needs folds') >= 0 || !(hp && hp.add > 0) ? ' Most of that edge comes from folds. Held to the break-even fold rate, ' + left
      : ' Most of that edge comes from folds. A ' + (did === 'bet' ? 'bet' : did === 'allin' ? 'shove' : 'raise') + ' this size breaks even when they fold about '
        + P('be', hp.add / (hp.pot + hp.add), { bet: hp.add / bbc, pot: hp.pot / bbc }) + ' of the time. Held to that, ' + left;
    if (d.freqFloor) return 'The EV estimate rates ' + verbIng(did) + (above ? ' above ' : ' about even with ') + verbIng(d.bestAction) + '.' + capT + ' The grade comes from the baseline\'s frequency: it ' + verb3(did) + ' here ' + (shownPct(d) < 1 ? 'almost never' : 'only ' + P('freq', shownPct(d) / 100) + ' of the time') + '.';
    return cap(verbIng(did)) + ' cost about ' + B('cost', d.evLost) + ' against the baseline.';
  }
  // the raiser is pot-committed: after a call, what they have behind is about the size of the pot
  function commitText(d, cm) {
    return 'After a call they have ' + B('behind', cm.behind) + ' behind, with ' + B('potC', cm.pot) + ' in the pot. They are committed. A call and ' + (d.did.action === 'allin' ? 'an all in' : 'a raise') + ' both get the chips in.';
  }
  function explainPre(h, seat, e, d, f, pos) {
    var out = [], did = d.did.action, ch = F(f, 'chart'), po = F(f, 'potOdds'), icm = F(f, 'icm'), mt = mixText(d.mix), hand = d.hand;
    var approx = ch && ch.approx ? ' This spot uses an approximate chart.' : '';
    var reQ = d.realEq ? (d.realEq.byTell ? d.realEq.tell : d.realEq) : null;
    var mixed = d.mix.length > 1 && d.mix[1].freq >= GOOD_FREQ;
    var why = reasonFor(h, seat, d), K = d.concepts, has = function (x) { return K.indexOf(x) >= 0; }, who = d.source === 'Nash' ? 'The Nash range' : 'The chart';
    d.reason = why;
    var cm = isAgg(did) && d.mix[0] && d.mix[0].action === 'call' ? F(f, 'committed') : null;
    var ls = d.limpSize, lsRight = !!(ls && d.grade !== 'Good' && d.sizeOff), rs = d.raiseSize, rsRight = !!(rs && d.grade !== 'Good' && d.sizeOff);
    // "right" only when raising is the chart's top play. In a call-or-raise mix led by the call, raising is one option.
    var rRight = d.mix[0] && d.mix[0].action === 'raise' ? 'Raising was right.' : 'Raising is one of the chart\'s plays.';
    if (lsRight) out.push(d.grade + '. ' + rRight + ' The size was too ' + (ls.small ? 'small' : 'big') + '. ' + limpSizeText(d, false) + (why ? ' ' + why : '') + approx);
    else if (rsRight) out.push(d.grade + '. ' + rRight + ' The size was too ' + (rs.small ? 'small' : 'big') + '. ' + raiseSizeText(d, false) + (why ? ' ' + why : '') + approx);
    else if (d.realizedOk && d.mix[0]) out.push('Good. Calling ' + hand + ' is close here. ' + who + ' ' + chartVerb(d.mix[0]) + ' it' + topTail(d) + '. The price is good enough for its realized equity. '
      + hand + ' keeps ' + tok(realWords(reQ.r), mathOf('realize', reQ.r, 'pct', reQ.o)) + ' of its ' + (d.realEq.byTell ? P('eqTell', reQ.have) + ' equity against ' + d.sizeTell.name + '\'s range' : P('have', reQ.have) + ' equity') + '. That is more than the ' + P('need', d.realEq.need) + ' the call needs.' + (approx || ' The chart is a rough guide, not a solve.'));
    else if (cm && d.grade === 'Good' && isAgg(did) && d.mix[0]) out.push('Good. ' + (why ? why + ' ' : '') + who + ' ' + chartVerb(d.mix[0]) + ' ' + hand + '. '
      + commitText(d, cm) + ' ' + cap(verbIng(did)) + ((d.cost || 0) < 0.1 ? ' scores about the same.' : ' costs only about ' + B('gain', d.cost) + '. That is too small to count as an error.') + approx);
    else if (d.shownOk && d.mix[0]) out.push('Good. ' + cap(verbIng(did)) + ' ' + hand + ' is ' + (d.source === 'Nash' ? 'the Nash range\'s' : 'the chart\'s') + ' less common play here. ' + (why ? why + ' ' : '')
      + who + ' ' + chartVerb(d.mix[0]) + ' it' + topTail(d) + '.' + approx);
    else if (d.grade === 'Good' && d.heroFreq < GOOD_FREQ && !has('mixed') && d.mix[0]) out.push('Good. ' + cap(verbIng(did)) + ' ' + hand + ' is close here. ' + (why ? why + ' ' : '')
      + who + ' ' + chartVerb(d.mix[0]) + ' it. ' + cap(verbIng(d.mix[0].action)) + ((d.cost || 0) < 0.1 ? ' scores about the same.' : ' gains only about ' + B('gain', d.cost) + '. That is too small to count as an error.') + approx);
    else if (d.grade === 'Good') out.push('Good. ' + (has('mixed') ? why + ' The mix is ' + mt + '.'
      : why ? why + (d.saidAct && !mixed ? '' : ' ' + who + ' ' + (mixed ? 'mixes it: ' + mt + '.' : (chartRaiseWords(d, 'it') || chartVerb(d.mix[0]) + ' it here') + '.'))
      : mixed ? 'The chart mixes ' + hand + ' here: ' + mt + '.' : 'The chart ' + (chartRaiseWords(d, hand) || chartVerb(d.mix[0]) + ' ' + hand + ' here') + '.') + approx);
    else {
      var realizedNext = !!(po && did === 'call' && !d.realizedOk && po.have >= po.need && ch && ch.chart !== 'vsJam' && po.toCall < 0.5 * d.stack && !(icm && icm.premium > 0.01));
      var pw = preWhy(h, seat, e, d, { realized: realizedNext });
      pw.concepts.forEach(function (x) { if (!has(x)) K.push(x); });
      if (valueJam(d, po)) pw.text = ''; // the jam line below gives the reason
      out.push(d.grade + '. ' + (why ? why + ' ' : '') + 'You ' + verbPast(did) + ' ' + hand + '.' + (d.saidAct && !mixed ? '' : ' ' + who + ' ' + (mixed ? 'mixes it: ' + mt : chartVerb(d.mix[0]) + ' it' + topTail(d)) + '.') + (pw.text ? ' ' + pw.text : '') + approx);
    }
    if (ls && !lsRight) out.push(limpSizeText(d, true));
    if (rs && !rsRight && d.grade !== 'Good') out.push(raiseSizeText(d, true));
    if (d.sizeTell) out.push(sizeTellText(d));
    if (d.priced) out.push(pricedText(d));
    if (d.never) out.push('The chart never ' + ({ call: 'calls with', raise: 'raises', allin: 'moves all in with', fold: 'folds', check: 'checks' }[did] || 'plays') + ' ' + hand + ' here. The cost is small, but the play is still an error.');
    if (d.jamOversize) out.push(valueJam(d, po) || 'Moving all in risks ' + bbs(d.stack) + ' where the chart raises to ' + bbs(d.jamOversize.toBB) + '. ' + jamWhy(d, po));
    if (po && !isAgg(did) && !d.realizedOk && (ch.chart === 'vsJam' || po.toCall >= 0.25 * d.stack || d.grade !== 'Good' || d.heroFreq < GOOD_FREQ)) {
      out.push('The call was ' + bbs(po.toCall) + ' into ' + bbs(d.potBB + po.toCall) + '.' + (has('potOdds') ? '' : ' A call needed ' + P('need', po.need) + ' equity.'));
      if (!has('potOdds')) out.push(hand + ' has about ' + P('have', po.have) + ' against the raiser\'s range.');
      if (did === 'call' && d.grade !== 'Good' && po.have >= po.need && ch.chart !== 'vsJam' && po.toCall < 0.5 * d.stack && !(icm && icm.premium > 0.01)) out.push(realizedText(h, seat, e, hand, po));
      if (did === 'call' && d.tellReal && d.realEq && d.realEq.tell && d.sizeTell) out.push('Against ' + d.sizeTell.name + '\'s weaker range it keeps '
        + tok(realWords(d.realEq.tell.r), mathOf('realize', d.realEq.tell.r, 'pct', d.realEq.tell.o)) + ' of ' + P('eqTell', d.realEq.tell.have) + '. That just covers the ' + P('need', d.realEq.need) + ' the call needs.' + (d.capped === 'tell' ? ' The error is small.' : ''));
    }
    if (icm && icm.premium > 0.01 && !has('icm')) out.push('The payouts add an ICM premium of ' + P('icm', icm.premium) + '. ' + (isAgg(did) ? 'Losing the all-in costs more than the chip count shows.' : 'A call needs that much more equity than the chips alone suggest.'));
    if (d.evLost > 0) out.push('The estimated cost is ' + B('cost', d.evLost) + '.');
    if (trustNote(d)) out.push(trustNote(d));
    var txt = out.join(' ').replace(/about (\uE000[^\uE001]*\uE001)?(over|under) /g, '$1$2 ');
    if (ls) { if (/out of position|in position/.test(txt) && !has('position')) K.push('position'); if (/limper/.test(txt) && !has('limp')) K.push('limp'); }
    if (/realized equity/.test(txt) && !has('realized')) K.push('realized');
    if (/realized equity/.test(txt) && /out of position|in position/.test(txt) && !has('position')) K.push('position');
    return txt;
  }
  // a preflop call with enough raw equity that the chart still folds: why the hand keeps less of that equity
  // (position after the flop, the number of players, the hand type), with a rough share. The share follows the
  // realization the preflop model uses (0.82 out of position, 0.95 in position, less for weak equity), less again for
  // offsuit hands without a high card and for each extra player.
  function realizedShare(h, seat, e, hand, have) {
    var n = h.players.length, ord = function (s) { return (s - h.button - 1 + n) % n; };
    var opp = {};
    h.log.slice(0, e.n).forEach(function (x) { if (x.ev === 'act' && x.street === 'preflop' && x.seat !== seat && (x.type === 'raise' || x.type === 'call' || x.type === 'allin')) opp[x.seat] = true; });
    var seats = Object.keys(opp).map(Number), k = Math.max(1, seats.length);
    var ip = seats.length > 0 && seats.every(function (s) { return ord(s) < ord(seat); });
    var hs = String(hand || ''), pair = hs.length >= 2 && hs[0] === hs[1], suited = /s$/.test(hs), high = /^[AKQ]/.test(hs);
    var gap = pair ? 0 : Math.abs('23456789TJQKA'.indexOf(hs[0]) - '23456789TJQKA'.indexOf(hs[1]));
    var weak = !pair && !suited && !high && gap >= 2;
    var r = Math.min(1.1, Math.max(0.6, (ip ? 0.95 : 0.82) + 0.4 * (have - 0.5)));
    if (weak) r -= 0.1; else if (!pair && !suited) r -= 0.04;
    r *= Math.pow(0.88, k - 1);
    return { r: r, k: k, ip: ip, hs: hs, pair: pair, suited: suited, high: high, weak: weak };
  }
  function realWords(r) { return r >= 0.9 ? 'nearly all' : r >= 0.7 ? 'about three quarters' : r >= 0.6 ? 'about two thirds' : r >= 0.45 ? 'about half' : 'less than half'; }
  function realizedText(h, seat, e, hand, po) {
    var rs = realizedShare(h, seat, e, hand, po.have), r = rs.r, k = rs.k, ip = rs.ip, hs = rs.hs, pair = rs.pair, suited = rs.suited, high = rs.high, weak = rs.weak;
    var share = realWords(r);
    var who = k === 1 ? 'one player' : k === 2 ? 'two players' : k + ' players';
    var out = ['Equity alone does not make the call good. What counts is realized equity, the part of it the hand wins once more bets come.'];
    if (k > 1) out.push('With ' + who + ' already in, the hand must beat more than one range.');
    var HN = { A: 'ace', K: 'king', Q: 'queen' };
    if (weak) out.push(hs + ' is offsuit with no high card. It misses most flops. When it pairs, a better pair is often out there.');
    else if (!pair && !suited && high) out.push(hs + ' is offsuit. When it pairs the ' + HN[hs[0]] + ', the raiser often has a better kicker.');
    else if (!pair && !suited) out.push(hs + ' is offsuit. It makes fewer flushes and straights than a suited hand.');
    var lead = ip ? 'In position' : 'Out of position';
    out.push(lead + ', ' + hs + ' keeps only ' + tok(share, mathOf('realize', r, 'pct', { ip: ip, have: po.have, cut: weak ? 0.1 : !pair && !suited ? 0.04 : 0, k: k })) + ' of that ' + P('have', po.have) + '.' + (po.have * r < po.need ? ' That falls short of the ' + P('need', po.need) + ' the call needs.' : po.have * r < po.need + 0.05 ? ' That leaves almost no margin over the ' + P('need', po.need) + ' the call needs.' : ''));
    return out.join(' ');
  }
  // a raise over limpers far from the target size: the size it should be and why (also: the action was wrong too)
  function limpSizeText(d, also) {
    var ls = d.limpSize, n = d.limpers || 1, ip = d.limpIP, out = [];
    out.push(also ? 'Your raise to ' + bbs(d.did.toBB) + ' was also too ' + (ls.small ? 'small' : 'big') + '.' : 'You raised to ' + bbs(d.did.toBB) + '.');
    var solo = d.chartKind === 'bbVsLimp' && n === 1 && ip;
    out.push('Over ' + (n === 1 ? 'one limper' : n + ' limpers') + (ip ? '' : ' out of position') + ', a raise should go to about ' + B('size', ls.to, { src: 'The preflop chart\'s sizing rule over limpers.', note: 'The rule uses a set multiple of the big blind, plus one big blind for each limper.' })
      + (solo ? '.' : ': 4bb, plus 1bb per limper' + (ip ? '.' : ', plus 1bb for being out of position.')));
    if (ls.small) out.push('A small raise offers the limpers a cheap call.', ip ? 'It plays like a limp that costs more, with a bigger pot against several players.' : 'It plays like a check that costs more. It also builds a bigger pot that you play out of position.');
    else out.push('A raise this big risks a lot to win a small pot.', handCat(d.hand || 'xx') === 'premium' ? 'Worse hands fold, and your strong hand wins only what is in the middle.' : 'The hands that call it are mostly ones that beat you.');
    return out.join(' ');
  }
  // a preflop raise far from the chart's size: the size it should be and why (also: the action was wrong too)
  function raiseSizeText(d, also) {
    var rs = d.raiseSize, c = d.raiseCtx || {}, out = [], hand = d.hand || 'this hand';
    out.push(also ? 'Your raise to ' + bbs(d.did.toBB) + ' was also too ' + (rs.small ? 'small' : 'big') + '.' : 'You raised to ' + bbs(d.did.toBB) + '.');
    var near = function (x) { return x > 0 && Math.abs(x / rs.to - 1) < 0.12; }, where = c.ip ? 'In position' : 'Out of position';
    if (!c.n) out.push('An open from here should go to about ' + B('size', rs.to) + '.');
    else if (c.n === 1) {
      var mult = c.ip ? 3 : 4, rule = c.open * mult + c.callers * c.open, what = c.callers ? 'a squeeze' : 'a 3-bet';
      out.push(where + ' over an open' + (c.callers ? (c.callers === 1 ? ' and one caller' : ' and ' + c.callers + ' callers') : '') + ', ' + what + ' should go to about ' + B('size', rs.to) + '.');
      if (near(rule)) out.push('That is ' + mult + 'x the open' + (c.callers ? ', plus 1x for ' + (c.callers === 1 ? 'the caller' : 'each caller') : '') + '.');
    } else {
      out.push('A ' + (c.n === 2 ? '4-bet' : 're-raise') + ' here should go to about ' + B('size', rs.to) + '.');
      if (c.n === 2 && near(c.last * 2.2)) out.push('That is about 2.2x the 3-bet.');
    }
    var many = c.n === 1 && c.callers > 0;
    if (rs.small) {
      out.push(many ? 'A small raise gives both players a cheap price to call.' : c.n ? 'A small raise gives the raiser a cheap price to call or raise again.' : 'A small open gives the blinds a cheap price to call.');
      if (c.n && !c.ip) out.push('It builds a bigger pot that you play out of position with ' + hand + '.');
      else if (c.n) out.push('It builds a bigger pot against more hands.');
      if (c.n) out.push('It does not fold anyone out.');
    } else out.push('A raise this big risks a lot to win a small pot.', handCat(d.hand || 'xx') === 'premium' ? 'Worse hands fold, and your strong hand wins only what is in the middle.' : 'The hands that call it are mostly ones that beat you.');
    return out.join(' ');
  }
  // facing a raise far under the chart's size: the chart was built for another price, and the grade uses pot odds
  function pricedText(d) {
    var p = d.priced;
    return 'The chart is built for a ' + (p.what || 'raise') + ' to about ' + B('size', p.std, { src: 'The preflop chart, built for this size.', note: 'The chart ranges assume a raise of this size.' }) + '. This one was ' + bbs(p.faced) + '. At this price the chart uses the pot odds instead. The grade is less sure here.';
  }
  function rankLine(pct) {
    if (pct <= 0.5) return 'Your hand is in the top ' + P('rank', Math.max(0.01, pct), { top: true }) + ' of your range.';
    return 'About ' + P('rank', Math.min(0.99, pct)) + ' of your range is stronger than this hand.';
  }
  // the chart's raise with its size and the rule behind it: "3-bets it to about 20.4bb, four times the open, since
  // you are out of position". The rule is said only when the size matches it. Null when the chart does not raise.
  var TIMES = { 2: 'twice', 3: 'three times', 4: 'four times', 5: 'five times' };
  function chartRaiseWords(d, obj) {
    var m = d.mix && d.mix[0];
    if (!m || m.action !== 'raise' || !(m.to > 0) || !d.bbChips || d.street !== 'preflop') return null;
    var to = rd(m.to / d.bbChips, 1), near = function (x) { return x > 0 && Math.abs(x / to - 1) < 0.12; }, c = d.raiseCtx;
    if (d.limpTo > 0) {
      var n = d.limpers || 1, rule = 4 + n + (d.limpIP ? 0 : 1), solo = d.chartKind === 'bbVsLimp' && n === 1 && d.limpIP;
      return 'raises ' + obj + ' to about ' + bbs(to) + ' over ' + (n === 1 ? 'the limper' : 'the limpers')
        + (!solo && near(rule) ? ', 4bb plus 1bb per limper' + (d.limpIP ? '' : ', plus 1bb for being out of position') : '');
    }
    if (!c) return null;
    if (!c.n) return 'opens ' + obj + ' to about ' + bbs(to);
    if (c.n === 1) {
      var mult = c.ip ? 3 : 4, r1 = c.open * (mult + c.callers);
      return (c.callers ? 'squeezes ' : '3-bets ') + obj + ' to about ' + bbs(to) + (near(r1) ? ', ' + TIMES[mult] + ' the open'
        + (c.callers ? ' plus one more for ' + (c.callers === 1 ? 'the caller' : 'each caller') : '') + ', since you are ' + (c.ip ? 'in' : 'out of') + ' position' : '');
    }
    if (c.n === 2) return '4-bets ' + obj + ' to about ' + bbs(to) + (near(c.last * 2.2) ? ', about 2.2 times the 3-bet' : '');
    return 're-raises ' + obj + ' to about ' + bbs(to);
  }
  // the baseline legend's entry for the hero's action: the chart's action first, then the hero's own size
  // ("Raise to 20.4bb 100% (you: 20bb)"), or "(you)" when the two read the same. act is the action's name ("Raise").
  function youLegend(name, pct, mine, act) {
    if (!mine || mine === name) return name + ' ' + pct + '% (you)';
    var lead = act + ' ', rest = mine.indexOf(lead) === 0 ? mine.slice(lead.length).replace(/^to /, '') : mine;
    return name + ' ' + pct + '% (you: ' + rest + ')';
  }
  function chartVerb(m) {
    if (!m) return 'plays';
    return m.action === 'allin' ? 'moves all in with' : m.action === 'raise' ? 'raises' : m.action === 'call' ? 'calls with' : m.action === 'check' ? 'checks' : 'folds';
  }

  // ---------------------------------------------------------------- leaks
  var LEAKS = {
    overfoldCbet: 'Folding too often to c-bets', overfoldRiver: 'Folding too often to river bets', callWideBlinds: 'Calling too wide from the blinds',
    foldTooMuchPre: 'Folding too often preflop', playTooWidePre: 'Playing too many hands preflop', missedRiverValue: 'Missed value on the river',
    missedValue: 'Checking strong hands', bluffNoFE: 'Bluffing when a fold is unlikely', passiveDraws: 'Too passive with draws', callingDown: 'Calling down too light',
    missedCbet: 'Missing c-bets', missedBluff: 'Missing bluffs',
    xMissedValue: 'Missed value against loose players', xBluffStation: 'Bluffed calling stations', xPaidOff: 'Paid off players who don\'t bluff', icmCalls: 'Ignoring ICM pressure', sizing: 'Bet sizing', overaggressive: 'Betting or raising too often', other: 'Other'
  };
  // the leak of the baseline grade (Stats and the Coach count the baseline only, never the grade against a read).
  // The x* leaks are kept in LEAKS for saves from before 0.9.10.
  function leakOf(h, seat, e, d) {
    var x = d.exploit, xg = x && x.gradedBy === 'exploit';
    if ((d.baseGrade || d.grade) === 'Good') return null;
    var did = d.did.action, best = xg && x.baseBest !== undefined ? x.baseBest : d.bestAction, f = d.factors, pos = h.pos[seat], dr = F(f, 'draw');
    var missed = xg && x.baseMissed !== undefined ? x.baseMissed : d.missedBluff;
    if (d.sizeOff || d.jamOversize || d.sizeFix) return 'sizing';
    if (e.street === 'preflop') {
      if ((pos === 'SB' || pos === 'BB') && did === 'call') return 'callWideBlinds';
      if (F(f, 'icm') && did === 'call') return 'icmCalls';
      if (did === 'fold') return 'foldTooMuchPre';
      return 'playTooWidePre';
    }
    if (did === 'fold') { if (e.street === 'flop' && /c-bet/.test(d.spot)) return 'overfoldCbet'; if (e.street === 'river') return 'overfoldRiver'; return 'overfoldCbet'; }
    if (did === 'call' && best === 'fold') return F(f, 'icm') ? 'icmCalls' : 'callingDown';
    if (isAgg(did) && !isAgg(best)) { var info = d.info || {}, hero = info.hero || info.bet || info.raise; if (d.feat && d.feat.eq < 0.4 && hero && hero.fold < 0.45) return 'bluffNoFE'; return 'overaggressive'; }
    if (!isAgg(did) && isAgg(best)) {
      if (dr && dr.outs >= 8 && e.street !== 'river') return 'passiveDraws';
      if (missed) return 'missedBluff';
      if (e.street === 'river' && d.feat && d.feat.eq >= 0.55) return 'missedRiverValue';
      if (e.street === 'flop' && /c-bet/.test(d.spot)) return 'missedCbet';
      return 'missedValue';
    }
    return 'other';
  }

  // ---------------------------------------------------------------- recap text
  // A share of all hands in words: friendly fractions for wide ranges, "about 1 hand in N" for narrow ones.
  var SHARES = [[75, 'about three quarters of all hands'], [66.7, 'about two thirds of all hands'], [50, 'about half of all hands'], [40, 'about 2 hands in 5'],
    [33.3, 'about a third of all hands'], [25, 'about a quarter of all hands'], [20, 'about 1 hand in 5']];
  function shareWords(p) {
    if (p >= 88) return 'almost every hand';
    if (p >= 18) { var best = SHARES[0]; SHARES.forEach(function (x) { if (Math.abs(Math.log(p / x[0])) < Math.abs(Math.log(p / best[0]))) best = x; }); return best[1]; }
    if (p <= 0.1) return 'fewer than 1 hand in 1000';
    var n = 100 / p, step = n < 20 ? 1 : n < 100 ? 5 : n < 1000 ? 10 : 100;
    return 'about 1 hand in ' + Math.round(n / step) * step;
  }
  function pronouns(name) {
    var g = AI && AI.genderOf ? AI.genderOf(name) : 'x';
    return g === 'f' ? { he: 'she', his: 'her' } : g === 'm' ? { he: 'he', his: 'his' } : { he: 'they', his: 'their' };
  }
  function cap(t) { return t ? t.charAt(0).toUpperCase() + t.slice(1) : t; }
  var AGG = { fold: 0, check: 1, call: 1, bet: 2, raise: 2, allin: 3 };
  var STREET_ON = { preflop: 'before the flop', flop: 'on the flop', turn: 'on the turn', river: 'on the river' };
  var PAST = { fold: 'folded', check: 'checked', call: 'called', bet: 'bet', raise: 'raised', allin: 'moved all in' };
  var BASE = { fold: 'fold', check: 'check', call: 'call', bet: 'bet', raise: 'raise', allin: 'move all in' };
  // the evaluator's name ("Three of a Kind, Sevens") as a phrase ("a set of sevens")
  function madeWords(name, hole) {
    var m = /^([^,]+)(?:, (.*))?$/.exec(String(name || '')), cat = m ? m[1] : '', rest = m && m[2] ? m[2].toLowerCase() : '';
    var pocket = hole && hole.length === 2 && (hole[0] >> 2) === (hole[1] >> 2);
    switch (cat) {
      case 'High Card': return rest + ' high';
      case 'Pair': return 'a pair of ' + rest;
      case 'Two Pair': return 'two pair, ' + rest;
      case 'Three of a Kind': return pocket ? 'a set of ' + rest : 'three ' + rest;
      case 'Straight': return art(rest.replace(' high', '-high')) + ' straight';
      case 'Flush': return art(rest.replace(' high', '-high')) + ' flush';
      case 'Full House': return 'a full house, ' + rest;
      case 'Four of a Kind': return 'four ' + rest;
      case 'Royal Flush': return 'a royal flush';
      case 'Straight Flush': return art(rest.replace(' high', '-high')) + ' straight flush';
      default: return lc(String(name || 'a hand'));
    }
  }
  function art(w) { return (/^[aeiou]/.test(w) ? 'an ' : 'a ') + w; }
  function madeCat(name) { return ['High Card', 'Pair', 'Two Pair', 'Three of a Kind', 'Straight', 'Flush', 'Full House', 'Four of a Kind', 'Straight Flush', 'Royal Flush'].indexOf(String(name || '').split(',')[0]); }
  // the play that shaped the range on a street: the last bet or raise, else the last action
  function streetPlay(acts) {
    var agg = acts.filter(function (e) { return AGG[e.type] >= 2; }), last = acts[acts.length - 1];
    if (!last) return null;
    var main = agg.length ? agg[agg.length - 1] : last, noun = main.type === 'allin' ? 'all-in' : main.type;
    if (main.type === 'raise' && acts[0].type === 'check') noun = 'check-raise';
    if (main.type === 'call' && acts[0].type === 'check') noun = 'check-call';
    return { type: main.type, noun: noun };
  }
  // what that play usually means, from the action and the share of the range it kept
  function meaning(play, kept, street) {
    if (AGG[play.type] >= 2) return kept < 0.12 ? 'a very strong hand' : kept >= 0.4 ? 'a wide range of hands' : street === 'river' ? 'a strong hand or a bluff' : 'a strong hand or a draw';
    if (play.type === 'call') return street === 'river' ? (kept < 0.25 ? 'a strong hand' : kept < 0.6 ? 'a medium-strength hand' : 'a wide range, weak hands included')
      : kept < 0.25 ? 'a strong hand or a good draw' : kept < 0.6 ? 'a medium hand or a draw' : 'a wide range, weak hands included';
    return 'a medium or weak hand';
  }
  function isSlip(x) { return !!(x && (x.slip || /usual plan/.test(x.vague || ''))); }
  // The bot's model flagged a slip; the recap calls it a mistake only when the hand really is off the range it describes.
  // kept: the share of the range the street's play kept. pct and eq (from the note) place the hand in the bot's own range.
  // A raise with trips that the plan meant to call is no mistake: trips sit at the top of a raising range.
  function slipStands(x, kept) {
    if (!x || x.pct == null) return true; // preflop and older notes: the model's flag stands
    var did = AGG[x.type], from = AGG[x.planned];
    if (from == null || did === from || x.type === 'fold') return true;
    if (did > from) return x.pct < 1 - Math.max(1.5 * (kept == null ? 0.3 : kept), 0.15) && !(x.eq >= 0.75);
    return x.pct >= 0.6 || x.eq >= 0.6; // "only called with something stronger" needs a strong hand
  }
  // the share of the player's own range a postflop play kept, in words ("about a third of his hands"); null when tiny
  var KEPT = [[0.75, 'about three quarters of'], [0.667, 'about two thirds of'], [0.5, 'about half of'], [0.4, 'about 2 in 5 of'],
    [0.333, 'about a third of'], [0.25, 'about a quarter of'], [0.2, 'about 1 in 5 of']];
  function keptWords(kept, his) {
    if (kept < 0.06) return null;
    if (kept >= 0.9) return 'almost all of ' + his + ' hands';
    if (kept >= 0.18) { var best = KEPT[0]; KEPT.forEach(function (x) { if (Math.abs(Math.log(kept / x[0])) < Math.abs(Math.log(kept / best[0]))) best = x; }); return best[1] + ' ' + his + ' hands'; }
    return 'about 1 in ' + Math.round(1 / kept) + ' of ' + his + ' hands';
  }
  // "He raises the flop here only with his very best hands." (they raise, they move all in)
  function keptLine(pr, play, st, kept, c) {
    var they = pr.he === 'they', kw = keptWords(kept, pr.his);
    if (kw && c && c.prev) kw = kw.replace(/^(about [^ ]+(?: [^ ]+)*? of|almost all of)/, function (w) { return tok(w, mathOf('kept', kept, 'pct', { after: c.p / 100, before: c.prev / 100 })); });
    var verb = play.noun === 'all-in' ? (they ? 'move' : 'moves') + ' all in on the ' + st : play.noun + (they ? '' : 's') + ' the ' + st;
    return cap(pr.he) + ' ' + verb + (kw ? ' here with ' + kw : ' only with ' + pr.his + ' best hands') + '.';
  }
  var RANK_LC = C.RANK_NAME.map(function (r) { return r.toLowerCase(); });
  // When the shown hand's made part is all on the board (a board pair, two pair, trips or quads with the same ranks,
  // or a straight, flush or full house that is the board itself), the hole cards only add a kicker, or nothing.
  // Gives { board: sentence about the board, kicker: rank of the hole card that played or -1 } or null.
  function boardMade(show, board) {
    if (!show || !board || board.length < 5 || show.score == null) return null;
    var bs = C.evalCards(board), ps = show.score, cat = C.category(ps);
    if (cat < 1 || cat !== C.category(bs)) return null;
    var n0 = function (x) { return (x >> 16) & 15; }, n1 = function (x) { return (x >> 12) & 15; };
    if (cat === 1 || cat === 3 || cat === 7) { if (n0(ps) !== n0(bs)) return null; }
    else if (cat === 2) { if (n0(ps) !== n0(bs) || n1(ps) !== n1(bs)) return null; }
    else if (ps !== bs) return null;
    var pl = RANK_LC[n0(bs)] + (n0(bs) === 4 ? 'es' : 's'), noun;
    if (cat === 1) noun = 'pair of ' + pl;
    else if (cat === 2) noun = 'two pair';
    else if (cat === 3) noun = 'three ' + pl;
    else if (cat === 7) noun = 'four ' + pl;
    else noun = { 4: 'straight', 5: 'flush', 6: 'full house' }[cat] || 'hand';
    var kick = ps > bs ? Math.max(show.cards[0] >> 2, show.cards[1] >> 2) : -1;
    return { noun: noun, kicker: kick };
  }
  // a hand that only adds a kicker to the board, in the text ("ace high, with the board's two pair") and as the
  // label beside the cards ("Ace high (the board's two pair)"), so the two always agree
  function boardWords(bm) {
    return bm.kicker >= 0 ? RANK_LC[bm.kicker] + ' high, with the board\'s ' + bm.noun : 'only the board\'s ' + bm.noun;
  }
  function boardLabel(bm) {
    return bm.kicker >= 0 ? cap(RANK_LC[bm.kicker]) + ' high (the board\'s ' + bm.noun + ')' : 'The board\'s ' + bm.noun;
  }
  function shownLabel(show, board) { var bm = boardMade(show, board); return bm ? boardLabel(bm) : show.name; }
  // what the player faced when they acted: "your re-raise", "Bo's bet", "your all-in"; null when they faced no bet
  function facedWords(h, s, heroSeat, note) {
    var ix = -1, best = 1e9;
    h.log.forEach(function (e, i) { if (e.ev === 'act' && e.seat === s && e.street === note.street && e.type === note.type && Math.abs(i - note.n) < best) { best = Math.abs(i - note.n); ix = i; } });
    if (ix < 0) return null;
    var faced = null, ownAgg = false;
    for (var i = 0; i < ix; i++) {
      var e = h.log[i]; if (e.ev !== 'act' || e.street !== note.street || AGG[e.type] < 2) continue;
      if (e.seat === s) { ownAgg = true; faced = null; } else faced = { e: e, re: ownAgg };
    }
    if (!faced) return null;
    var e2 = faced.e, whose = e2.seat === heroSeat ? 'your' : String(h.players[e2.seat].name || '').split(' ')[0] + '\'s';
    var what = e2.type === 'allin' ? 'all-in' : e2.type === 'bet' ? 'bet' : faced.re ? 're-raise' : 'raise';
    return whose + ' ' + what;
  }
  // the bot's price sentence in the recap's voice: "She needed 38% and had about 35%."
  function priceWords(t, pr) {
    return t.replace(/The price was (\S+) and the hand had about (\S+?)\./, function (m, a, b) { return cap(pr.he) + ' needed ' + a + ' and had about ' + b + '.'; });
  }
  // The recap for one opponent as a short paragraph: the cards (if shown), at most two range figures (the preflop
  // width and the postflop bet or raise that narrowed the range most), then the bot's own note.
  // A slip is told as the exception to the range sentence.
  function recapText(h, s, heroSeat, v, notes, shows) {
    var name = v.name.split(' ')[0], pr = pronouns(v.name), out = [], show = shows[s], hs = shows[heroSeat];
    var vb = boardMade(show, h.board);
    // 1. what each player showed and the real hand, said once (the label beside the cards says the same)
    if (show) {
      var hb = hs ? boardMade(hs, h.board) : null;
      out.push(name + ' showed ' + v.cards + ': ' + (vb ? boardWords(vb) : madeWords(show.name, show.cards)) + '.');
      if (hs) out.push('You had ' + (hb ? boardWords(hb) : madeWords(hs.name, hs.cards)) + '.');
      if (vb && hb) out.push(show.score === hs.score ? 'You both played the board and split the pot.' : 'The kicker decided it.');
    } else out.push(name + ' never showed ' + pr.his + ' cards.');
    // the range: the preflop width, then the one postflop bet or raise that narrowed it most
    var acts = {}; h.log.forEach(function (e) { if (e.ev === 'act' && e.seat === s) (acts[e.street] = acts[e.street] || []).push(e); });
    var prev = null, best = null, bestCall = null, figSt = 'preflop', keptOn = {};
    ['preflop', 'flop', 'turn', 'river'].forEach(function (st) {
      var p = v.range[st]; if (p == null) return;
      var play = streetPlay(acts[st] || []);
      if (st === 'preflop') {
        var pre = play && play.type === 'allin' ? 'moved all in with ' : play && play.type === 'raise' ? 'raised with ' : 'played ';
        out.push('Before the flop ' + name + ' ' + pre + tok(shareWords(p), mathOf('width', p / 100, 'pct', {})) + '.');
      } else if (play && prev) {
        var c = { st: st, p: p, prev: prev, play: play, kept: p / prev };
        keptOn[st] = c.kept;
        if (AGG[play.type] >= 2) { if (!best || c.kept < best.kept) best = c; }
        else if (play.type === 'call' && (!bestCall || c.kept < bestCall.kept)) bestCall = c;
      }
      prev = p;
    });
    // a flagged slip whose hand fits the range is no mistake; its note then reads like any other
    var slipNote = notes.filter(function (x) { return isSlip(x) && slipStands(x, keptOn[x.street]); }).pop();
    // a dismissed slip's vague note still says "outside the usual plan", so it only counts once the cards are shown
    var plain = notes.filter(function (x) { return !isSlip(x) || (show && !slipStands(x, keptOn[x.street])); });
    var key = plain.filter(function (x) { return x.type !== 'check' && x.type !== 'fold' && x.street !== 'preflop'; }).pop() || plain[plain.length - 1];
    if (key && slipNote && key.n < slipNote.n) key = null; // a note from before the slip adds nothing
    if (best) {
      // the meaning, then the share of the player's own range that makes this play (never a share of all hands)
      var mean = meaning(best.play, best.kept, best.st), lead = cap(pr.his) + ' ' + best.st + ' ' + best.play.noun;
      // a share too small to name reads "only with her best hands", and the meaning would say it again
      if (!keptWords(best.kept, pr.his)) out.push(keptLine(pr, best.play, best.st, best.kept, best));
      else out.push((/^a wide/.test(mean) ? lead + ' can mean many kinds of hands.' : lead + ' usually means ' + mean + '.') + ' ' + keptLine(pr, best.play, best.st, best.kept, best));
      if (!slipNote && show && !vb && madeCat(show.name) >= 2 && best.kept < 0.4) out.push('That fits a ' + best.st + ' ' + best.play.noun + '.');
      figSt = best.st;
    } else if (bestCall) {
      // a call gets its meaning, never a figure of its own
      out.push(cap(pr.his) + ' ' + bestCall.st + ' ' + bestCall.play.noun + ' usually means ' + meaning(bestCall.play, bestCall.kept, bestCall.st) + '.');
      figSt = bestCall.st;
    }
    // 3. how this hand differs, as one sentence
    var slipWith = null;
    if (slipNote) {
      var did = slipNote.type, from = slipNote.planned, when = slipNote.street !== figSt ? ' ' + STREET_ON[slipNote.street] : '', how;
      var tier = slipNote.tier, who = tier === 'Beginner' || tier === 'Casual' ? 'weaker players' : tier ? 'even good players' : 'players';
      // shown cards name the hand the slip was made with; hidden cards stay "something weaker"
      var sm = /^(?:Misjudged|Raised with|Bet with|Called with|Moved all in with|Checked|Folded) (.+?)(?: and chose [^.]*)?\./.exec(String(slipNote.reason || '').trim());
      if (show && slipNote.street !== 'preflop' && sm) slipWith = sm[1].replace('no pair of its own', 'only the board pair');
      if (from && AGG[from] != null && AGG[did] !== AGG[from]) {
        if (did === 'fold') how = 'folded' + when + ' a hand that would usually play on';
        else if (AGG[did] > AGG[from]) how = PAST[did] + when + ' with ' + (slipWith || 'something weaker');
        else how = 'only ' + PAST[did] + when + ' with ' + (slipWith || 'something stronger') + ', which would usually ' + (BASE[from] || 'play on');
      } else how = 'played' + when + ' differently from ' + pr.his + ' usual pattern';
      out.push('This time ' + pr.he + ' ' + how + ', a mistake ' + who + ' make now and then.');
    }
    // 4. the bot's own note, naming the street and the bet it called; the price line last
    if (key) {
      var txt = String(show || !key.vague ? key.reason : key.vague).trim(), cm = /^Called with (.+?)\.(?: (.*))?$/.exec(txt);
      var faced = cm && (show || !key.vague) ? facedWords(h, s, heroSeat, key) : null;
      if (cm && faced) {
        var rest = cm[2] ? ' ' + priceWords(cm[2], pr) : '';
        if (slipWith && slipNote.street === key.street && cm[1] === slipWith) out.push(cap(pr.he) + ' then called ' + faced + ' with it.' + rest);
        else out.push(cap(STREET_ON[key.street]) + ' ' + pr.he + ' called ' + faced + ' with ' + cm[1] + '.' + rest);
      } else out.push(cap(STREET_ON[key.street]) + ' ' + pr.he + ' ' + lc(priceWords(txt, pr)));
    }
    return out.join(' ');
  }

  // ---------------------------------------------------------------- recap
  function recap(h, seat, decisions, opts) {
    var tr = S.advance(S.tracker(h)), shows = {}, out = { showdown: false, villains: [], lines: [] };
    h.log.forEach(function (e) { if (e.ev === 'show') shows[e.seat] = e; });
    out.showdown = Object.keys(shows).length > 0;
    var others = h.order.filter(function (s) { return s !== seat; });
    // the main villain: the last opponent still in, or the last one to act against the hero
    var inHand = others.filter(function (s) { return !h.players[s].folded; }), main = inHand.length ? inHand : [];
    if (!main.length) { var last = null; h.log.forEach(function (e) { if (e.ev === 'act' && e.seat !== seat && e.type !== 'fold' && (e.type !== 'check' || e.street !== 'preflop')) last = e.seat; }); if (last != null) main = [last]; }
    main.forEach(function (s) {
      var p = h.players[s], snaps = tr.snaps[s] || {}, v = { seat: s, name: p.name, id: p.id, pos: h.pos[s], shown: !!shows[s], cards: shows[s] ? C.cardsStr(shows[s].cards) : null,
        made: shows[s] ? shownLabel(shows[s], h.board) : null, range: {} };
      ['preflop', 'flop', 'turn', 'river'].forEach(function (st) { if (snaps[st] != null) v.range[st] = snaps[st]; });
      var notes = (opts.notes || h.botNotes || []).filter(function (x) { return x.seat === s; });
      var rm = withMath({ h: h, seat: seat }, function () { return recapText(h, s, seat, v, notes, shows); });
      v.text = rm.text; v.tm = rm.tm; v.math = rm.math;
      out.villains.push(v);
    });
    out.lines = [];
    out.villains.forEach(function (v) { if (v.text) out.lines.push(v.name.split(' ')[0] + ' (' + v.pos + '): ' + v.text); });
    return out;
  }
  function lc(s) { return s ? s.charAt(0).toLowerCase() + s.slice(1) : s; }

  // ---------------------------------------------------------------- hand review
  function hand(h, seat, opts) {
    opts = opts || {};
    var q = S.quality(); S.setQuality(opts.quality || 'review');
    var t0 = Date.now(), decisions = [];
    opts = Object.assign({}, opts); opts._models = opts.exploit === false ? null : modelsFor(h, seat, opts);
    try {
      h.log.forEach(function (e, i) {
        if (e.ev !== 'act' || e.seat !== seat) return;
        if (e.n == null) e.n = i;
        decisions.push(buildDecision(h, seat, e, opts));
      });
      var rc = recap(h, seat, decisions, opts);
    } finally { S.setQuality(q); }
    var p = h.players[seat], net = (p.stack - p.stackStart) / h.bb;
    var rv = { handId: h.id, mode: h.table ? h.table.mode : 'cash', bb: h.bb, heroSeat: seat, heroPos: h.pos[seat], heroCards: C.cardsStr(p.hole), board: C.cardsStr(h.board),
      net: rd(net, 2), decisions: decisions, recap: rc, ms: Date.now() - t0, solved: 0 };
    rollup(rv);
    rv.blind = blindOnly(h, seat, net);
    rv.upgrade = function (onChange) { return upgrade(h, seat, rv, onChange); };
    return rv;
  }
  // the hero lost only the forced chips (blind or ante) and put in nothing by choice: 'blind', 'ante', or null
  function blindOnly(h, seat, net) {
    if (!(net < 0)) return null;
    var vol = h.log.some(function (e) { return e.ev === 'act' && e.seat === seat && e.add > 0; });
    if (vol) return null;
    var kinds = h.log.filter(function (e) { return e.ev === 'post' && e.seat === seat; }).map(function (e) { return e.kind === 'ante' ? 'ante' : 'blind'; });
    return kinds.indexOf('blind') >= 0 ? 'blind' : kinds.length ? 'ante' : null;
  }
  // the result as the header shows it: '-1 bb (blind)' when only forced chips were lost (the panel shows it muted, not red)
  function netLabel(rv) {
    var v = Math.round(rv.net * 10) / 10, t = (v > 0 ? '+' : '') + (v === Math.round(v) ? String(Math.round(v)) : v.toFixed(1)) + 'bb';
    return rv.blind ? t + ' (' + rv.blind + ')' : t;
  }
  // after an upgrade the Estimate's bet size and its fold and equity numbers can be stale; when the new mix's main
  // bet size differs, re-run the Estimate at that size for the 'A bet of ...' lines (only for checks and calls)
  function refreshBet(h, seat, d) {
    if (isAgg(d.did.action) || !d.factors) return;
    var top = null; d.mix.forEach(function (m) { if (isAgg(m.action) && m.to > 0 && (!top || m.freq > top.freq)) top = m; });
    var bs = F(d.factors, 'betSize'); if (!top || !bs || !(bs.amount > 0)) return;
    var add = top.to / h.bb - (d.heroIn || 0); if (!(add > 0) || Math.abs(Math.log(add / bs.amount)) < Math.log(1.15)) return;
    var q = S.quality(), res = null; S.setQuality('review');
    try { res = S.evaluate(h, seat, { n: d.n, heroTo: top.to }); } catch (err) { res = null; } finally { S.setQuality(q); }
    var b = res && res.info ? (res.info.hero || res.info.bet) : null; if (!b) return;
    d.info = Object.assign({}, d.info || {}, { bet: b });
    d.factors = d.factors.map(function (f) { return f.kind === 'betSize' ? { kind: 'betSize', size: rd(potFrac(d, top), 2), amount: rd(add, 1), jam: top.action === 'allin' } : f; });
  }
  // ask the solver provider about each postflop heads-up decision; regrade and re-explain the ones it answers
  function upgrade(h, seat, rv, onChange) {
    if (!S.hasSolver()) return Promise.resolve(rv);
    var jobs = rv.decisions.map(function (d, k) {
      if (d.street === 'preflop') return Promise.resolve(null);
      return S.askSolver(h, seat, d.n).then(function (r) {
        if (!r) return null;
        var bb = h.bb, e = h.log[d.n];
        var est = d.estimate = { mix: d.mix, ev: d.ev, grade: d.grade, evLost: d.evLost, text: d.text, heroEV: d.heroEV, info: d.info, factors: d.factors };
        d.mix = r.mix.map(function (m) { var o = { action: m.action, size: m.size, to: m.to || 0, freq: m.freq }; if (isAgg(o.action)) o.toBB = rd(o.to / bb, 1); return o; }).sort(function (a, b) { return b.freq - a.freq; });
        labelMix(d);
        d.ev = r.ev || {}; d.source = r.source || 'Solved'; d.heroEV = r.heroEV != null ? r.heroEV : null;
        d.heroMap = r.heroMap || null; d.forcedAllin = r.forcedAllin || null;
        // a size too far from the solved ones: keep the Estimate's cost for the size on top of the nearest solved size
        if (d.heroEV == null && d.heroMap && d.heroMap.mode === 'estimate' && d.heroMap.nearV != null && est.heroEV != null) {
          var e0 = evOf(est.ev, d.did.action); if (e0 != null) d.heroEV = rd(d.heroMap.nearV + est.heroEV - e0, 2);
        }
        refreshBet(h, seat, d);
        gradeDecision(d); applyExploit(d); setText(h, seat, e, d); d.leak = d.baseLeak = leakOf(h, seat, e, d);
        rv.solved++;
        if (onChange) try { onChange(k, d, rv); } catch (err) {}
        return d;
      });
    });
    return Promise.all(jobs).then(function () { rollup(rv); return rv; });
  }
  // the hand header: worst grade and EV lost by the baseline (as Stats and the Coach count them), and the exploit
  // edge missed: what plays the baseline calls Good leave against the read (xEdge, a soft line, never EV lost)
  // the loss a street row shows. red: the red figure beside the grade (none on a Good row: a gap under the Inaccuracy
  // line is not an error, and the header does not count it). tag: the baseline grade on the soft tag, when it
  // differs from the grade. tagLoss: the figure on that tag, the same baseline loss the header sums (null when the save
  // does not hold it, or the baseline is Good). shown: what the row adds up to; the rows of a hand sum to rv.evLost.
  function rowLoss(d) {
    var b = Co.baseOf(d), red = d.grade !== 'Good' && d.evLost > 0 ? rd(d.evLost, 2) : 0, tag = b.grade !== d.grade ? b.grade : null;
    var known = typeof d.baseLoss === 'number' || !!(d.exploit && d.exploit.baseLost != null);
    var tagLoss = tag && b.grade !== 'Good' && known && b.loss > 0 ? rd(b.loss, 2) : null;
    return { red: red, tag: tag, tagLoss: tagLoss, shown: tag ? tagLoss || 0 : red };
  }
  function rollup(rv) {
    var lost = 0, worst = 'Good', edge = 0;
    rv.decisions.forEach(function (d) {
      var b = Co.baseOf(d); lost += rd(b.loss, 2); if (GRADES.indexOf(b.grade) > GRADES.indexOf(worst)) worst = b.grade;
      if (d.exploit && d.exploit.edge > 0) edge += d.exploit.edge;
    });
    rv.evLost = rd(lost, 2); rv.worst = worst; rv.clean = worst === 'Good'; rv.xEdge = rd(edge, 2);
    return rv;
  }

  // ---------------------------------------------------------------- session
  function session(reviews) {
    var excluded = reviews.filter(function (rv) { return rv.excluded; }).length; // hands the player took out of coaching
    reviews = reviews.filter(function (rv) { return !rv.excluded; });
    var s = { hands: reviews.length, excluded: excluded, net: 0, evLost: 0, decisions: 0, grades: { Good: 0, Inaccuracy: 0, Mistake: 0, Blunder: 0 }, clean: 0, leaks: [], exploitLeaks: [] }, L = {};
    // the baseline grade and loss only (Co.baseOf): a grade against a player's read never counts here
    reviews.forEach(function (rv) {
      var clean = true;
      s.net += rv.net;
      rv.decisions.forEach(function (d) {
        var b = Co.baseOf(d);
        s.decisions++; s.grades[b.grade]++; s.evLost += b.loss; if (b.grade !== 'Good') clean = false;
        if (b.leak) { var x = L[b.leak] || (L[b.leak] = { key: b.leak, label: LEAKS[b.leak], count: 0, evLost: 0, examples: [] }); x.count++; x.evLost += b.loss; if (x.examples.length < 3) x.examples.push(rv.handId); }
      });
      if (clean) s.clean++;
    });
    s.net = rd(s.net, 1); s.evLost = rd(s.evLost, 1);
    s.netPer100 = s.hands ? rd(100 * s.net / s.hands, 1) : 0; s.evLostPer100 = s.hands ? rd(100 * s.evLost / s.hands, 1) : 0;
    for (var k in L) { L[k].evLost = rd(L[k].evLost, 1); (k.charAt(0) === 'x' ? s.exploitLeaks : s.leaks).push(L[k]); }
    s.leaks.sort(function (a, b) { return b.evLost - a.evLost; }); s.exploitLeaks.sort(function (a, b) { return b.evLost - a.evLost; });
    s.leaks.concat(s.exploitLeaks).forEach(function (x) { x.text = x.label + ': ' + x.count + ' decision' + (x.count > 1 ? 's' : '') + ', about ' + bbs(x.evLost) + ' lost.'; });
    return s;
  }

  // a plain-text rendering, for tools and for copy-paste
  function toText(rv) {
    var out = [];
    out.push('Hand ' + rv.handId + ' (' + rv.mode + '), you in ' + rv.heroPos + ' with ' + rv.heroCards + (rv.board ? ', board ' + rv.board : '') + '. Result ' + (rv.net >= 0 ? '+' : '') + bbs(rv.net) + '.' + (rv.clean ? ' Clean hand.' : ''));
    rv.decisions.forEach(function (d) {
      var did = lc(didLabel(d, bbs));
      out.push('  [' + d.grade + (d.evLost ? ', -' + B('cost', d.evLost) : '') + '] ' + d.spot + (d.boardStr ? ' on ' + d.boardStr : '') + '. Pot ' + bbs(d.pot) + (d.toCall ? ', ' + bbs(d.toCall) + ' to call' : '') + '. You: ' + did + '. (' + d.source + ')');
      out.push('    ' + d.text);
    });
    rv.recap.lines.forEach(function (l) { out.push('  ' + l); });
    return out.join('\n');
  }

  return { hand: hand, session: session, baseOf: Co.baseOf, rowLoss: rowLoss, rollup: rollup, toText: toText, gradeFor: gradeFor, GRADES: GRADES, LEAKS: LEAKS, GOOD_FREQ: GOOD_FREQ, mixPct: mixPct, youLegend: youLegend, didLabel: didLabel, closestNote: closestNote, sizeText: sizeText, GLOSSARY: GLOSSARY, linkTerms: linkTerms, grade: gradeDecision, netLabel: netLabel, unmark: unmark, mathView: mathView };
});
