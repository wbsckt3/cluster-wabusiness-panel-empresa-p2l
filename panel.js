/**
 * Panel de empresa P2L — versión estática para GitHub Pages.
 * Misma UI que el panel de refactorii, pero autentica con companyId + companyKey
 * contra /public/portal/* en lugar de Google.
 */
(function () {
  'use strict';

  var API = 'https://www.refactorii.com/p2l-tenant/api/p2l-techguard-whatsapp-bot';
  var TOKEN_PREFIX = 'tg_portal_token_';
  var SOCKET_ORIGIN = 'https://www.refactorii.com';
  var SOCKET_PATH = '/p2l-tenant/socket.io';
  var CHAT_LIVE_MS = 3 * 60 * 1000;

  var state = {
    companyId: '',
    token: '',
    company: null,
    connection: null,
    busy: false,
    conversations: [],
    selectedWaFrom: '',
    chatSocketOk: false,
    chatStickToBottom: true,
    flashingWaFrom: '',
    panelPane: 'mcp'
  };
  var chatPollTimer = null;
  var chatFlashTimer = null;
  var chatLiveTimer = null;
  var aiUsageTimer = null;
  var aiUsageFetchTimer = null;
  var chatSocket = null;

  /* ── utilidades ──────────────────────────────────────────────────────── */

  function $(sel) {
    return document.querySelector(sel);
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function formatWhen(d) {
    try {
      return new Date(d).toLocaleString('es-CO');
    } catch (_) {
      return String(d || '');
    }
  }

  function formatTokens(n) {
    return Math.max(0, Number(n) || 0).toLocaleString('es-CO');
  }

  function formatUsd(n) {
    var v = Math.max(0, Number(n) || 0);
    if (v === 0) return '$0.00';
    return v >= 0.01 ? '$' + v.toFixed(2) : '$' + v.toFixed(6);
  }

  function formatWhenShort(d) {
    if (!d) return '';
    try {
      var dt = new Date(d);
      var now = new Date();
      if (dt.toDateString() === now.toDateString()) {
        return dt.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' });
      }
      return dt.toLocaleDateString('es-CO', { day: '2-digit', month: 'short' });
    } catch (_) {
      return String(d);
    }
  }

  function stopChatLive() {
    if (analyticsTimer) {
      clearInterval(analyticsTimer);
      analyticsTimer = null;
    }
    if (chatPollTimer) {
      clearInterval(chatPollTimer);
      chatPollTimer = null;
    }
    if (chatLiveTimer) {
      clearInterval(chatLiveTimer);
      chatLiveTimer = null;
    }
    if (aiUsageTimer) {
      clearInterval(aiUsageTimer);
      aiUsageTimer = null;
    }
    if (aiUsageFetchTimer) {
      clearTimeout(aiUsageFetchTimer);
      aiUsageFetchTimer = null;
    }
    if (chatFlashTimer) {
      clearTimeout(chatFlashTimer);
      chatFlashTimer = null;
    }
    if (chatSocket) {
      try {
        chatSocket.disconnect();
      } catch (_) {}
      chatSocket = null;
    }
    state.chatSocketOk = false;
    state.flashingWaFrom = '';
  }

  function isThreadLive(t) {
    if (!t || !t.lastMessageAt) return false;
    var at = new Date(t.lastMessageAt).getTime();
    if (!isFinite(at)) return false;
    return Date.now() - at < CHAT_LIVE_MS;
  }

  function updateLiveClassesOnly() {
    var list = $('#tg-chat-list');
    if (!list) return;
    list.querySelectorAll('[data-wa]').forEach(function (btn) {
      var wa = btn.getAttribute('data-wa') || '';
      var t = state.conversations.find(function (row) {
        return row.waFrom === wa;
      });
      var live = isThreadLive(t);
      btn.classList.toggle('tg-chats__item--live', live);
      btn.classList.toggle('tg-chats__item--live-hit', live && wa === state.flashingWaFrom);
      btn.classList.toggle('tg-chats__item--flash', wa === state.flashingWaFrom);
    });
  }

  function flashThread(waFrom) {
    state.flashingWaFrom = String(waFrom || '');
    updateLiveClassesOnly();
    if (chatFlashTimer) clearTimeout(chatFlashTimer);
    chatFlashTimer = setTimeout(function () {
      state.flashingWaFrom = '';
      updateLiveClassesOnly();
    }, 1600);
  }

  function setLiveBadge() {
    var elLive = $('#tg-chat-live');
    if (!elLive) return;
    elLive.textContent = state.chatSocketOk ? '● En vivo (socket)' : '○ Polling';
    elLive.className = 'tg-chats__live' + (state.chatSocketOk ? ' tg-chats__live--on' : '');
  }

  function isChatNearBottom() {
    var box = $('#tg-chat-msgs');
    if (!box) return true;
    return box.scrollHeight - box.scrollTop - box.clientHeight < 56;
  }

  function scrollChatToEnd() {
    var box = $('#tg-chat-msgs');
    if (box) box.scrollTop = box.scrollHeight;
  }

  function bindChatScroll() {
    var box = $('#tg-chat-msgs');
    if (!box || box.getAttribute('data-tg-scroll') === '1') return;
    box.setAttribute('data-tg-scroll', '1');
    box.addEventListener('scroll', function () {
      state.chatStickToBottom = isChatNearBottom();
    });
  }

  function renderChatPane(opts) {
    opts = opts || {};
    var forceBottom = opts.forceBottom === true;
    var stick = forceBottom || state.chatStickToBottom !== false;
    var prevBox = $('#tg-chat-msgs');
    var prevTop = prevBox ? prevBox.scrollTop : 0;
    var list = $('#tg-chat-list');
    var thread = $('#tg-chat-thread');
    var count = $('#tg-chat-count');
    if (!list || !thread) return;
    if (count) {
      count.textContent =
        state.conversations.length +
        ' hilo' +
        (state.conversations.length === 1 ? '' : 's');
    }
    setLiveBadge();

    if (!state.conversations.length) {
      list.innerHTML = '<p class="tg-chats__empty">Esperando mensajes de usuarios…</p>';
      thread.innerHTML =
        '<p class="tg-chats__empty">Elige un hilo o espera el primer mensaje.</p>';
      return;
    }

    var selected = state.selectedWaFrom;
    if (!selected || !state.conversations.some(function (t) { return t.waFrom === selected; })) {
      selected = state.conversations[0].waFrom;
      state.selectedWaFrom = selected;
      stick = true;
    }

    list.innerHTML = state.conversations
      .map(function (t) {
        var active = t.waFrom === selected ? ' tg-chats__item--active' : '';
        var live = isThreadLive(t) ? ' tg-chats__item--live' : '';
        var hit =
          t.waFrom === state.flashingWaFrom
            ? ' tg-chats__item--flash tg-chats__item--live-hit'
            : '';
        return (
          '<button type="button" class="tg-chats__item' +
          active +
          live +
          hit +
          '" data-wa="' +
          esc(t.waFrom) +
          '">' +
          '<span class="tg-chats__phone">' +
          esc(t.label || ('+' + t.waFrom)) +
          '</span>' +
          '<span class="tg-chats__time">' +
          esc(formatWhenShort(t.lastMessageAt)) +
          '</span>' +
          '<span class="tg-chats__preview">' +
          esc(t.preview || '—') +
          '</span></button>'
        );
      })
      .join('');

    list.querySelectorAll('[data-wa]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.selectedWaFrom = btn.getAttribute('data-wa') || '';
        state.chatStickToBottom = true;
        renderChatPane({ forceBottom: true });
      });
    });

    var active = state.conversations.find(function (t) {
      return t.waFrom === selected;
    });
    if (!active) {
      thread.innerHTML = '<p class="tg-chats__empty">Sin hilo seleccionado.</p>';
      return;
    }
    var msgs = (active.messages || [])
      .map(function (m) {
        var cls =
          m.role === 'user' ? 'tg-chats__bubble--user' : 'tg-chats__bubble--bot';
        return (
          '<div class="tg-chats__bubble ' +
          cls +
          '">' +
          '<span class="tg-chats__bubble-role">' +
          (m.role === 'user' ? 'Usuario' : 'Bot') +
          '</span>' +
          '<p>' +
          esc(m.content) +
          '</p>' +
          (m.at ? '<time>' + esc(formatWhen(m.at)) + '</time>' : '') +
          '</div>'
        );
      })
      .join('');
    thread.innerHTML =
      '<header class="tg-chats__thread-head"><strong>' +
      esc(active.label || ('+' + active.waFrom)) +
      '</strong><span class="tg-muted">' +
      esc(String(active.messageCount || 0)) +
      ' msgs</span></header>' +
      '<div class="tg-chats__msgs" id="tg-chat-msgs">' +
      (msgs || '<p class="tg-chats__empty">Sin mensajes aún.</p>') +
      '</div>';
    bindChatScroll();
    var box = $('#tg-chat-msgs');
    if (!box) return;
    if (stick) {
      box.scrollTop = box.scrollHeight;
      state.chatStickToBottom = true;
    } else {
      box.scrollTop = prevTop;
    }
  }

  function conversationsSig(rows) {
    return (rows || [])
      .map(function (t) {
        return t.waFrom + ':' + (t.lastMessageAt || '') + ':' + (t.messageCount || 0);
      })
      .join('|');
  }

  function applyConversations(rows, flashFirst) {
    var prev = conversationsSig(state.conversations);
    var next = conversationsSig(rows);
    if (prev === next) {
      setLiveBadge();
      updateLiveClassesOnly();
      var count = $('#tg-chat-count');
      if (count) {
        count.textContent =
          state.conversations.length +
          ' hilo' +
          (state.conversations.length === 1 ? '' : 's');
      }
      return;
    }
    var prevByFrom = {};
    state.conversations.forEach(function (t) {
      prevByFrom[t.waFrom] = t.lastMessageAt || '';
    });
    var changedFrom = [];
    (rows || []).forEach(function (row) {
      var prevAt = prevByFrom[row.waFrom];
      if (prevAt === undefined || prevAt !== (row.lastMessageAt || '')) {
        changedFrom.push(row.waFrom);
      }
    });
    state.chatStickToBottom = isChatNearBottom();
    state.conversations = rows || [];
    renderChatPane({ forceBottom: state.chatStickToBottom });
    if (flashFirst && changedFrom[0]) flashThread(changedFrom[0]);
    else if (flashFirst && state.conversations[0]) flashThread(state.conversations[0].waFrom);
    scheduleAiUsageRefresh();
  }

  function listButtonFor(waFrom) {
    return document.querySelector('#tg-chat-list [data-wa="' + waFrom + '"]');
  }

  function upsertConversation(thread) {
    if (!thread || !thread.waFrom) return;
    var stick = isChatNearBottom();
    var idx = state.conversations.findIndex(function (t) {
      return t.waFrom === thread.waFrom;
    });
    var prev = idx >= 0 ? state.conversations[idx] : null;
    var changed =
      !prev ||
      prev.lastMessageAt !== thread.lastMessageAt ||
      prev.messageCount !== thread.messageCount;
    if (idx >= 0) state.conversations[idx] = thread;
    else state.conversations.unshift(thread);
    state.conversations.sort(function (a, b) {
      return String(b.lastMessageAt || '').localeCompare(String(a.lastMessageAt || ''));
    });
    if (!state.selectedWaFrom) state.selectedWaFrom = thread.waFrom;
    state.chatStickToBottom = stick;
    renderChatPane({ forceBottom: stick });
    if (changed) flashThread(thread.waFrom);
  }

  function pollConversations() {
    if (!state.token) return;
    api('/public/portal/conversations?limit=40')
      .then(function (out) {
        applyConversations(out.conversations || [], true);
      })
      .catch(function () {});
  }

  function loadSocketIo(cb) {
    if (typeof io === 'function') return cb(null);
    var s = document.createElement('script');
    s.src = 'https://cdn.socket.io/4.7.5/socket.io.min.js';
    s.onload = function () {
      cb(null);
    };
    s.onerror = function () {
      cb(new Error('socket.io cdn'));
    };
    document.head.appendChild(s);
  }

  function connectChatSocket() {
    loadSocketIo(function (err) {
      if (err || typeof io !== 'function' || !state.token) return;
      if (chatSocket) {
        try {
          chatSocket.disconnect();
        } catch (_) {}
        chatSocket = null;
      }
      chatSocket = io(SOCKET_ORIGIN, {
        path: SOCKET_PATH,
        transports: ['websocket', 'polling'],
        reconnection: true,
        auth: {
          userId: 'tg-portal-' + state.companyId,
          profile: 'techguard-wa-portal'
        }
      });
      chatSocket.on('connect', function () {
        chatSocket.emit(
          'techguard-wa-chat:subscribe',
          { portalToken: state.token },
          function (ack) {
            state.chatSocketOk = !!(ack && ack.ok);
            setLiveBadge();
            flushP2lSupport();
          }
        );
      });
      chatSocket.on('techguard-wa-chat:thread', function (payload) {
        if (payload && payload.thread) upsertConversation(payload.thread);
        scheduleAiUsageRefresh();
      });
      chatSocket.on('disconnect', function () {
        state.chatSocketOk = false;
        setLiveBadge();
      });
      chatSocket.on('connect_error', function () {
        state.chatSocketOk = false;
        setLiveBadge();
      });
      chatSocket.off('chatMessage', onP2lSupportMessage);
      chatSocket.on('chatMessage', onP2lSupportMessage);
    });
  }

  function aiUsageSignature(u) {
    if (!u) return '';
    var last = u.lastCall || {};
    var month = u.month || {};
    return [
      u.requests,
      u.promptTokens,
      u.completionTokens,
      u.totalTokens,
      u.fallbacks,
      u.errors,
      last.at || '',
      last.source || '',
      month.requests,
      month.totalTokens,
      u.groqEnabled ? 1 : 0
    ].join('|');
  }

  /** El consumo vive en la empresa y la sesión solo se carga al entrar. */
  function patchAiUsage(u) {
    if (!u || !state.company) return;
    if (aiUsageSignature(state.company.aiUsage) === aiUsageSignature(u)) return;
    state.company.aiUsage = u;
    var host = document.querySelector('.tg-board__ai');
    if (!host) return;
    var wrap = document.createElement('div');
    wrap.innerHTML = aiUsageHtml(u);
    if (wrap.firstElementChild) host.replaceWith(wrap.firstElementChild);
  }

  function pollAiUsage() {
    if (!state.token || !state.company) return;
    api('/public/portal/session')
      .then(function (out) {
        if (out && out.company && out.company.aiUsage) patchAiUsage(out.company.aiUsage);
        if (out && out.company) patchGeoUsage(out.company);
      })
      .catch(function () {});
  }

  function scheduleAiUsageRefresh() {
    if (aiUsageFetchTimer) clearTimeout(aiUsageFetchTimer);
    aiUsageFetchTimer = setTimeout(pollAiUsage, 1200);
  }

  function startChatLive() {
    stopChatLive();
    pollConversations();
    pollAiUsage();
    connectChatSocket();
    chatPollTimer = setInterval(pollConversations, 3000);
    chatLiveTimer = setInterval(updateLiveClassesOnly, 8000);
    aiUsageTimer = setInterval(pollAiUsage, 8000);
    if (analyticsAllowed()) {
      pollAnalytics();
      analyticsTimer = setInterval(pollAnalytics, 5000);
    }
  }

  /* ——— Analytics en tiempo real (habilidad del plan, desde Growth; con Asistencia en línea) ———
   * Mismo monitoreo de sabelotodo-clases, por empresa: el botón p2l-wa.js de la landing reporta
   * visitas y presencia; aquí se ven en vivo junto a usuarios y conversaciones.
   */
  var analyticsTimer = null;

  function analyticsAllowed() {
    var caps = state.company && state.company.planSpec && state.company.planSpec.agentCapabilities;
    return isEnterprise() || !!(caps && caps.analytics === true);
  }

  function analyticsSectionHtml() {
    var c = state.company || {};
    var url = c.monitorUrlEffective || c.monitorUrl || c.landingUrl || '';
    if (!analyticsAllowed()) {
      return (
        '<section class="tg-panel tg-board__live tg-live tg-live--locked">' +
        '<div class="tg-panel__head"><h2>Usuarios en tiempo real</h2><span class="tg-chip tg-chip--off">No incluido</span></div>' +
        '<p class="tg-ctx__lead">Mira quién entra a tu landing, en vivo: en línea, visitas de hoy, de dónde llegan y qué páginas ven.</p>' +
        '<p class="tg-live__hint">Disponible desde el plan <strong>Growth</strong>, junto con la Asistencia en línea.</p>' +
        '</section>'
      );
    }
    return (
      '<section class="tg-panel tg-board__live tg-live">' +
      '<div class="tg-panel__head"><div><h2>Usuarios en tiempo real</h2>' +
      '<p class="tg-ctx__lead">Visitas en tus páginas con p2l-wa.js, separadas por sitio (cada área tiene su panel).</p></div>' +
      '<span class="tg-chats__live" id="tg-live-dot">○ Conectando</span></div>' +
      '<div class="tg-live__tabs" id="tg-live-tabs" role="tablist" aria-label="Sitios">' + liveTabsHtml() + '</div>' +
      (url
        ? '<p class="tg-live__url">Monitoreando: <a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(url.replace(/^https?:\/\//, '')) + '</a></p>'
        : '<p class="tg-live__url">Sin URL de monitoreo: cuenta cualquier página con tu botón de WhatsApp.</p>') +
      '<label class="tg-live__advisor">Tu nombre como asesor (guía en pantalla)' +
      '<input id="tg-live-advisor" maxlength="40" placeholder="p. ej. Laura" value="' + esc(advisorName()) + '" /></label>' +
      '<div id="tg-live-body"><p class="tg-chats__empty">Cargando visitas…</p></div>' +
      '</section>'
    );
  }

  /* ——— Un panel por sitio: cada área de la empresa (skill) es un sitio — p. ej. «Onboarding» (refactorii.com) y
   * «Semantic IDE». El cluster filtra por ?area= ; «Todos» suma todo. ——— */
  var LIVE_AREA_KEY = 'p2l_panel_live_area';
  var liveArea = '';
  try { liveArea = localStorage.getItem(LIVE_AREA_KEY) || ''; } catch (_) { liveArea = ''; }
  var liveAreaCounts = {};
  function liveAreaList() {
    var c = state.company || {};
    var out = [];
    var seen = {};
    (Array.isArray(c.areas) ? c.areas : []).forEach(function (a) {
      if (!a || !a.key || a.active === false || seen[a.key]) return;
      seen[a.key] = true;
      out.push({ key: a.key, label: a.label || a.key });
    });
    Object.keys(liveAreaCounts).forEach(function (k) {
      if (k && !seen[k]) { seen[k] = true; out.push({ key: k, label: k }); }
    });
    return out;
  }
  function liveAreaLabel(key) {
    var hit = liveAreaList().filter(function (a) { return a.key === key; })[0];
    return hit ? hit.label : key;
  }
  function liveTabsHtml() {
    var areas = liveAreaList();
    if (!areas.length) return '';
    if (liveArea && !areas.some(function (a) { return a.key === liveArea; })) liveArea = '';
    var tab = function (key, label) {
      var n = key ? liveAreaCounts[key] : null;
      return '<button type="button" role="tab" class="tg-live__tab' + (liveArea === key ? ' is-on' : '') + '" data-live-area="' + esc(key) + '"' +
        ' aria-selected="' + (liveArea === key) + '">' + esc(label) + (n != null ? ' <b>' + n + '</b>' : '') + '</button>';
    };
    return tab('', 'Todos los sitios') + areas.map(function (a) { return tab(a.key, a.label); }).join('');
  }
  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-live-area]') : null;
    if (!btn) return;
    liveArea = btn.getAttribute('data-live-area') || '';
    try { localStorage.setItem(LIVE_AREA_KEY, liveArea); } catch (_) {}
    var tabs = document.getElementById('tg-live-tabs');
    if (tabs) tabs.innerHTML = liveTabsHtml();
    var body = document.getElementById('tg-live-body');
    if (body) body.innerHTML = '<p class="tg-chats__empty">Cargando visitas…</p>';
    liveLastSig = '';
    pollAnalytics();
  });

  function liveAgo(iso) {
    var s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
    if (s < 60) return 'hace ' + s + ' s';
    var m = Math.round(s / 60);
    if (m < 60) return 'hace ' + m + ' min';
    var h = Math.round(m / 60);
    if (h < 24) return 'hace ' + h + ' h';
    return 'hace ' + Math.round(h / 24) + ' d';
  }

  var LIVE_STATE = { online: 'En línea', idle: 'Inactivo', left: 'Salió', offline: 'Fuera' };
  var LIVE_SOURCE = { directo: '🔗 Directo', buscador: '🔎 Buscador', redes: '📣 Redes', whatsapp: '💬 WhatsApp' };
  var LIVE_DEVICE = { mobile: '📱 Móvil', desktop: '💻 Escritorio' };

  /* País: bandera en imagen (Windows no dibuja los emojis de banderas) + nombre en español. */
  var liveRegionNames = null;
  try {
    liveRegionNames = new Intl.DisplayNames(['es'], { type: 'region' });
  } catch (_) {
    liveRegionNames = null;
  }
  function liveCountryName(code) {
    var c = String(code || '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(c)) return 'Sin país';
    try {
      return (liveRegionNames && liveRegionNames.of(c)) || c;
    } catch (_) {
      return c;
    }
  }
  function liveFlag(code) {
    var c = String(code || '').toLowerCase();
    if (!/^[a-z]{2}$/.test(c)) return '<span class="tg-flag tg-flag--none" aria-hidden="true">🌐</span>';
    return '<img class="tg-flag" src="https://flagcdn.com/24x18/' + c + '.png" width="24" height="18" alt="" onerror="this.style.display=\'none\'" />';
  }
  function liveCountryChip(code, extra) {
    return (
      '<span class="tg-country" title="' + esc(liveCountryName(code)) + '">' +
      liveFlag(code) + '<span>' + esc(liveCountryName(code)) + (extra != null ? ' · ' + extra : '') + '</span></span>'
    );
  }

  function liveChips(rows, label, labelOf) {
    if (!rows || !rows.length) return '';
    return (
      '<div class="tg-live__facet"><span class="tg-live__lbl">' + label + '</span><div class="tg-live__vals">' +
      rows.map(function (r) {
        var text = labelOf ? labelOf(r.value) : r.value;
        return '<span class="tg-chip">' + esc(text) + ' <b>' + r.count + '</b></span>';
      }).join('') +
      '</div></div>'
    );
  }

  function liveCountries(rows) {
    if (!rows || !rows.length) return '';
    return (
      '<div class="tg-live__facet"><span class="tg-live__lbl">País</span><div class="tg-live__vals">' +
      rows.map(function (r) { return liveCountryChip(r.value, r.count); }).join('') +
      '</div></div>'
    );
  }

  /* Guía en pantalla: el asesor entra a la MISMA página del visitante con la sala en el hash; p2l-wa.js lo nombra «Asesor · …». */
  var ADVISOR_KEY = 'p2l_panel_advisor';
  function advisorName() {
    try { return localStorage.getItem(ADVISOR_KEY) || ''; } catch (_) { return ''; }
  }
  function cobrowseJoinUrl(cb) {
    if (!cb || !/^p2l[a-f0-9]{32}$/.test(String(cb.room || ''))) return '';
    var base = '';
    try {
      var u = new URL(String(cb.url || ''));
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
      // Con la query (p. ej. ?algo=two-sum&code=java del Semantic IDE): el cluster ya quitó lo sensible.
      base = u.origin + u.pathname + u.search;
    } catch (_) { return ''; }
    return base + '#&togetherjs=' + cb.room + '&p2l-asesor=' + encodeURIComponent(advisorName() || 'Asesor');
  }
  function cobrowseRowHtml(cb, p) {
    /* Sin Asistencia en línea en el plan no se muestra el link para que el asesor se una. */
    if (!planOn('liveAssist')) return '';
    if (!cb) {
      // Solo se puede asistir a quien la pidió (el visitante acepta en su pantalla): se dice claro.
      return p && p.state !== 'left'
        ? '<span class="tg-live__nocb">Navegando · aún no pidió Asistencia en línea</span>'
        : '';
    }
    var url = cobrowseJoinUrl(cb);
    return (
      '<span class="tg-live__cb">🟢 Pidió Asistencia en línea' + (cb.site ? ' en <b>' + esc(cb.site) + '</b>' : '') +
      ' · IA ✓ · ' + (cb.advisor ? 'asesor ✓' : 'sin asesor') +
      (url ? ' <a href="' + esc(url) + '" target="_blank" rel="noopener">Unirse como asesor' +
        (advisorName() ? '' : ' (pon tu nombre arriba)') + ' ↗</a>' : '') +
      '</span>'
    );
  }
  document.addEventListener('change', function (e) {
    if (!e.target || e.target.id !== 'tg-live-advisor') return;
    try { localStorage.setItem(ADVISOR_KEY, String(e.target.value || '').trim().slice(0, 40)); } catch (_) {}
    liveLastSig = '';
  });

  function liveNowHtml(live) {
    var rows = (live || []).filter(function (p) { return p.state === 'online' || p.state === 'idle' || p.cobrowse; });
    rows.sort(function (a, b) { return (b.cobrowse ? 1 : 0) - (a.cobrowse ? 1 : 0); });
    if (!rows.length) return '<p class="tg-live__none">Nadie en ' + esc(liveArea ? liveAreaLabel(liveArea) : 'tus páginas') + ' en este momento.</p>';
    return (
      '<ul class="tg-live__now">' +
      rows.slice(0, 12).map(function (p) {
        return (
          '<li class="tg-live__now-row">' +
          '<span class="tg-live__dot is-' + esc(p.state) + '" title="' + esc(LIVE_STATE[p.state] || p.state) + '"></span>' +
          liveFlag(p.country) +
          '<span class="tg-live__who"><strong>Visitante ' + esc(String(p.visitor || '').slice(0, 6)) +
          ' <em class="tg-live__badge is-' + esc(p.state) + '">' + esc(LIVE_STATE[p.state] || p.state) + '</em></strong>' +
          '<small>' + esc(liveCountryName(p.country)) + ' · ' + esc(LIVE_DEVICE[p.device] || p.device || '') +
          (p.area && !liveArea ? ' · <b>' + esc(liveAreaLabel(p.area)) + '</b>' : '') +
          ' · viendo <code>' + esc(p.path || '/') + '</code> · ' + esc(liveAgo(p.at)) + '</small>' +
          cobrowseRowHtml(p.cobrowse, p) + '</span>' +
          '</li>'
        );
      }).join('') +
      '</ul>'
    );
  }

  /* Redibuja solo si cambiaron los datos (o cada 30 s para refrescar los «hace X min»): sin parpadeo de banderas. */
  var liveLastSig = '';
  var liveLastAt = 0;
  function renderAnalytics(d) {
    var body = document.getElementById('tg-live-body');
    var dot = document.getElementById('tg-live-dot');
    if (!body) return;
    var sig = '';
    try {
      sig = JSON.stringify([d && d.counters, d && d.live, d && d.visitors, d && d.countries, d && d.sources, d && d.devices, d && d.topPaths, d && d.campaigns]);
    } catch (_) {}
    if (sig && sig === liveLastSig && Date.now() - liveLastAt < 30000 && body.querySelector('.tg-live__tiles')) return;
    liveLastSig = sig;
    liveLastAt = Date.now();
    // Conteo de visitas por sitio (7 días) para las pestañas: llega completo en «Todos los sitios».
    if (!liveArea && d && Array.isArray(d.areas)) {
      liveAreaCounts = {};
      d.areas.forEach(function (r) { if (r && r.value) liveAreaCounts[r.value] = r.count; });
    }
    var tabsEl = document.getElementById('tg-live-tabs');
    if (tabsEl) tabsEl.innerHTML = liveTabsHtml();
    if (dot) {
      dot.textContent = '● En vivo';
      dot.classList.add('is-on');
    }
    var k = (d && d.counters) || {};
    var tiles = [
      ['En línea ahora', k.online || 0, 'is-online'],
      ['Inactivos', k.idle || 0, 'is-idle'],
      ['Visitas hoy', k.visitsToday || 0, ''],
      ['Visitantes hoy', k.visitorsToday || 0, ''],
      ['Visitas · 7 días', k.visitsWeek || 0, 'is-week'],
      ['Visitantes · 7 días', k.visitorsWeek || 0, 'is-week']
    ];
    var nowRows = ((d && d.live) || []).filter(function (p) { return p.state === 'online' || p.state === 'idle'; });
    var rows = (d && d.visitors) || [];
    var facets =
      liveCountries(d && d.countries) +
      liveChips(d && d.sources, 'Origen', function (v) { return LIVE_SOURCE[v] || v; }) +
      liveChips(d && d.campaigns, 'Campañas') +
      liveChips(d && d.devices, 'Dispositivo', function (v) { return LIVE_DEVICE[v] || v; }) +
      liveChips(d && d.topPaths, 'Páginas');
    var listHtml;
    if (!rows.length) {
      listHtml = '<p class="tg-live__none">Aún no hay visitas. Cuando alguien entre a tu landing aparece aquí, en vivo.</p>';
    } else {
      listHtml =
        '<ul class="tg-live__list">' +
        rows.slice(0, 40).map(function (v) {
          var st = v.state || 'offline';
          return (
            '<li class="tg-live__row">' +
            '<span class="tg-live__dot is-' + esc(st) + '" title="' + esc(LIVE_STATE[st] || st) + '"></span>' +
            liveFlag(v.country) +
            '<span class="tg-live__who">' +
            '<strong>Visitante ' + esc(String(v.visitor || '').slice(0, 6)) + '</strong>' +
            '<small>' + esc(LIVE_STATE[st] || st) + ' · ' + esc(liveAgo(v.lastAt)) +
            ' · ' + esc(liveCountryName(v.country)) +
            (v.device ? ' · ' + esc(LIVE_DEVICE[v.device] || v.device) : '') +
            (v.source ? ' · ' + esc(LIVE_SOURCE[v.source] || v.source) : '') + '</small>' +
            (v.paths && v.paths.length
              ? '<span class="tg-live__paths">' + v.paths.map(function (p) { return '<code>' + esc(p) + '</code>'; }).join('') + '</span>'
              : '') +
            '</span>' +
            '<span class="tg-chip tg-live__visits">' + v.visits + ' visita' + (v.visits === 1 ? '' : 's') + '</span>' +
            '</li>'
          );
        }).join('') +
        '</ul>';
    }
    var html =
      '<ul class="tg-live__tiles">' +
      tiles.map(function (t) {
        return '<li class="tg-live__tile ' + t[2] + '"><b>' + t[1] + '</b><span>' + t[0] + '</span></li>';
      }).join('') +
      '</ul>' +
      (facets ? '<div class="tg-live__facets">' + facets + '</div>' : '') +
      '<div class="tg-live__split">' +
      '<div class="tg-live__col">' +
      '<h3 class="tg-live__h">Ahora en ' + esc(liveArea ? liveAreaLabel(liveArea) : 'tus páginas') + ' <span class="tg-live__count">' + nowRows.length + '</span></h3>' +
      liveNowHtml(d && d.live) +
      '</div>' +
      '<div class="tg-live__col">' +
      '<h3 class="tg-live__h">Visitantes · últimos 7 días <span class="tg-live__count">' + rows.length + '</span></h3>' +
      listHtml +
      '</div>' +
      '</div>';
    body.innerHTML = html;
  }

  function pollAnalytics() {
    if (!state.token || !document.getElementById('tg-live-body')) return;
    var asked = liveArea;
    api('/public/portal/analytics' + (asked ? '?area=' + encodeURIComponent(asked) : ''))
      .then(function (d) {
        if (asked !== liveArea) return; // cambió de pestaña mientras llegaba
        renderAnalytics(d);
      })
      .catch(function () {
        var dot = document.getElementById('tg-live-dot');
        if (dot) {
          dot.textContent = '○ Sin conexión';
          dot.classList.remove('is-on');
        }
      });
  }

  function chatsSectionHtml() {
    return (
      '<section class="tg-panel tg-board__chats tg-chats">' +
      '<div class="tg-panel__head"><div><h2>Conversaciones en vivo</h2>' +
      '<p class="tg-ctx__lead">Mensajes reales del webhook ↔ bot (memoria corta en BD).</p></div>' +
      '<div class="tg-chats__status">' +
      '<span class="tg-chats__live" id="tg-chat-live">○ Polling</span>' +
      '<span class="tg-muted" id="tg-chat-count">0 hilos</span></div></div>' +
      '<div class="tg-chats__body">' +
      '<aside class="tg-chats__list" id="tg-chat-list" aria-label="Hilos de WhatsApp"></aside>' +
      '<div class="tg-chats__thread" id="tg-chat-thread"></div>' +
      '</div></section>'
    );
  }

  /** El id viaja en la ruta (/company/<id>), en ?c= o en el hash. */
  function readCompanyId() {
    var injected = window.TG_COMPANY_ID || '';
    if (/^[a-f\d]{24}$/i.test(injected)) return String(injected).toLowerCase();
    var m = location.pathname.match(/\/company\/([a-f\d]{24})/i);
    if (m) return m[1].toLowerCase();
    var q = new URLSearchParams(location.search).get('c') || '';
    if (/^[a-f\d]{24}$/i.test(q)) return q.toLowerCase();
    var h = (location.hash || '').replace(/^#\/?(company\/)?/, '');
    return /^[a-f\d]{24}$/i.test(h) ? h.toLowerCase() : '';
  }

  function tokenKey() {
    return TOKEN_PREFIX + state.companyId;
  }

  function loadToken() {
    try {
      return localStorage.getItem(tokenKey()) || '';
    } catch (_) {
      return '';
    }
  }

  function saveToken(t) {
    try {
      if (t) localStorage.setItem(tokenKey(), t);
      else localStorage.removeItem(tokenKey());
    } catch (_) {}
  }

  /* ── API ─────────────────────────────────────────────────────────────── */

  function api(path, opts) {
    opts = opts || {};
    var headers = { 'Content-Type': 'application/json' };
    if (state.token) headers.Authorization = 'Bearer ' + state.token;
    return fetch(API + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (res) {
      return res.text().then(function (txt) {
        var data = null;
        try {
          data = txt ? JSON.parse(txt) : null;
        } catch (_) {
          data = { message: txt };
        }
        if (!res.ok) {
          var err = new Error((data && (data.message || data.error)) || 'HTTP ' + res.status);
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  /* ── pantalla de acceso ──────────────────────────────────────────────── */

  function renderGate(msg) {
    mountP2lSupportChat(false);
    var root = $('#tg-root');
    root.className = 'tg-co';
    root.innerHTML =
      '<div class="tg-gate"><div class="tg-gate__card">' +
      '<p class="tg-gate__brand">P2L</p>' +
      '<p class="tg-gate__eyebrow">Panel de empresa · Bot WhatsApp IA</p>' +
      '<p class="tg-gate__lead">Escribe la clave de empresa que te entregó el cluster. ' +
      'Solo la primera vez: después este enlace abrirá tu panel directamente.</p>' +
      (state.companyId ? '<code class="tg-gate__id">' + esc(state.companyId) + '</code>' : '') +
      (msg ? '<p class="tg-err">' + esc(msg) + '</p>' : '') +
      '<label class="tg-field"><span>Clave de empresa</span>' +
      '<input id="tg-key" type="password" autocomplete="current-password" placeholder="Clave de empresa" /></label>' +
      '<button type="button" class="tg-btn" id="tg-enter">Entrar a mi panel</button>' +
      '<p class="tg-gate__foot">¿Perdiste la clave? Escríbenos y te la regeneramos.</p>' +
      '</div></div>';

    var input = $('#tg-key');
    var btn = $('#tg-enter');
    input.focus();
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') btn.click();
    });
    btn.addEventListener('click', function () {
      var key = input.value.trim();
      if (!key) return renderGate('Escribe tu clave de empresa.');
      btn.disabled = true;
      btn.textContent = 'Entrando…';
      api('/public/portal/login', {
        method: 'POST',
        body: { companyId: state.companyId, companyKey: key }
      })
        .then(function (out) {
          state.token = out.token;
          saveToken(out.token);
          state.company = out.company;
          state.connection = out.connection;
          renderPanel();
        })
        .catch(function (e) {
          renderGate(e.message || 'No pudimos validar la clave.');
        });
    });
  }

  /* ── panel ───────────────────────────────────────────────────────────── */

  function geoUsageHtml(c) {
    var g = c.components && c.components.geoapify;
    var u = c.geoUsage;
    if (!g || !g.enabled) {
      return (
        '<section class="tg-panel tg-board__geo">' +
        '<div class="tg-panel__head"><h2>Consumo Geoapify</h2><span class="tg-chip tg-chip--off">sin activar</span></div>' +
        '<p class="tg-muted">Georreferenciación (direcciones, rutas, movilidad). ' +
        (planOn('geoapify') ? 'Tu plan la incluye: pide al Nitro Cluster que conecte la API key.' : 'Tu plan no la incluye.') +
        '</p></section>'
      );
    }
    u = u || { requests: 0, monthRequests: 0 };
    var last = u.lastCall && u.lastCall.at ? formatWhen(u.lastCall.at) : '';
    return (
      '<section class="tg-panel tg-board__geo">' +
      '<div class="tg-panel__head"><h2>Consumo Geoapify</h2><span class="tg-chip">esta empresa</span></div>' +
      '<div class="tg-ai__row"><span class="tg-ai__big">' + (u.requests || 0) + '<small> consultas hoy</small></span></div>' +
      '<p class="tg-muted tg-ai__line">' + (u.monthRequests || 0) + ' en el mes' +
      (u.errors ? ' · ' + u.errors + ' con error' : '') +
      (last ? ' · última ' + esc(last) : '') +
      '</p></section>'
    );
  }

  function patchGeoUsage(company) {
    if (!company || !state.company) return;
    state.company.geoUsage = company.geoUsage;
    state.company.components = company.components || state.company.components;
    var host = document.querySelector('.tg-board__geo');
    var html = geoUsageHtml(state.company);
    if (!html) {
      if (host) host.remove();
      return;
    }
    if (!host) {
      var ai = document.querySelector('.tg-board__ai');
      if (!ai) return;
      var wrap = document.createElement('div');
      wrap.innerHTML = html;
      if (wrap.firstElementChild) ai.insertAdjacentElement('afterend', wrap.firstElementChild);
      return;
    }
    var wrap2 = document.createElement('div');
    wrap2.innerHTML = html;
    if (wrap2.firstElementChild) host.replaceWith(wrap2.firstElementChild);
  }

  function aiUsageHtml(u) {
    if (!u) return '';
    if (!u.groqEnabled) {
      return (
        '<section class="tg-panel tg-board__ai">' +
        '<div class="tg-panel__head"><h2>Consumo de IA</h2>' +
        '<span class="tg-chip">' + esc(u.model) + '</span></div>' +
        '<p class="tg-muted">Sin clave de Groq configurada: el bot responde con el mensaje base, sin IA. ' +
        'Pídele al cluster que active tu cuenta de Groq.</p></section>'
      );
    }
    var fill =
      u.quotaExhausted || u.percentUsed >= 95
        ? ' tg-ai__fill--danger'
        : u.percentUsed >= 75
          ? ' tg-ai__fill--warn'
          : '';
    var extra = '';
    if (u.fallbacks || u.errors) {
      extra +=
        '<p class="tg-muted tg-ai__line">' + u.fallbacks + ' respuestas sin IA hoy' +
        (u.errors ? ' · ' + u.errors + ' con error' : '') + '</p>';
    }
    if (u.lastCall) {
      extra +=
        '<p class="tg-muted tg-ai__line">Última: ' + esc(formatWhen(u.lastCall.at)) + ' · ' +
        (u.lastCall.source === 'groq' ? 'generada con IA' : 'mensaje base') +
        (u.lastCall.error ? ' · ' + esc(u.lastCall.error) : '') + '</p>';
    }
    return (
      '<section class="tg-panel tg-board__ai">' +
      '<div class="tg-panel__head"><h2>Consumo de IA</h2>' +
      '<span class="tg-chip">' + esc(u.model) + '</span></div>' +
      '<div class="tg-ai__row"><span class="tg-ai__big">' + u.requests +
      '<small> / ' + u.limit + ' respuestas con IA hoy</small></span>' +
      '<span class="tg-ai__cost">' + formatUsd(u.costUsd.total) + '</span></div>' +
      '<div class="tg-ai__bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' +
      u.percentUsed + '"><div class="tg-ai__fill' + fill + '" style="width:' + u.percentUsed + '%"></div></div>' +
      '<p class="tg-muted tg-ai__line">' + formatTokens(u.promptTokens) + ' tok entrada · ' +
      formatTokens(u.completionTokens) + ' tok salida · ' + u.tokenPercentUsed +
      '% del cupo diario de tokens' +
      (u.quotaExhausted ? '<strong class="tg-ai__warn"> · cupo agotado</strong>' : '') + '</p>' +
      '<p class="tg-muted tg-ai__line">Mes ' + esc(u.month.key) + ': ' + u.month.requests +
      ' respuestas · ' + formatTokens(u.month.totalTokens) + ' tok · <strong>' +
      formatUsd(u.month.costUsd.total) + '</strong></p>' +
      extra +
      '</section>'
    );
  }

  function waSectionHtml(c, conn) {
    var managed = c.waManagedBy;
    if (managed !== 'customer' && managed !== 'hybrid') {
      return (
        '<section class="tg-panel tg-board__wa"><h2>WhatsApp Cloud API</h2>' +
        '<p class="tg-muted">El cluster configura Meta por ti. Webhook: <code>' +
        esc((conn && conn.webhookUrl) || '') + '</code></p></section>'
      );
    }
    var HINT_BM = 'impórtalo de tu cuenta de WhatsApp en business.facebook.com';
    var HINT_APP = 'impórtalo de developers.facebook.com › configuración de la app › configuración básica';
    var HINT_TOKEN = 'impórtalo desde business.facebook.com → Usuarios del sistema → Generar token → token permanente';
    var f = function (id, label, hint, ph, val, type) {
      return (
        '<label class="tg-field"><span>' + esc(label) +
        (hint ? ' <em class="tg-hint">' + esc(hint) + '</em>' : '') + '</span>' +
        '<input id="' + id + '" type="' + (type || 'text') + '" placeholder="' + esc(ph) +
        '" value="' + esc(val || '') + '" /></label>'
      );
    };
    conn = conn || {};
    // Campo azul de solo lectura: el backend lo emite, el cliente solo lo copia a Meta.
    var ro = function (id, label, hint, val, btnId, btnTitle) {
      return (
        '<label class="tg-field tg-span-full"><span>' + esc(label) +
        ' <em class="tg-hint">' + esc(hint) + '</em></span>' +
        '<span class="tg-ro-wrap">' +
        '<input id="' + id + '" class="tg-input--ro" readonly tabindex="-1" value="' + esc(val || '') + '" />' +
        '<button type="button" class="tg-copy" id="' + btnId + '" title="' + esc(btnTitle) + '">' +
        '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" ' +
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<rect x="9" y="9" width="12" height="12" rx="2"></rect>' +
        '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>' +
        '</svg></button></span></label>'
      );
    };
    return (
      '<section class="tg-panel tg-board__wa">' +
      '<div class="tg-panel__head"><h2>Conexión WhatsApp</h2>' +
      '<button type="button" class="tg-btn sm" id="tg-save-wa">Guardar WA</button></div>' +
      '<p class="tg-muted">Salud: <strong>' + esc(conn.health || 'unknown') + '</strong> · Último webhook: ' +
      (conn.lastWebhookAt ? esc(formatWhen(conn.lastWebhookAt)) : 'aún no llega ninguno') + '</p>' +
      '<div class="tg-grid tg-grid--wa">' +
      f('tg-wa-app', 'Meta App ID', HINT_BM, 'App ID', conn.metaAppId) +
      f('tg-wa-waba', 'WABA ID', HINT_BM, 'WABA ID', conn.wabaId) +
      f('tg-wa-phone', 'Phone Number ID', HINT_BM, 'Phone Number ID', conn.phoneNumberId) +
      f('tg-wa-display', 'Número visible', '', '+57…', conn.displayPhone) +
      ro(
        'tg-wa-webhook',
        'Webhook',
        'este es el webhook del bot en la app de Meta, en developers.facebook.com — ' +
          'Paso 2: Configuración de producción › URL de devolución de llamada',
        conn.webhookUrl,
        'tg-copy-webhook',
        'Copiar webhook'
      ) +
      ro(
        'tg-wa-verify',
        'Verify token',
        'expórtalo al campo «Token de verificación» del Paso 2: Configuración de producción, ' +
          'en developers.facebook.com — lo genera el cluster, es de solo lectura',
        conn.verifyToken,
        'tg-copy-verify',
        'Copiar verify token'
      ) +
      f('tg-wa-secret', 'App Secret', HINT_APP, conn.hasAppSecret ? '•••• guardado' : 'App Secret', '', 'password') +
      f('tg-wa-token', 'Access Token', HINT_TOKEN, conn.hasAccessToken ? '•••• guardado' : 'Access Token', '', 'password') +
      '</div></section>'
    );
  }

  function skillLearnHtml() {
    return (
      '<p class="tg-learn">Aprender más ' +
      '<a href="https://agentskills.io/" target="_blank" rel="noopener noreferrer">agentskills.io</a>' +
      '<a href="https://skills.md/" target="_blank" rel="noopener noreferrer">skills.md</a></p>'
    );
  }

  function wabaReady(c, conn) {
    var caps = c && c.planSpec && c.planSpec.agentCapabilities;
    var contracted = !caps || typeof caps.whatsapp !== 'boolean' || caps.whatsapp === true;
    var digits = String((conn && conn.displayPhone) || '').replace(/\D/g, '');
    return contracted && !!(conn && conn.phoneNumberId && conn.hasAccessToken && digits.length >= 8);
  }

  function waFloatSnippet(link, phoneLabel, companyId, ready) {
    var off = ready ? '' : ' is-off';
    var href = ready ? link : '#';
    var attrs = ready
      ? ' target="_blank" rel="noopener noreferrer"'
      : ' aria-disabled="true" title="Contrata o configura WhatsApp (WABA Meta) para activar este botón"';
    return '<style>\n' +
      '.wa-float {\n' +
      '  position: fixed;\n' +
      '  right: 18px;\n' +
      '  bottom: 18px;\n' +
      '  z-index: 40;\n' +
      '  width: 56px;\n' +
      '  height: 56px;\n' +
      '  display: block;\n' +
      '  line-height: 0;\n' +
      '  filter: drop-shadow(0 8px 16px rgba(0, 0, 0, 0.28));\n' +
      '}\n' +
      '.wa-float svg { width: 56px; height: 56px; display: block; }\n' +
      '.wa-float:hover { filter: drop-shadow(0 8px 16px rgba(0, 0, 0, 0.28)) brightness(1.06); }\n' +
      '.wa-float.is-off { filter: grayscale(1); opacity: 0.55; cursor: not-allowed; }\n' +
      '.wa-float.is-off:hover { filter: grayscale(1); }\n' +
      '</style>\n' +
      '<a id="p2l-wa-float" class="wa-float' + off + '" href="' + href + '"' + attrs + ' data-company-id="' + esc(companyId || '') + '" aria-label="WhatsApp ' + phoneLabel + '">\n' +
      '  <svg viewBox="-2.73 0 1225.016 1225.016" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">\n' +
      '    <path fill="#E0E0E0" d="M1041.858 178.02C927.206 63.289 774.753.07 612.325 0 277.617 0 5.232 272.298 5.098 606.991c-.039 106.986 27.915 211.42 81.048 303.476L0 1225.016l321.898-84.406c88.689 48.368 188.547 73.855 290.166 73.896h.258.003c334.654 0 607.08-272.346 607.222-607.023.056-162.208-63.052-314.724-177.689-429.463zm-429.533 933.963h-.197c-90.578-.048-179.402-24.366-256.878-70.339l-18.438-10.93-191.021 50.083 51-186.176-12.013-19.087c-50.525-80.336-77.198-173.175-77.16-268.504.111-278.186 226.507-504.503 504.898-504.503 134.812.056 261.519 52.604 356.814 147.965 95.289 95.36 147.728 222.128 147.688 356.948-.118 278.195-226.522 504.543-504.693 504.543z"/>\n' +
      '    <linearGradient id="waFloatGreen" gradientUnits="userSpaceOnUse" x1="609.77" y1="1190.114" x2="609.77" y2="21.084">\n' +
      '      <stop offset="0" stop-color="#20b038"/>\n' +
      '      <stop offset="1" stop-color="#60d66a"/>\n' +
      '    </linearGradient>\n' +
      '    <path fill="url(#waFloatGreen)" d="M27.875 1190.114l82.211-300.18c-50.719-87.852-77.391-187.523-77.359-289.602.133-319.398 260.078-579.25 579.469-579.25 155.016.07 300.508 60.398 409.898 169.891 109.414 109.492 169.633 255.031 169.57 409.812-.133 319.406-260.094 579.281-579.445 579.281-.023 0 .016 0 0 0h-.258c-96.977-.031-192.266-24.375-276.898-70.5l-307.188 80.548z"/>\n' +
      '    <path fill="#fff" fill-rule="evenodd" d="M462.273 349.294c-11.234-24.977-23.062-25.477-33.75-25.914-8.742-.375-18.75-.352-28.742-.352-10 0-26.25 3.758-39.992 18.766-13.75 15.008-52.5 51.289-52.5 125.078 0 73.797 53.75 145.102 61.242 155.117 7.5 10 103.758 166.266 256.203 226.383 126.695 49.961 152.477 40.023 179.977 37.523s88.734-36.273 101.234-71.297c12.5-35.016 12.5-65.031 8.75-71.305-3.75-6.25-13.75-10-28.75-17.5s-88.734-43.789-102.484-48.789-23.75-7.5-33.75 7.516c-10 15-38.727 48.773-47.477 58.773-8.75 10.023-17.5 11.273-32.5 3.773-15-7.523-63.305-23.344-120.609-74.438-44.586-39.75-74.688-88.844-83.438-103.859-8.75-15-.938-23.125 6.586-30.602 6.734-6.719 15-17.508 22.5-26.266 7.484-8.758 9.984-15.008 14.984-25.008 5-10.016 2.5-18.773-1.25-26.273s-32.898-81.67-46.234-111.326z"/>\n' +
      '    <path fill="#fff" d="M1036.898 176.091C923.562 62.677 772.859.185 612.297.114 281.43.114 12.172 269.286 12.039 600.137 12 705.896 39.633 809.13 92.156 900.13L7 1211.067l318.203-83.438c87.672 47.812 186.383 73.008 286.836 73.047h.255.003c330.812 0 600.109-269.219 600.25-600.055.055-160.343-62.328-311.108-175.649-424.53zm-424.601 923.242h-.195c-89.539-.047-177.344-24.086-253.93-69.531l-18.227-10.805-188.828 49.508 50.414-184.039-11.875-18.867c-49.945-79.414-76.312-171.188-76.273-265.422.109-274.992 223.906-498.711 499.102-498.711 133.266.055 258.516 52 352.719 146.266 94.195 94.266 146.031 219.578 145.992 352.852-.118 274.999-223.923 498.749-498.899 498.749z"/>\n' +
      '  </svg>\n' +
      '</a>\n' +
      '<script>\n' +
      '(function(){var el=document.getElementById("p2l-wa-float");if(!el)return;var id=el.getAttribute("data-company-id")||"";el.addEventListener("click",function(ev){if(el.classList.contains("is-off"))ev.preventDefault();});if(!id)return;fetch("https://www.refactorii.com/p2l-tenant/api/p2l-techguard-whatsapp-bot/public/company/"+encodeURIComponent(id)+"/channels").then(function(r){return r.ok?r.json():null;}).then(function(data){if(!data||!data.whatsapp||!data.waLink)return;el.classList.remove("is-off");el.setAttribute("href",data.waLink);el.setAttribute("target","_blank");el.setAttribute("rel","noopener noreferrer");el.removeAttribute("aria-disabled");el.removeAttribute("title");}).catch(function(){});})();\n' +
      '</script>';
  }

  function floatPack(c, conn) {
    var name = String((c && c.name) || '').trim() || 'tu empresa';
    var ready = wabaReady(c, conn);
    var digits = String((conn && conn.displayPhone) || '').replace(/\D/g, '');
    var text = 'Hola agente de ' + name + '! quiero mas info para mi negocio';
    var link = ready ? ('https://wa.me/' + digits + '?text=' + encodeURIComponent(text)) : '#';
    var label = digits ? ('+' + digits) : name;
    return { name: name, link: link, html: waFloatSnippet(link, label, state.companyId, ready) };
  }

  /* Disponible en el plan: marcada y, si es interna, con todas las externas que consume (INTERNAL_REQUIRES). */
  /* Guía en pantalla (co-navegación con agente IA + asesor): cómo funciona y qué falta para activarla. */
  function cobrowseGuideHtml(c) {
    var areas = (Array.isArray(c.areas) ? c.areas : []).filter(function (a) { return a && a.active !== false && a.key; });
    var withSkill = areas.filter(function (a) { return a.skillUrl; });
    var key = (withSkill[0] || areas[0] || {}).key || 'onboarding';
    var checks = [
      { ok: planOn('liveAssist'), label: 'Plan con Asistencia en línea.', hint: planOn('liveAssist') ? 'Incluida en tu plan.' : 'Desde el plan Growth: pide al Nitro Cluster un plan que incluya Asistencia en línea.' },
      { ok: withSkill.length > 0, label: 'Un área activa con su skill.', hint: withSkill.length ? 'El agente atenderá la guía con ese skill.' : 'Crea el área de tu landing y pega la URL de su skill.md.' },
      { ok: null, label: 'Script con la guía en tu landing.', hint: 'Agrega a tu etiqueta p2l-wa.js: data-monitor="' + esc(key) + '" data-cobrowse="on". Si tu página ya tiene su botón: data-headless="1" y llama P2LWA.cobrowse() desde él.' },
      { ok: null, label: 'Link de monitor para el asesor.', hint: 'Lo genera el Nitro Cluster por área (card Analytics). Ahí el asesor ve quién pide guía y toca «Unirse como asesor».' }
    ];
    var items = checks.map(function (k) {
      var cls = k.ok === true ? 'is-ok' : k.ok === false ? 'is-todo' : 'is-opt';
      var icon = k.ok === true ? '✓' : k.ok === false ? '!' : '○';
      return '<li class="' + cls + '"><span class="tg-cbg__icon">' + icon + '</span><span><b>' + k.label + '</b> ' + k.hint + '</span></li>';
    }).join('');
    return (
      '<section class="tg-cbg tg-field--wide">' +
      '<strong>Guía en pantalla · asistida por el agente IA y un asesor</strong>' +
      '<p>El visitante, el agente IA del área y un asesor humano navegan juntos tu página, en vivo.</p>' +
      '<ol>' +
      '<li><b>El visitante acepta</b> en el panel del botón («Guía en pantalla»). Nada se carga antes.</li>' +
      '<li><b>El agente IA ya está ahí:</b> saluda, responde con el skill del área y lo lleva a la sección que responde.</li>' +
      '<li><b>El asesor se suma</b> desde el monitor del área; el agente sigue en paralelo. De noche atiende solo el agente.</li>' +
      '<li><b>Todo queda medido</b> en el monitor del área: inicio, asesor y duración.</li>' +
      '</ol>' +
      '<p class="tg-cbg__sub">Qué hay que hacer para activarla</p><ul>' + items + '</ul>' +
      '<p class="tg-muted">Nunca se comparten contraseñas, tarjetas, correos ni teléfonos; marca con <code>data-p2l-private</code> lo que no deba verse. Para bloques sin título usa <code>data-p2l-section="…"</code>.</p>' +
      '</section>'
    );
  }

  function planOn(id) {
    if (!planOnRaw(id)) return false;
    return missingExternals(id, planOnRaw).length === 0;
  }

  function planOnRaw(id) {
    if (isEnterprise() && id !== 'github' && id !== 'landing') return true;
    var caps = state.company && state.company.planSpec && state.company.planSpec.agentCapabilities;
    if (caps && typeof caps[id] === 'boolean') return caps[id] === true;
    return id !== 'devopsChat';
  }

  function markPlanOff(el) {
    if (!el || el.classList.contains('is-plan-off')) return;
    el.classList.add('is-plan-off');
    el.querySelectorAll('input, textarea, select, button').forEach(function (node) {
      node.disabled = true;
    });
    if (!el.querySelector('.tg-plan-lock')) {
      var note = document.createElement('p');
      note.className = 'tg-plan-lock';
      note.textContent = 'Tu plan no incluye esta habilidad.';
      el.insertBefore(note, el.firstChild);
    }
  }

  function applyPlanLocks() {
    if (!planOn('groq')) markPlanOff(document.querySelector('.tg-board__ai'));
    if (!planOn('geoapify')) markPlanOff(document.querySelector('.tg-board__geo'));
    if (!planOn('chat')) markPlanOff(document.querySelector('.tg-board__chats'));
    if (!planOn('skill')) {
      var skill = document.getElementById('tg-skill');
      if (skill) markPlanOff(skill.closest('.tg-ctx__block'));
    }
    if (!planOn('skill')) {
      var caps = document.getElementById('tg-caps');
      if (caps) markPlanOff(caps.closest('.tg-ctx__block'));
      markPlanOff(document.querySelector('.tg-ctx__block--links'));
    }
    if (!planOn('whatsapp')) {
      markPlanOff(document.querySelector('.tg-board__wa'));
      markPlanOff(document.querySelector('.tg-board__tutorial'));
      markPlanOff(document.querySelector('.tg-float-kit'));
    }
    if (!planOn('dropbox')) markPlanOff(document.querySelector('.tg-board__dropbox'));
    var ctxSave = document.getElementById('tg-save-ctx');
    if (ctxSave && !planOn('skill')) ctxSave.disabled = true;
  }

  function isEnterprise() {
    var c = state.company || {};
    if (c.enterprise) return true;
    var spec = c.planSpec || {};
    var code = String(spec.code || '').toLowerCase();
    var name = String(spec.name || '').toLowerCase();
    return code === 'enterprise' || name === 'enterprise' || Number(c.plan) === 4;
  }

  /* ——— Paneles traspilados (MCP de white labels contratados en el Nitro Cluster) ———
   * El catálogo llega como window.TG_PANEL_ASSETS (lo inyecta clusterWaPanelPublish al publicar).
   * Contratado = fila { name: 'asset:<id>', type: 'panel', url, kind: '' } en company.mcpServers.
   */
  var ASSET_PREFIX = 'asset:';
  var MAX_MCP_ROWS = 20;
  var WHITE_LABEL_BASE = 'https://www.refactorii.com/p2l-tenant';
  /* Catálogo único inyectado al publicar (modelos_back/config/panelAssets.json). */
  var MCP_ASSET_CATALOG = Array.isArray(window.TG_PANEL_ASSETS) ? window.TG_PANEL_ASSETS.filter(function (a) {
    return a && typeof a.id === 'string' && typeof a.path === 'string';
  }) : [];
  /* Ids de habilidades de plan del cluster (PLAN_CAPABILITY_DEFS). */
  /* Externas = servicios que conecta la empresa; internas = lo que el cluster construye encima.
   * Misma tabla que src/config/capabilityTiers.js (una prueba verifica que coincidan). */
  var EXTERNAL_CAPABILITIES = ['github', 'groq', 'dropbox', 'whatsapp', 'atlas', 'geoapify'];
  var INTERNAL_REQUIRES = {"plans":["github"],"landing":["github"],"devopsChat":["github"],"analytics":["github","whatsapp"],"liveAssist":["github","whatsapp"],"skill":["groq","whatsapp"],"chat":["whatsapp","groq"],"coachMonitor":["groq"],"mobility":["geoapify"],"cad":["geoapify"]};
  function requiredExternals(id) {
    if (INTERNAL_REQUIRES[id]) return INTERNAL_REQUIRES[id].slice();
    for (var i = 0; i < MCP_ASSET_CATALOG.length; i++) {
      if (MCP_ASSET_CATALOG[i].id === id) return (MCP_ASSET_CATALOG[i].requires || [MCP_ASSET_CATALOG[i].dependsOn]).filter(function (e) { return EXTERNAL_CAPABILITIES.indexOf(e) >= 0; });
    }
    return [];
  }
  function missingExternals(id, includes) {
    if (EXTERNAL_CAPABILITIES.indexOf(id) >= 0) return [];
    return requiredExternals(id).filter(function (e) { return !includes(e); });
  }
  var PLAN_CAPABILITY_IDS = ['github', 'groq', 'dropbox', 'whatsapp', 'atlas', 'geoapify', 'plans', 'skill', 'chat', 'mobility', 'cad', 'devopsChat', 'landing', 'coachMonitor', 'analytics', 'liveAssist'];

  function assetById(id) {
    for (var i = 0; i < MCP_ASSET_CATALOG.length; i++) if (MCP_ASSET_CATALOG[i].id === id) return MCP_ASSET_CATALOG[i];
    return null;
  }
  function isAssetKind(kind) {
    return typeof kind === 'string' && kind.indexOf(ASSET_PREFIX) === 0 && Boolean(assetById(kind.slice(ASSET_PREFIX.length)));
  }
  function assetIdOf(kind) {
    return isAssetKind(kind) ? kind.slice(ASSET_PREFIX.length) : '';
  }
  function sanitizePanelUrl(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s || s.length > 500 || /\s/.test(s)) return '';
    try {
      var u = new URL(s);
      return u.protocol === 'https:' ? u.toString() : '';
    } catch (e) {
      return '';
    }
  }
  /* La vista previa embebida solo carga paneles de refactorii.com; el resto se abre en pestaña nueva. */
  function isTrustedPanelHost(raw) {
    var safe = sanitizePanelUrl(raw);
    if (!safe) return false;
    var host = new URL(safe).hostname.toLowerCase();
    return host === 'refactorii.com' || /\.refactorii\.com$/.test(host);
  }
  function mcpRows(c) {
    return (Array.isArray(c && c.mcpServers) ? c.mcpServers : []).filter(function (r) { return r && typeof r === 'object'; });
  }
  /* El panel se abre con la empresa que lo contrató: el white label carga su configuración. */
  function assetPanelUrl(url, companyId, assetId) {
    var safe = sanitizePanelUrl(url);
    if (!safe) return '';
    if (!/^[a-f\d]{24}$/i.test(String(companyId || '')) || !assetById(assetId)) return safe;
    var u = new URL(safe);
    u.searchParams.set('nitroCompany', String(companyId));
    u.searchParams.set('nitroAsset', assetId);
    return u.toString();
  }
  function cleanMcpRow(r) {
    return { name: String(r.name || ''), type: String(r.type || 'sse'), url: String(r.url || ''), kind: String(r.kind || '') };
  }
  function assetRowOf(c, id) {
    var rows = mcpRows(c);
    for (var i = 0; i < rows.length; i++) if (rows[i].name === ASSET_PREFIX + id) return rows[i];
    return null;
  }
  function contractedAssets(c) {
    return MCP_ASSET_CATALOG.filter(function (a) { return Boolean(assetRowOf(c, a.id)); }).map(function (a) {
      return { id: a.id, label: a.label, hint: a.hint, url: sanitizePanelUrl(assetRowOf(c, a.id).url) || (WHITE_LABEL_BASE + a.path) };
    });
  }
  /* Lista completa para section:'mcp' (reemplaza): conserva todas las filas y cambia solo la del panel. */
  function mcpWithAsset(c, id, url, keep) {
    var rest = mcpRows(c).filter(function (r) { return r.name !== ASSET_PREFIX + id; }).map(cleanMcpRow);
    if (!keep) return rest;
    if (rest.length >= MAX_MCP_ROWS) throw new Error('Ya hay ' + MAX_MCP_ROWS + ' MCP: quita uno primero.');
    var a = assetById(id);
    rest.push({ name: ASSET_PREFIX + id, type: 'panel', url: sanitizePanelUrl(url) || (WHITE_LABEL_BASE + a.path), kind: '' });
    return rest;
  }
  /* Filas asset:* que hay que conservar cuando otro formulario reescribe mcpServers. */
  function assetRowsToKeep(c) {
    return mcpRows(c).filter(function (r) { return typeof r.name === 'string' && r.name.indexOf(ASSET_PREFIX) === 0; }).map(cleanMcpRow);
  }
  /* Autogestión: el plan incluye el panel (agentCapabilities[id] === true, o enterprise). */
  function assetSelfManaged(id) {
    if (isEnterprise()) return true;
    var caps = state.company && state.company.planSpec && state.company.planSpec.agentCapabilities;
    return Boolean(caps && caps[id] === true);
  }
  function capacityCount(c) {
    var included = PLAN_CAPABILITY_IDS.filter(function (id) { return planOn(id); }).length;
    var assets = contractedAssets(c).length;
    var ext = EXTERNAL_CAPABILITIES.filter(function (id) { return planOn(id); }).length;
    return {
      included: included,
      total: PLAN_CAPABILITY_IDS.length,
      assets: assets,
      acquired: included + assets,
      external: { on: ext, total: EXTERNAL_CAPABILITIES.length },
      internal: { on: included - ext, total: PLAN_CAPABILITY_IDS.length - EXTERNAL_CAPABILITIES.length + MCP_ASSET_CATALOG.length },
      contracted: assets
    };
  }

  /* URL de la landing que el cluster creó con la empresa (repo en GitHub Pages con su p2l-wa.js).
   * Si no viene guardada y el panel vive en …/company/<id>/, la landing es la raíz de ese mismo sitio. */
  function landingUrlOf(c) {
    var u = String((c && c.landingUrl) || '').trim();
    if (/^https?:\/\//i.test(u)) return u;
    var m = String(location.pathname || '').match(/^(.*?)\/company\/[a-f\d]{24}/i);
    if (m && /github\.io$/i.test(location.hostname)) return location.origin + (m[1] || '') + '/';
    return '';
  }
  function landingShort(u) {
    return String(u || '').replace(/^https?:\/\//i, '').replace(/\/$/, '');
  }

  function companyHeadline(c) {
    var name = (c && c.name) || 'Empresa';
    var plan = (c && c.planSpec && c.planSpec.name) || '';
    var bits = [name, 'Bot WhatsApp IA'];
    if (plan) bits.push('Plan ' + plan);
    var cap = capacityCount(c || {});
    return bits.map(function (bit) { return esc(bit); }).join('<span class="tg-co__sep">|</span>') +
      '<span class="tg-cap-count" title="' + esc('Externas: servicios que conectas. Internas: lo que el cluster construye encima (solo si el plan incluye su externa). Contratadas: paneles traspilados.') + '">' +
      '<strong>' + cap.acquired + '</strong> habilidades adquiridas' +
      '<small class="tg-cap-tier tg-cap-tier--ext">' + cap.external.on + '/' + cap.external.total + ' externas</small>' +
      '<small class="tg-cap-tier tg-cap-tier--int">' + cap.internal.on + '/' + cap.internal.total + ' internas</small>' +
      '<small class="tg-cap-tier tg-cap-tier--asset">' + cap.contracted + ' contratada' + (cap.contracted === 1 ? '' : 's') + '</small></span>';
  }

  function dropboxSectionHtml(c) {
    var at = (c && c.agentTech) || {};
    var on = planOn('dropbox');
    return (
      '<section class="tg-panel tg-board__dropbox">' +
      '<div class="tg-panel__head"><div><h2>Dropbox</h2>' +
      '<p class="tg-muted">' +
      (on
        ? 'App key, app secret, refresh token y carpeta de esta empresa. El cluster también puede cargarlos en la tarjeta Dropbox.'
        : 'Tu plan no incluye Dropbox.') +
      '</p></div>' +
      (on ? '<button type="button" class="tg-btn sm" id="tg-save-dropbox">Guardar Dropbox</button>' : '') +
      '</div>' +
      (on
        ? '<div class="tg-grid">' +
          '<label class="tg-field"><span>App key</span><input id="tg-dbx-key" value="' + esc(at.dropboxAppKey) + '" placeholder="DROPBOX_APP_KEY" /></label>' +
          '<label class="tg-field"><span>Carpeta</span><input id="tg-dbx-folder" value="' + esc(at.dropboxAppFolder) + '" placeholder="DROPBOX_APP_FOLDER" /></label>' +
          '<label class="tg-field"><span>App secret</span><input id="tg-dbx-secret" type="password" autocomplete="off" placeholder="' + esc(at.hasDropboxAppSecret ? 'App secret · ••••' : 'DROPBOX_APP_SECRET') + '" /></label>' +
          '<label class="tg-field"><span>Refresh token</span><input id="tg-dbx-refresh" type="password" autocomplete="off" placeholder="' + esc(at.hasDropboxRefreshToken ? 'Refresh token · ••••' : 'DROPBOX_REFRESH_TOKEN') + '" /></label>' +
          '</div>'
        : '') +
      '</section>'
    );
  }

  var LOGO = {
    groq: '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="#F55036"/><path fill="#fff" d="M7.2 16.4 12 5.6l4.8 10.8h-2.1l-.9-2.1H10.2l-.9 2.1H7.2zm4.8-9.1-1.6 3.8h3.2L12 7.3z"/></svg>',
    dropbox: '<svg viewBox="0 0 24 24"><path fill="#0061FF" d="M6 1.5 12 5.4 6 9.3 0 5.4 6 1.5zm12 0 6 3.9-6 3.9-6-3.9 6-3.9zM0 13.2 6 9.3l6 3.9L6 17.1 0 13.2zm18-3.9 6 3.9L18 17.1l-6-3.9 6-3.9zM6 18.4l6-3.9 6 3.9-6 3.9-6-3.9z"/></svg>',
    whatsapp: '<svg viewBox="0 0 24 24"><path fill="#25D366" d="M12.04 2C6.58 2 2.15 6.4 2.15 11.83c0 1.74.46 3.44 1.34 4.94L2 22l5.39-1.41a10.1 10.1 0 0 0 4.65 1.18h.01c5.46 0 9.89-4.4 9.89-9.83C21.94 6.4 17.5 2 12.04 2zm5.76 13.86c-.24.68-1.4 1.25-1.94 1.33-.5.07-1.12.1-1.81-.11-.41-.13-.94-.31-1.62-.6-2.85-1.23-4.71-4.1-4.85-4.29-.14-.19-1.15-1.53-1.15-2.92 0-1.39.73-2.07 1-2.36.24-.26.64-.38 1.02-.38.12 0 .23 0 .33.01.3.01.45.03.65.5.24.58.82 2 .89 2.15.07.14.12.31.02.5-.09.19-.14.31-.28.48-.14.16-.29.36-.41.48-.14.14-.28.28-.12.55.16.26.71 1.17 1.52 1.9 1.05.93 1.93 1.22 2.2 1.36.28.14.44.12.6-.07.16-.19.69-.8.87-1.08.19-.26.37-.22.62-.13.26.1 1.62.76 1.9.9.28.14.46.21.53.33.07.12.07.68-.17 1.36z"/></svg>',
    atlas: '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="#001E2B"/><path fill="#00ED64" d="M12.2 3.2c.6 2.2-.2 3.6-1.4 5.1 2.4.2 4.8-.4 7.2-2.2-.4 5.2-.2 9.6-2.8 12.8-1.7 2.2-4 3.2-6.4 2.8.1-2.1.6-5 2.3-8.6-1.7 2.7-2.6 5.2-2.9 7.5-2.3-.4-3.8-2.2-3.8-4.8 0-4.4 2.4-8.4 6.6-11.8.4-.3.8-.6 1.2-.8z"/></svg>',
    geoapify: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#0B6E4F"/><path fill="#fff" d="M12 4.6c-3.1 0-5.4 2.3-5.4 5.3 0 4 5.4 9.5 5.4 9.5s5.4-5.5 5.4-9.5c0-3-2.3-5.3-5.4-5.3zm0 7.2a1.9 1.9 0 1 1 0-3.8 1.9 1.9 0 0 1 0 3.8z"/></svg>',
    p2l: '<svg viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#1a9f63"/><text x="16" y="21" text-anchor="middle" fill="#fff" font-size="11" font-weight="700" font-family="Inter,Arial">P2L</text></svg>'
  };

  var CARD_THREADS = [
    { from: 'groq', to: 'skill', color: '#f97316', label: 'La inferencia lee el skill' },
    { from: 'groq', to: 'chat', color: '#f97316', label: 'La inferencia responde en las conversaciones de WhatsApp' },
    { from: 'dropbox', to: 'skill', color: '#0061FF', label: 'Dropbox entra en el inventario de habilidades del agente si está activo' },
    { from: 'whatsapp', to: 'skill', color: '#25D366', label: 'El skill es el asistente de esa cuenta de WhatsApp' },
    { from: 'whatsapp', to: 'chat', color: '#25D366', label: 'Las conversaciones salen de la cuenta de WhatsApp' },
    { from: 'atlas', to: 'chat', color: '#d8b4fe', label: 'Los hilos se guardan en la base de datos' },
    { from: 'geoapify', to: 'mobility', color: '#0B6E4F', label: 'Movilidad geocodifica con Geoapify' },
    { from: 'geoapify', to: 'cad', color: '#0B6E4F', label: 'CAD alert panel usa Geoapify' }
  ];

  var modalKind = '';

  function on(v) {
    return v ? 'Activo' : 'Apagado';
  }

  /* Consumo de IA: card del tablero Enterprise que lleva a su pestaña (mismo ítem que en el cluster). */
  function aiUsageCard(c) {
    var u = c && c.aiUsage;
    var on = Boolean(u && u.groqEnabled);
    var month = u && u.month && u.month.costUsd ? Number(u.month.costUsd.total) || 0 : 0;
    return {
      kind: 'aiUsage', logo: 'p2l', wallpaper: true, label: 'Consumo de IA',
      state: on ? (u.requests + '/' + u.limit + ' respuestas hoy · US$' + (month < 1 ? month.toFixed(4) : month.toFixed(2)) + ' en el mes') : 'Sin clave de Groq: el agente responde sin IA',
      inCompanyPanel: true, active: on
    };
  }

  /* ── Áreas · skills por landing ──────────────────────────────────────────
   * La empresa nace con un skill base (skills/negocio.md) que usa la landing creada con ella y toda visita
   * sin área: se muestra fijo como «Skill base de onboarding». Las áreas se guardan con
   * PATCH /public/portal/company { areas } (mismo validador que el cluster: normalizeAreas). */
  var areasDraft = [];

  /* Plan Free: skill base fijo. Free/Starter: SIM, WABA e IA compartidas de P2L (las da el cluster). */
  function skillLocked() {
    return Boolean(state.company && state.company.skillLocked);
  }
  function sharedInfra() {
    return Boolean(state.company && state.company.sharedInfrastructure);
  }
  function upgradeHtml(kind) {
    var link = '<a class="tg-upgrade__cta" href="https://www.refactorii.com/whatsapp-ia-bot/#planes" target="_blank" rel="noopener">Ver planes →</a>';
    if (kind === 'skill') {
      return '<div class="tg-upgrade tg-field--wide"><strong>Skill base del plan Free · no editable</strong>' +
        '<p>Tu agente atiende con este skill: saluda, toma el nombre y la necesidad de cada cliente y te deja la conversación en el panel. ' +
        'Para enseñarle tu negocio (precios, horarios, productos) y escribir tus propios skills por área, pasa al plan <strong>Starter</strong>.</p>' + link + '</div>';
    }
    if (kind === 'whatsapp') {
      return '<div class="tg-upgrade tg-field--wide"><strong>Número compartido de P2L · incluido en tu plan</strong>' +
        '<p>Tu agente ya responde por el WhatsApp compartido de P2L: no tienes que configurar Meta. Tus clientes ven el nombre de la cuenta de P2L y llegan a tu agente por el botón de tu landing. ' +
        'Con el plan <strong>Growth</strong> tienes tu propia SIM y tu WABA, con el nombre de tu empresa.</p>' + link + '</div>';
    }
    if (kind === 'groq') {
      return '<div class="tg-upgrade tg-field--wide"><strong>IA compartida de P2L · incluida en tu plan</strong>' +
        '<p>Tu agente responde con la inferencia de P2L (Groq), dentro de las respuestas al mes de tu plan. No necesitas una clave propia.</p>' + link + '</div>';
    }
    return '';
  }

  function baseOnboardingSkill(c) {
    var sk = (c && Array.isArray(c.skills) && c.skills[0]) || {};
    var text = String(sk.content || '');
    var line = text.split('\n').map(function (l) { return l.trim(); }).filter(function (l) { return l && l.charAt(0) !== '#'; })[0] || '';
    return { path: sk.path || 'skills/negocio.md', excerpt: line.slice(0, 160), hasContent: Boolean(text.trim()) };
  }

  function baseOnboardingHtml(c) {
    var b = baseOnboardingSkill(c);
    return (
      '<div class="tg-ared__row tg-ared__row--base">' +
      '<div class="tg-ared__top"><strong>Skill base de onboarding</strong><code>' + esc(b.path) + '</code>' +
      '<span class="tg-ared__pill is-on">Por defecto</span></div>' +
      '<p class="tg-muted">Lo usa la landing creada con la empresa y toda visita que llegue sin área.' +
      (b.excerpt ? ' <em>«' + esc(b.excerpt) + '»</em>' : '') + '</p>' +
      (skillLocked()
        ? '<p class="tg-muted">Es el skill fijo del plan Free: no se edita. Pasa a Starter para escribir tus propios skills.</p>'
        : '<p class="tg-muted">Su texto se edita desde el Nitro Cluster (card Panel de empresa → Creación Áreas - Skills).</p>') +
      '</div>'
    );
  }

  function areaRowHtml(a, i) {
    return (
      '<div class="tg-ared__row' + (a.active === false ? ' is-off' : '') + '" data-area="' + i + '">' +
      '<div class="tg-ared__top"><strong>' + esc(a.label || 'Área nueva') + '</strong>' + (a.key ? '<code>' + esc(a.key) + '</code>' : '') +
      '<label class="tg-check"><input data-k="active" type="checkbox"' + (a.active === false ? '' : ' checked') + ' /> Activa</label>' +
      '<button type="button" class="tg-btn ghost sm" data-area-del="' + i + '">Quitar</button></div>' +
      '<div class="tg-ared__grid">' +
      '<label class="tg-field">Nombre<input data-k="label" maxlength="60" value="' + esc(a.label) + '" placeholder="Ventas" /></label>' +
      '<label class="tg-field">Clave (data-monitor)<input data-k="key" maxlength="40" value="' + esc(a.key) + '" placeholder="ventas" /></label>' +
      '<label class="tg-field tg-field--wide">Skill de esta área (Markdown) · se publica en tu landing como skills/' + esc(a.key || 'clave') + '.md al guardar' +
      '<textarea data-k="skillContent" rows="6" maxlength="20000" placeholder="# ' + esc(a.label || 'Área') + '&#10;&#10;Eres el asistente de …">' + esc(a.skillContent) + '</textarea></label>' +
      '<label class="tg-field tg-field--wide">URL del skill (https) · se llena sola al guardar, o pega tu propio .md<span class="tg-ared__url"><input data-k="skillUrl" value="' + esc(a.skillUrl) + '" placeholder="https://…/skills/ventas.md" />' +
      '<button type="button" class="tg-btn ghost sm" data-area-test="' + i + '">Probar</button></span></label>' +
      '<label class="tg-field tg-field--wide">Contexto<input data-k="context" maxlength="200" value="' + esc(a.context) + '" placeholder="Ej. landing de ventas" /></label>' +
      '</div><p class="tg-muted tg-ared__test" data-area-out="' + i + '">' + (a.skillUrl ? '' : (a.skillContent ? 'Skill escrito: se publica en tu landing al guardar.' : 'Sin skill: el área responde con el Skill base de onboarding.')) + '</p>' +
      '</div>'
    );
  }

  function areasEditorHtml(c) {
    return (
      '<div class="tg-ared tg-field--wide">' +
      baseOnboardingHtml(c) +
      '<div id="tg-m-areas">' + areasDraft.map(areaRowHtml).join('') + '</div>' +
      '<button type="button" class="tg-btn ghost sm" id="tg-m-add-area">+ Agregar área</button>' +
      '</div>'
    );
  }

  /* Lee los campos al borrador (conserva profile, que este editor no muestra). */
  function readAreasDraft() {
    var host = document.getElementById('tg-m-areas');
    if (!host) return areasDraft;
    Array.prototype.forEach.call(host.querySelectorAll('[data-area]'), function (row) {
      var i = Number(row.getAttribute('data-area'));
      var a = areasDraft[i] || {};
      ['label', 'key', 'skillUrl', 'context'].forEach(function (k) {
        var el = row.querySelector('[data-k="' + k + '"]');
        if (el) a[k] = String(el.value || '').trim();
      });
      var sk = row.querySelector('[data-k="skillContent"]');
      if (sk) a.skillContent = String(sk.value || '');
      var act = row.querySelector('[data-k="active"]');
      a.active = !act || act.checked;
      areasDraft[i] = a;
    });
    return areasDraft;
  }

  function renderAreasDraft() {
    var host = document.getElementById('tg-m-areas');
    if (host) host.innerHTML = areasDraft.map(areaRowHtml).join('');
  }

  function bindAreasEditor() {
    var add = document.getElementById('tg-m-add-area');
    var host = document.getElementById('tg-m-areas');
    if (!add || !host) return;
    add.addEventListener('click', function () {
      readAreasDraft();
      areasDraft.push({ key: '', label: '', skillUrl: '', context: '', active: true });
      renderAreasDraft();
    });
    host.addEventListener('click', function (ev) {
      var del = ev.target.closest('[data-area-del]');
      if (del) {
        readAreasDraft();
        areasDraft.splice(Number(del.getAttribute('data-area-del')), 1);
        renderAreasDraft();
        return;
      }
      var test = ev.target.closest('[data-area-test]');
      if (!test) return;
      var i = test.getAttribute('data-area-test');
      readAreasDraft();
      var out = host.querySelector('[data-area-out="' + i + '"]');
      var url = (areasDraft[Number(i)] || {}).skillUrl || '';
      if (out) out.textContent = 'Probando…';
      api('/public/portal/skill-test', { method: 'POST', body: { url: url } })
        .then(function (r) {
          if (!out) return;
          out.textContent = r && r.ok ? ('Skill OK · ' + (r.title || 'sin título') + ' · ' + r.chars + ' caracteres') : ('Skill con error: ' + ((r && r.error) || 'sin respuesta'));
        })
        .catch(function (e) { if (out) out.textContent = 'Skill con error: ' + ((e && e.message) || e); });
    });
  }

  /* Planes sin tablero MCP: sección propia para crear áreas y skills desde el panel. */
  function areasSectionHtml(c) {
    var list = (Array.isArray(c.areas) ? c.areas : []);
    var allowed = planOn('skill');
    var items = list.map(function (a) {
      return '<li><code>' + esc(a.key) + '</code> · ' + esc(a.label || a.key) + (a.active === false ? ' (apagada)' : '') + '</li>';
    }).join('');
    return (
      '<section class="tg-panel tg-board__areas">' +
      '<div class="tg-panel__head"><h2>Áreas · skills por landing</h2>' +
      (skillLocked()
        ? '<span class="tg-chip tg-chip--off">Skill fijo del plan Free</span>'
        : (allowed ? '<button type="button" class="tg-btn sm" id="tg-open-areas">Editar áreas</button>' : '<span class="tg-chip tg-chip--off">No incluido</span>')) +
      '</div>' +
      baseOnboardingHtml(c) +
      (items ? '<ul class="tg-ared__list">' + items + '</ul>' : (skillLocked() ? '' : '<p class="tg-muted">Aún no hay áreas: crea una para darle a otra landing su propio skill y su monitor.</p>')) +
      (skillLocked() ? upgradeHtml('skill') : (allowed ? '' : '<p class="tg-muted">Tu plan no incluye el Skill del agente: pide al Nitro Cluster un plan que lo incluya.</p>')) +
      '</section>'
    );
  }

  function enterpriseCards(c, conn) {
    var waOn = Boolean(conn && conn.phoneNumberId);
    var at = (c && c.agentTech) || {};
    var services = [
      { kind: 'groq', logo: 'groq', wallpaper: false, label: 'Inferencia IA | Agente', state: at.hasGroqKey ? (at.groqAccountEmail || 'Clave guardada') : (c.sharedInfrastructure ? 'IA compartida de P2L · incluida' : 'Sin clave'), active: Boolean(at.hasGroqKey || c.sharedInfrastructure) },
      { kind: 'dropbox', logo: 'dropbox', wallpaper: false, label: 'Dropbox | Almacenamiento de imagenes', state: at.hasDropboxRefreshToken ? 'OAuth de la empresa' : 'Sin refresh token', active: Boolean(at.hasDropboxRefreshToken) },
      { kind: 'whatsapp', logo: 'whatsapp', wallpaper: false, label: 'Whatsapp | META Business Account', state: c.sharedInfrastructure ? 'Número compartido de P2L · incluido' : 'WhatsApp Business Account', items: ['Configuración de tu app META y Whatsapp business acount', 'link de tu agente Whatsapp'], active: waOn },
      { kind: 'atlas', logo: 'atlas', wallpaper: false, label: 'Base de datos | Almacenamiento Conversaciones Agente', state: c.hasDataMongo ? 'Atlas propio' : 'BD del tenant', active: Boolean(c.hasDataMongo) },
      { kind: 'geoapify', logo: 'geoapify', wallpaper: false, label: 'Geoapify | Georreferenciación API', state: on(c.components && c.components.geoapify && c.components.geoapify.enabled), active: Boolean(c.components && c.components.geoapify && c.components.geoapify.enabled) }
    ];
    var cafe = [
      { kind: 'plans', logo: 'p2l', wallpaper: true, label: 'Panel de empresa', state: (c.panelGithub && c.panelGithub.pagesUrl) ? 'Panel publicado' : 'Publica tu panel', inCompanyPanel: true, active: Boolean(c.panelGithub && c.panelGithub.pagesUrl) },
      { kind: 'skill', logo: 'p2l', wallpaper: true, label: 'Skill del agente IA (Asistente de Whatsapp)', state: waOn ? 'Skill del agente' : 'Saludo del agente', inCompanyPanel: true, active: Boolean(c.skills && c.skills[0] && String(c.skills[0].content || '').trim()) },
      { kind: 'chat', logo: 'p2l', wallpaper: true, label: 'Conversaciones en Whatsapp', state: 'Hilos del panel', inCompanyPanel: true, active: waOn },
      { kind: 'mobility', logo: 'p2l', wallpaper: true, label: 'Movilidad', state: on(c.components && c.components.mobility && c.components.mobility.enabled), inCompanyPanel: true, active: Boolean(c.components && c.components.mobility && c.components.mobility.enabled) },
      { kind: 'cad', logo: 'p2l', wallpaper: true, label: 'CAD alert panel', state: on(c.components && c.components.cad && c.components.cad.enabled), active: Boolean(c.components && c.components.cad && c.components.cad.enabled) },
      { kind: 'devopsChat', logo: 'p2l', wallpaper: true, label: 'Soporte Devops panel empresa', state: 'Incluido en el plan', inCompanyPanel: true, active: true },
      aiUsageCard(c)
    ];
    /* Paridad con el cluster: las cards que el panel de empresa no mostraba. */
    var areas = Array.isArray(c.areas) ? c.areas : [];
    var areasOn = areas.filter(function (a) { return a && a.active !== false; }).length;
    var gh = c.panelGithub || {};
    var parity = [
      { kind: 'github', logo: 'p2l', wallpaper: true, label: 'Github | Repo panel de empresa', state: gh.pagesUrl ? 'Panel publicado' : 'Sin panel', active: Boolean(gh.pagesUrl), plan: 'github' },
      { kind: 'areas', logo: 'p2l', wallpaper: true, label: 'Áreas · skills por landing', state: 'Skill base de onboarding' + (areas.length ? (' + ' + areasOn + ' de ' + areas.length + ' áreas activas') : ' · crea tus áreas'), active: true, plan: 'skill' },
      { kind: 'coachMonitor', logo: 'p2l', wallpaper: true, label: 'Language Coach monitor', state: planOn('coachMonitor') ? 'Área «coach» activa' : 'Solo en planes enterprise', active: planOn('coachMonitor'), plan: 'coachMonitor' },
      { kind: 'landing', logo: 'p2l', wallpaper: true, label: 'Landing', state: planOn('landing') ? 'Incluida en el plan' : 'No incluida en el plan', active: planOn('landing'), plan: 'landing' },
      { kind: 'analytics', logo: 'p2l', wallpaper: true, label: 'Analytics en tiempo real', state: planOn('analytics') ? ('Monitoreando ' + (c.monitorUrl || 'la landing con p2l-wa.js')) : 'Desde el plan Growth', inCompanyPanel: true, active: planOn('analytics'), plan: 'analytics' }
    ].map(function (card) {
      if (planOn(card.plan)) return card;
      card.active = false;
      card.locked = true;
      card.state = 'No incluido en el plan';
      return card;
    });
    /* Paneles traspilados contratados + los que el plan deja contratar a la empresa (autogestión). */
    var assets = contractedAssets(c).map(function (a) {
      return { kind: ASSET_PREFIX + a.id, logo: 'p2l', wallpaper: true, asset: true, label: a.label, state: 'Panel traspilado · contratado', items: [a.hint], inCompanyPanel: true, active: true };
    }).concat(MCP_ASSET_CATALOG.filter(function (a) {
      return !assetRowOf(c, a.id) && assetSelfManaged(a.id);
    }).map(function (a) {
      return { kind: ASSET_PREFIX + a.id, logo: 'p2l', wallpaper: true, asset: true, label: a.label, state: 'Incluido en tu plan · contrátalo aquí', items: [a.hint], inCompanyPanel: true, active: false };
    }));
    return { services: services, cafe: cafe.concat(parity), assets: assets };
  }

  function cardHtml(card) {
    var items = (card.items || []).map(function (item) {
      return '<span class="tg-comp__item">– ' + esc(item) + '</span>';
    }).join('');
    return (
      '<div class="tg-comp-slot" data-kind="' + card.kind + '">' +
      '<button type="button" class="tg-comp' + (card.wallpaper ? ' tg-comp--wa' : '') + (card.locked ? ' is-plan-off' : '') + (card.asset ? ' tg-comp--asset' : '') + '"' +
      (card.locked ? ' aria-disabled="true" title="Tu plan no incluye esta habilidad"' : ' data-open="' + esc(card.kind) + '"') + '>' +
      (card.asset ? '<span class="tg-comp__asset-tag">Panel traspilado</span>' : '') +
      '<span class="tg-comp__logo">' + (LOGO[card.logo] || LOGO.p2l) + '</span>' +
      '<span class="tg-comp__body"><strong>' + esc(card.label) + '</strong>' +
      '<span class="tg-comp__state">' + esc(card.state) + '</span>' +
      (card.inCompanyPanel ? '<em>disponible en panel de empresa</em>' : '') +
      items +
      '</span>' +
      '<span class="tg-switch' + (card.active ? ' tg-switch--on' : '') + '" aria-hidden="true"></span>' +
      '</button></div>'
    );
  }

  function toolsBoardHtml(c, conn) {
    var groups = enterpriseCards(c, conn);
    return (
      '<section class="tg-panel tg-tools"><h2>Componentes MCP (Model Context Protocol) · ' + esc(c.name || 'Empresa') + '</h2>' +
      '<div class="tg-comp-board" id="tg-comp-board">' +
      '<div class="tg-comp-grid">' + groups.services.map(cardHtml).join('') + '</div>' +
      '<div class="tg-threads-gap" aria-hidden="true"></div>' +
      '<div class="tg-comp-grid tg-comp-grid--p2l">' + groups.cafe.map(cardHtml).join('') + '</div>' +
      (groups.assets.length
        ? '<h3 class="tg-assets__title">Paneles traspilados del Nitro Cluster (' + contractedAssets(state.company || {}).length + ' contratados)</h3>' +
          '<div class="tg-comp-grid tg-comp-grid--p2l tg-comp-grid--assets">' + groups.assets.map(cardHtml).join('') + '</div>'
        : '') +
      '<svg class="tg-threads" id="tg-threads"></svg>' +
      '</div></section>'
    );
  }

  function fieldVal(id) {
    var n = document.getElementById(id);
    return n ? String(n.value || '').trim() : '';
  }

  function fieldChecked(id) {
    var n = document.getElementById(id);
    return !!(n && n.checked);
  }

  /*
   * Cuenta que gestiona el MCP: solo los servicios externos principales tienen cuenta propia editable
   * (la compartida de P2L o una que la empresa crea y contrata). Solo el correo, sin contraseña.
   * GitHub lo administra el cluster. El resto usa la cuenta de la empresa (solo lectura).
   */
  /* Inventario de habilidades del agente (MCP Skill global): lo arma el back con lo que la empresa
   * adquirió. Solo lectura; las notas propias (JSON) se suman sin pisar lo del plan. */
  function inventoryHtml(c) {
    var list = (c && c.capabilityInventory && Array.isArray(c.capabilityInventory.capabilities)) ? c.capabilityInventory.capabilities : [];
    var items = list.map(function (it) {
      return '<li class="is-' + esc(it.source || 'plan') + '"><strong>' + esc(it.name || it.id) + '</strong><small>' +
        (it.source === 'empresa' ? 'nota de la empresa' : 'del plan') + '</small>' +
        (it.offer ? '<span>' + esc(it.offer) + '</span>' : '') +
        (it.link ? '<a href="' + esc(it.link) + '" target="_blank" rel="noopener noreferrer">' + esc(it.link) + '</a>' : '') + '</li>';
    }).join('');
    return (
      '<section class="tg-inventory tg-field--wide"><header class="tg-inventory__head"><strong>Inventario de habilidades del agente</strong>' +
      '<span class="tg-inventory__tag">MCP Skill global · se genera solo</span></header>' +
      '<p class="tg-muted">Lo que tus agentes saben que pueden hacer, armado con lo que tu empresa adquirió en el plan. Lo leen todos los agentes junto al skill de su área.</p>' +
      (items ? '<ul class="tg-inventory__list">' + items + '</ul>' : '<p class="tg-muted">Aún vacío: configura WhatsApp, Dropbox u otra habilidad de tu plan.</p>') +
      '<details class="tg-inventory__notes"><summary>Notas propias (opcional): productos o servicios que el agente debe conocer</summary>' +
      '<textarea id="tg-m-caps" class="tg-skill-area" rows="8"></textarea></details></section>'
    );
  }

  var EXTERNAL_ACCOUNT_KINDS = ['groq', 'dropbox', 'whatsapp', 'atlas', 'geoapify'];
  function noServiceAccount(kind) {
    return EXTERNAL_ACCOUNT_KINDS.indexOf(kind) < 0;
  }

  function accountFields(kind) {
    if (kind === 'skill' || kind === 'chat' || kind === 'areas' || kind === 'analytics' || isAssetKind(kind)) {
      return '';
    }
    if (noServiceAccount(kind)) {
      var admin = (state.company && state.company.adminEmail) || '';
      return (
        '<label class="tg-field">Cuenta que gestiona este MCP · la de la empresa' +
        '<input readonly tabindex="-1" value="' + esc(admin) + '" /></label>'
      );
    }
    return (
      '<label class="tg-field">Cuenta que gestiona este MCP · correo' +
      '<span class="tg-field__hint">la compartida de P2L o la propia con la que la empresa contrata el servicio (vacío = no cambiar)</span>' +
      '<input id="tg-m-email" type="email" autocomplete="off" placeholder="correo de la cuenta" /></label>'
    );
  }

  function modalInner(kind, c, conn) {
    var at = c.agentTech || {};
    var pack = floatPack(c, conn);
    if (kind === 'groq' && sharedInfra() && !((c.agentTech || {}).hasGroqKey)) {
      return upgradeHtml('groq');
    }
    if (kind === 'whatsapp' && sharedInfra() && conn && conn.phoneNumberId) {
      return upgradeHtml('whatsapp') +
        '<p class="tg-field--wide">Número: <strong>' + esc(conn.displayPhone || '—') + '</strong></p>';
    }
    if (kind === 'groq') {
      return (
        accountFields(kind) +
        '<a class="tg-ext-link" href="https://groq.com/" target="_blank" rel="noopener">Abrir Groq → groq.com</a>' +
        '<p class="tg-muted tg-field--wide">Inferencia IA de ' + esc(c.name) + '. Si dejas la clave vacía, sigue la cuenta Groq actual.</p>' +
        '<label class="tg-field tg-field--wide">GROQ_API_KEY<input id="tg-m-groq-key" type="password" placeholder="' + esc(at.hasGroqKey ? 'Groq · ••••' : 'gsk_…') + '" /></label>' +
        '<label class="tg-field tg-field--wide">GROQ_ENDPOINT<input id="tg-m-groq-ep" placeholder="https://api.groq.com/openai/v1" value="' + esc(at.groqEndpoint) + '" /></label>' +
        '<label class="tg-field tg-field--wide">GROQ_MODEL<input id="tg-m-groq-model" placeholder="openai/gpt-oss-20b" value="' + esc(at.groqModel) + '" /></label>' +
        '<label class="tg-field">GROQ_RPM_LIMIT<input id="tg-m-groq-rpm" type="number" min="0" value="' + esc(at.groqRpmLimit || '') + '" /></label>' +
        '<label class="tg-field">GROQ_TPM_LIMIT<input id="tg-m-groq-tpm" type="number" min="0" value="' + esc(at.groqTpmLimit || '') + '" /></label>' +
        '<label class="tg-field">GROQ_REASONING_EFFORT<input id="tg-m-groq-effort" placeholder="low" value="' + esc(at.groqReasoningEffort) + '" /></label>' +
        '<label class="tg-field">SABELOTODO_AI_DAILY_REQUEST_LIMIT<input id="tg-m-groq-dreq" type="number" min="0" value="' + esc(at.groqDailyRequestLimit || '') + '" /></label>' +
        '<label class="tg-field">SABELOTODO_AI_DAILY_TOKEN_LIMIT<input id="tg-m-groq-dtok" type="number" min="0" value="' + esc(at.groqDailyTokenLimit || '') + '" /></label>' +
        '<label class="tg-check tg-field--wide"><input id="tg-m-groq-tls" type="checkbox"' + (at.groqInsecureTls ? ' checked' : '') + ' /> GROQ_INSECURE_TLS</label>'
      );
    }
    if (kind === 'dropbox') {
      return (
        accountFields(kind) +
        '<a class="tg-ext-link" href="https://www.dropbox.com/" target="_blank" rel="noopener">Abrir Dropbox → dropbox.com</a>' +
        '<p class="tg-muted tg-field--wide">App key, app secret, refresh token y carpeta. El access token se renueva solo.</p>' +
        '<label class="tg-field">App key<input id="tg-m-dbx-key" value="' + esc(at.dropboxAppKey) + '" placeholder="DROPBOX_APP_KEY" /></label>' +
        '<label class="tg-field">Carpeta<input id="tg-m-dbx-folder" value="' + esc(at.dropboxAppFolder) + '" placeholder="DROPBOX_APP_FOLDER" /></label>' +
        '<label class="tg-field">App secret<input id="tg-m-dbx-secret" type="password" placeholder="' + esc(at.hasDropboxAppSecret ? 'App secret · ••••' : 'DROPBOX_APP_SECRET') + '" /></label>' +
        '<label class="tg-field">Refresh token<input id="tg-m-dbx-refresh" type="password" placeholder="' + esc(at.hasDropboxRefreshToken ? 'Refresh token · ••••' : 'DROPBOX_REFRESH_TOKEN') + '" /></label>'
      );
    }
    if (kind === 'whatsapp') {
      conn = conn || {};
      return (
        accountFields(kind) +
        '<div class="tg-wa-kit"><p class="tg-wa-kit__title">Enlace para compartir</p>' +
        '<p class="tg-muted">Comparte este enlace del agente de ' + esc(c.name) + '.</p>' +
        '<p class="tg-wa-kit__link">' + esc(pack.link) + '</p>' +
        '<button type="button" class="tg-btn ghost sm" id="tg-m-copy-link">Copiar enlace</button>' +
        '<p class="tg-wa-kit__title">HTML del botón flotante</p>' +
        '<pre class="tg-wa-kit__code" id="tg-m-float">' + esc(pack.html) + '</pre>' +
        '<button type="button" class="tg-btn ghost sm" id="tg-m-copy-html">Copiar HTML</button></div>' +
        '<p class="tg-muted tg-field--wide">Salud: <strong>' + esc(conn.health || 'unknown') + '</strong> · Último webhook: ' +
        (conn.lastWebhookAt ? esc(formatWhen(conn.lastWebhookAt)) : 'aún no llega ninguno') + '</p>' +
        '<label class="tg-field">Meta App ID<input id="tg-m-wa-app" value="' + esc(conn.metaAppId) + '" /></label>' +
        '<label class="tg-field">WABA ID<input id="tg-m-wa-waba" value="' + esc(conn.wabaId) + '" /></label>' +
        '<label class="tg-field">Phone Number ID<input id="tg-m-wa-phone" value="' + esc(conn.phoneNumberId) + '" /></label>' +
        '<label class="tg-field">Número visible<input id="tg-m-wa-display" value="' + esc(conn.displayPhone) + '" placeholder="+57…" /></label>' +
        '<label class="tg-field tg-field--wide">Webhook ' + (conn.webhookShared ? '(compartido · nitro-cluster)' : '(propio de tu empresa)') + '<span class="tg-wa-ro"><input readonly value="' + esc(conn.webhookUrl || '') + '" /><button type="button" class="tg-btn ghost sm" id="tg-m-copy-hook">Copiar</button></span></label>' +
        '<label class="tg-field tg-field--wide">Verify token<span class="tg-wa-ro"><input readonly value="' + esc(conn.verifyToken || '') + '" /><button type="button" class="tg-btn ghost sm" id="tg-m-copy-verify">Copiar</button></span></label>' +
        '<label class="tg-field">App Secret<input id="tg-m-wa-secret" type="password" placeholder="' + esc(conn.hasAppSecret ? '•••• guardado' : 'App Secret') + '" /></label>' +
        '<label class="tg-field">Access Token<input id="tg-m-wa-token" type="password" placeholder="' + esc(conn.hasAccessToken ? '•••• guardado' : 'Access Token') + '" /></label>'
      );
    }
    if (kind === 'atlas') {
      return (
        accountFields(kind) +
        '<a class="tg-ext-link" href="https://account.mongodb.com/account/login" target="_blank" rel="noopener">Abrir MongoDB Atlas</a>' +
        '<p class="tg-muted tg-field--wide">Vacío: hilos y borradores siguen en la base del tenant.</p>' +
        '<label class="tg-field tg-field--wide">URL de Mongo Atlas<input id="tg-m-mongo" type="password" placeholder="' + esc(c.hasDataMongo ? 'mongodb · ••••' : 'mongodb+srv://…') + '" /></label>' +
        (c.hasDataMongo ? '<label class="tg-check tg-field--wide"><input id="tg-m-mongo-clear" type="checkbox" /> Quitar la URL y volver a la base del tenant</label>' : '')
      );
    }
    if (kind === 'geoapify') {
      var geo = (c.components && c.components.geoapify) || {};
      return (
        accountFields(kind) +
        '<a class="tg-ext-link" href="https://www.geoapify.com/" target="_blank" rel="noopener">Abrir Geoapify</a>' +
        '<label class="tg-check tg-field--wide"><input id="tg-m-geo-on" type="checkbox"' + (geo.enabled ? ' checked' : '') + ' /> Geocodificar con la key de esta empresa</label>' +
        '<label class="tg-field tg-field--wide">API key<input id="tg-m-geo-key" type="password" placeholder="' + esc(geo.hasKey ? 'Geoapify · ••••' : 'API key') + '" /></label>'
      );
    }
    if (kind === 'skill' && skillLocked()) {
      return (
        upgradeHtml('skill') +
        '<label class="tg-field tg-field--wide">Skill base del plan<textarea id="tg-m-skill" class="tg-skill-area" readonly></textarea></label>'
      );
    }
    if (kind === 'skill') {
      return (
        '<p class="tg-muted tg-field--wide">El mismo texto del panel. Se puede editar aquí.</p>' +
        '<label class="tg-field tg-field--wide">Skill<textarea id="tg-m-skill" class="tg-skill-area"></textarea></label>' +
        inventoryHtml(state.company)
      );
    }
    if (kind === 'chat') {
      var rows = (state.conversations || []).map(function (t) {
        return '<li>' + esc(t.label || ('+' + t.waFrom)) + ' · ' + esc(t.preview || '—') + '</li>';
      }).join('');
      return '<p class="tg-muted tg-field--wide">Las conversaciones ya viven en el panel.</p>' +
        (rows ? '<ul class="tg-field--wide">' + rows + '</ul>' : '<p class="tg-muted tg-field--wide">Sin hilos todavía.</p>');
    }
    if (kind === 'mobility') {
      var m = (c.components && c.components.mobility) || {};
      return (
        '<label class="tg-check tg-field--wide"><input id="tg-m-mob-on" type="checkbox"' + (m.enabled ? ' checked' : '') + ' /> Pedir ubicación y viaje por WhatsApp</label>' +
        '<label class="tg-field tg-field--wide">URL que el agente entrega<input id="tg-m-mob-req" value="' + esc(m.requestUrl) + '" /></label>' +
        '<label class="tg-field tg-field--wide">White label pasajero/conductor<input id="tg-m-mob-pass" value="' + esc(m.passengerWhiteLabelUrl) + '" /></label>' +
        '<label class="tg-field tg-field--wide">White label panel empresa<input id="tg-m-mob-co" value="' + esc(m.companyPanelWhiteLabelUrl) + '" /></label>'
      );
    }
    if (kind === 'cad') {
      var cad = (c.components && c.components.cad) || {};
      var types = cad.types || [];
      return (
        accountFields(kind) +
        '<label class="tg-check tg-field--wide"><input id="tg-m-cad-on" type="checkbox"' + (cad.enabled ? ' checked' : '') + ' /> Recibir tipos de solicitud en el panel CAD</label>' +
        '<label class="tg-field tg-field--wide">URL del panel<input id="tg-m-cad-url" value="' + esc(cad.panelUrl) + '" /></label>' +
        '<label class="tg-check"><input id="tg-m-cad-panico" type="checkbox"' + (types.indexOf('panico') >= 0 ? ' checked' : '') + ' /> Pánico</label>' +
        '<label class="tg-check"><input id="tg-m-cad-dom" type="checkbox"' + (types.indexOf('domicilio') >= 0 ? ' checked' : '') + ' /> Domicilio</label>'
      );
    }
    if (kind === 'plans') {
      var plans = Array.isArray(c.landingPlans) ? c.landingPlans : [];
      var rowsHtml = plans.map(function (p, i) {
        return '<div class="tg-field--wide" data-plan="' + i + '">' +
          '<input data-k="name" value="' + esc(p.name) + '" placeholder="Nombre" />' +
          '<input data-k="priceCop" type="number" value="' + esc(p.priceCop || 0) + '" placeholder="Precio COP" />' +
          '<input data-k="seats" value="' + esc(p.seats) + '" placeholder="Cupos" />' +
          '<input data-k="text" value="' + esc(p.text) + '" placeholder="Texto" />' +
          '<label class="tg-check"><input data-k="active" type="checkbox"' + (p.active ? ' checked' : '') + ' /> Activo</label>' +
          '</div>';
      }).join('');
      return (
        accountFields(kind) +
        '<p class="tg-muted tg-field--wide">Estos planes van a planes.json del panel. No cambian el catálogo del cluster.</p>' +
        '<label class="tg-field tg-field--wide">Landing URL<input id="tg-m-landing-url" value="' + esc(c.landingUrl) + '" placeholder="https://…" /></label>' +
        '<div id="tg-m-plans">' + rowsHtml + '</div>' +
        '<button type="button" class="tg-btn ghost sm" id="tg-m-add-plan">Agregar plan</button>'
      );
    }
    if (kind === 'devopsChat') {
      return '<p class="tg-muted tg-field--wide">Incluido en Enterprise. El chat de soporte del panel se puede usar.</p>';
    }
    if (kind === 'github') {
      var ghp = c.panelGithub || {};
      return (
        '<p class="tg-muted tg-field--wide">Este panel se publica en el repo de GitHub de la empresa desde el Nitro Cluster.</p>' +
        '<p class="tg-field--wide">Repo: <code>' + esc((ghp.owner || '—') + '/' + (ghp.repo || '—')) + '</code> · rama <code>' + esc(ghp.branch || 'gh-pages') + '</code></p>' +
        (sanitizePanelUrl(ghp.pagesUrl) ? '<a class="tg-ext-link" href="' + esc(sanitizePanelUrl(ghp.pagesUrl)) + '" target="_blank" rel="noopener noreferrer">Abrir panel publicado →</a>' : '') +
        (ghp.publishedAt ? '<p class="tg-muted tg-field--wide">Última publicación: ' + esc(formatWhen(ghp.publishedAt)) + '</p>' : '')
      );
    }
    if (kind === 'areas' && skillLocked()) {
      return baseOnboardingHtml(c) + upgradeHtml('skill') +
        '<label class="tg-field tg-field--wide">Skill base del plan<textarea class="tg-skill-area" readonly>' +
        esc((c.skills && c.skills[0] && c.skills[0].content) || '') + '</textarea></label>';
    }
    if (kind === 'areas') {
      if (!planOn('skill')) {
        return baseOnboardingHtml(c) + '<p class="tg-muted tg-field--wide">Tu plan no incluye el Skill del agente: las áreas se activan con un plan que lo incluya.</p>';
      }
      return (
        '<p class="tg-muted tg-field--wide">Cada área elige el skill según la landing que escribe al WhatsApp (marca + área → skill · script p2l-wa con <code>data-monitor="clave"</code>).</p>' +
        areasEditorHtml(c) +
        cobrowseGuideHtml(c)
      );
    }
    if (kind === 'coachMonitor') {
      return '<p class="tg-muted tg-field--wide">Área «coach» del widget p2l-wa con skill de onboarding. Se activa con el plan enterprise desde el Nitro Cluster.</p>';
    }
    if (kind === 'landing') {
      var land = sanitizePanelUrl(c.landingUrl);
      return (
        '<p class="tg-muted tg-field--wide">Landing de la empresa publicada en GitHub Pages. Los planes de la landing se editan en la card «Panel de empresa».</p>' +
        (land ? '<a class="tg-ext-link" href="' + esc(land) + '" target="_blank" rel="noopener noreferrer">Abrir landing →</a>' : '<p class="tg-muted tg-field--wide">Sin URL de landing.</p>')
      );
    }
    if (kind === 'analytics') {
      return (
        '<p class="tg-muted tg-field--wide">El botón p2l-wa.js de tus páginas reporta visitas y presencia en vivo. Vacío = usar la landing de GitHub.</p>' +
        '<label class="tg-field tg-field--wide">URL que se monitorea (https)<input id="tg-m-monitor-url" value="' + esc(c.monitorUrl) + '" placeholder="https://…" /></label>'
      );
    }
    if (isAssetKind(kind)) {
      var aid = assetIdOf(kind);
      var asset = assetById(aid);
      var row = assetRowOf(c, aid);
      var url = sanitizePanelUrl(row && row.url) || (WHITE_LABEL_BASE + asset.path);
      return (
        '<p class="tg-muted tg-field--wide">' + esc(asset.label) + ' · ' + esc(asset.hint) + (row ? '. Contratado en el Nitro Cluster; la misma configuración se ve en los dos lados.' : '. Tu plan te deja contratarlo y gestionarlo desde aquí.') + '</p>' +
        '<label class="tg-field tg-field--wide">URL del panel (https)<input id="tg-m-asset-url" value="' + esc(url) + '" /></label>' +
        (row
          ? '<label class="tg-check tg-field--wide"><input id="tg-m-asset-keep" type="checkbox" checked /> Mantener este panel contratado</label>'
          : '<label class="tg-asset-toggle is-in-plan tg-field--wide"><input id="tg-m-asset-keep" type="checkbox" /> <span>Encender panel de esta habilidad disponible en el plan actual</span></label>') +
        '<div class="tg-asset-actions tg-field--wide">' +
        '<a class="tg-ext-link" id="tg-m-asset-open" href="' + esc(assetPanelUrl(url, c.id, aid)) + '" target="_blank" rel="noopener noreferrer">Abrir panel →</a>' +
        '<button type="button" class="tg-btn ghost sm" id="tg-m-asset-preview">Vista previa embebida</button></div>' +
        '<div id="tg-m-asset-frame" class="tg-field--wide"></div>' +
        (aid === 'studyGroups' && row ? '<div id="tg-m-study-room" class="tg-study-room tg-field--wide"><p class="tg-muted">Cargando tu salón…</p></div>' : '')
      );
    }
    return '';
  }

  var MODAL_TITLES = {
    groq: 'Inferencia IA | Agente',
    dropbox: 'Dropbox | Almacenamiento de imagenes',
    whatsapp: 'Whatsapp | META Business Account',
    atlas: 'Base de datos | Almacenamiento Conversaciones Agente',
    geoapify: 'Geoapify | Georreferenciación API',
    plans: 'Panel de empresa',
    skill: 'Skill del agente IA',
    capabilities: 'Habilidades del agente IA',
    chat: 'Conversaciones en Whatsapp',
    mobility: 'Movilidad',
    cad: 'CAD alert panel',
    devopsChat: 'Soporte Devops panel empresa',
    github: 'Github | Repo panel de empresa',
    areas: 'Áreas · skills por landing',
    coachMonitor: 'Language Coach monitor',
    landing: 'Landing',
    analytics: 'Analytics en tiempo real'
  };

  function modalTitleOf(kind) {
    if (isAssetKind(kind)) return assetById(assetIdOf(kind)).label + ' · Panel traspilado';
    return MODAL_TITLES[kind] || kind;
  }

  function closeToolModal() {
    modalKind = '';
    var node = document.getElementById('tg-tool-modal');
    if (node) node.remove();
  }

  function openToolModal(kind) {
    var c = state.company || {};
    var conn = state.connection || {};
    var pack = floatPack(c, conn);
    closeToolModal();
    modalKind = kind;
    if (kind === 'areas') {
      areasDraft = (Array.isArray(c.areas) ? c.areas : []).map(function (a) {
        return { key: a.key || '', label: a.label || '', profile: a.profile, skillUrl: a.skillUrl || '', skillContent: a.skillContent || '', context: a.context || '', active: a.active !== false };
      });
    }
    var wrap = document.createElement('div');
    wrap.id = 'tg-tool-modal';
    wrap.className = 'tg-modal';
    wrap.innerHTML =
      '<div class="tg-modal__card" role="dialog" aria-modal="true">' +
      '<div class="tg-modal__head"><div class="tg-modal__head-main">' +
      '<span class="tg-modal__logo">' + (LOGO[kind] || LOGO.p2l) + '</span>' +
      '<div><p class="tg-modal__company">Empresa: <strong>' + esc(c.name) + '</strong></p>' +
      '<h3>' + esc(modalTitleOf(kind)) +
      (LOGO[kind] && kind !== 'p2l' ? ' <span class="tg-modal__ext-tag">| Componente externo - API</span>' : '') +
      '</h3></div></div>' +
      '<button type="button" class="tg-btn ghost sm" id="tg-m-close">Cerrar</button></div>' +
      '<div class="tg-plan-fields--modal">' + modalInner(kind, c, conn) + '</div>' +
      '<div class="tg-modal__foot">' +
      (kind === 'dropbox' ? '<button type="button" class="tg-btn ghost sm" id="tg-m-test-dbx">Probar conexión</button>' : '') +
      (kind === 'chat' || kind === 'devopsChat' || kind === 'github' || (kind === 'areas' && !planOn('skill')) || kind === 'coachMonitor' || kind === 'landing' ||
        ((kind === 'areas' || kind === 'skill') && skillLocked()) ||
        ((kind === 'groq' && !((c.agentTech || {}).hasGroqKey)) || (kind === 'whatsapp' && conn && conn.phoneNumberId)) && sharedInfra()
        ? ''
        : '<button type="button" class="tg-btn sm" id="tg-m-save">Guardar</button>') +
      '</div></div>';
    wrap.addEventListener('click', function (ev) {
      if (ev.target === wrap) closeToolModal();
    });
    document.body.appendChild(wrap);
    if (kind === 'skill') {
      var skillEl = document.getElementById('tg-m-skill');
      if (skillEl) skillEl.value = (c.skills && c.skills[0] && c.skills[0].content) || '';
    }
    if (kind === 'skill') {
      var capsEl = document.getElementById('tg-m-caps');
      if (capsEl) {
        capsEl.value = JSON.stringify(
          c.productCapabilities && typeof c.productCapabilities === 'object'
            ? c.productCapabilities
            : { capabilities: [] },
          null,
          2
        );
      }
    }
    document.getElementById('tg-m-close').addEventListener('click', closeToolModal);
    var saveBtn = document.getElementById('tg-m-save');
    if (saveBtn) saveBtn.addEventListener('click', function () { saveToolModal(false); });
    var testBtn = document.getElementById('tg-m-test-dbx');
    if (testBtn) testBtn.addEventListener('click', testDropboxModal);
    bindModalCopies(pack, conn);
    if (kind === 'areas') bindAreasEditor();
    bindAssetPreview();
    bindStudyRoom();
    var addPlan = document.getElementById('tg-m-add-plan');
    if (addPlan) {
      addPlan.addEventListener('click', function () {
        var host = document.getElementById('tg-m-plans');
        if (!host) return;
        var i = host.children.length;
        var row = document.createElement('div');
        row.className = 'tg-field--wide';
        row.setAttribute('data-plan', String(i));
        row.innerHTML = '<input data-k="name" placeholder="Nombre" /><input data-k="priceCop" type="number" placeholder="Precio COP" /><input data-k="seats" placeholder="Cupos" /><input data-k="text" placeholder="Texto" /><label class="tg-check"><input data-k="active" type="checkbox" /> Activo</label>';
        host.appendChild(row);
      });
    }
  }

  /* Salón de la empresa (habilidad «Mesas de estudio»): link fijo de su mesa y quién está dentro.
   * Sondea cada 4 s mientras el modal siga abierto. */
  var studyRoomTimer = null;
  function renderStudyRoom(host, r) {
    var share = 'https://wa.me/?text=' + encodeURIComponent('Únete a mi mesa de estudio para practicar el examen de ingreso: ' + r.url);
    var people = (r.people || []).map(function (p) {
      return '<li class="' + (p.online ? 'is-on' : '') + '"><span class="tg-study-room__dot"></span>' + esc(p.name) +
        (p.moderator ? ' <small>· modera</small>' : '') + (p.inGame ? ' <small>· en juego · ' + esc(p.score) + ' pts</small>' : '') +
        (p.online ? '' : ' <small>· salió</small>') + '</li>';
    }).join('');
    host.innerHTML =
      '<div class="tg-study-room__head"><strong>Tu salón de estudio</strong><span class="tg-study-room__live' + (r.online ? ' is-on' : '') + '">● ' +
      esc(r.online) + ' en línea · ' + esc(r.total) + ' han entrado</span></div>' +
      '<div class="tg-study-room__link"><code>' + esc(r.url) + '</code>' +
      '<button type="button" class="tg-btn ghost sm" id="tg-m-study-copy">Copiar link</button>' +
      '<a class="tg-btn sm tg-study-room__wa" href="' + esc(share) + '" target="_blank" rel="noopener noreferrer">Compartir por WhatsApp</a>' +
      '<a class="tg-ext-link" href="' + esc(r.url) + '" target="_blank" rel="noopener noreferrer">Entrar ↗</a></div>' +
      '<p class="tg-muted">Link fijo de tu empresa: no cambia aunque la mesa quede inactiva.</p>' +
      (people ? '<ul class="tg-study-room__people">' + people + '</ul>' : '<p class="tg-muted">Aún no ha entrado nadie. Comparte el link y aquí verás quién llega.</p>');
    var copy = document.getElementById('tg-m-study-copy');
    if (copy) {
      copy.addEventListener('click', function () {
        if (navigator.clipboard) navigator.clipboard.writeText(r.url).then(function () { copy.textContent = 'Copiado ✓'; });
      });
    }
  }
  function bindStudyRoom() {
    if (studyRoomTimer) clearInterval(studyRoomTimer);
    studyRoomTimer = null;
    if (!document.getElementById('tg-m-study-room')) return;
    function tick() {
      var host = document.getElementById('tg-m-study-room');
      if (!host) {
        clearInterval(studyRoomTimer);
        studyRoomTimer = null;
        return;
      }
      api('/public/portal/study-room')
        .then(function (r) { if (document.getElementById('tg-m-study-room')) renderStudyRoom(host, r); })
        .catch(function (e) { host.innerHTML = '<p class="tg-muted">' + esc((e && e.message) || 'No se pudo cargar el salón') + '</p>'; });
    }
    tick();
    studyRoomTimer = setInterval(tick, 4000);
  }

  /* Vista previa del panel traspilado en un iframe con sandbox (solo URLs https). */
  function bindAssetPreview() {
    var btn = document.getElementById('tg-m-asset-preview');
    var input = document.getElementById('tg-m-asset-url');
    var open = document.getElementById('tg-m-asset-open');
    var host = document.getElementById('tg-m-asset-frame');
    if (input && open) {
      input.addEventListener('input', function () {
        var u = assetPanelUrl(input.value, state.company && state.company.id, assetIdOf(modalKind));
        if (u) open.setAttribute('href', u);
      });
    }
    if (!btn || !host) return;
    btn.addEventListener('click', function () {
      if (host.firstChild) {
        host.innerHTML = '';
        btn.textContent = 'Vista previa embebida';
        return;
      }
      var u = assetPanelUrl(input && input.value, state.company && state.company.id, assetIdOf(modalKind));
      if (!u) return flash('err', 'La URL del panel debe empezar por https://');
      if (!isTrustedPanelHost(u)) return flash('err', 'La vista previa solo carga paneles de refactorii.com. Usa «Abrir panel».');
      var frame = document.createElement('iframe');
      frame.className = 'tg-asset-frame';
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups');
      frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      frame.setAttribute('loading', 'lazy');
      frame.setAttribute('title', 'Vista previa del panel');
      frame.src = u;
      host.appendChild(frame);
      btn.textContent = 'Ocultar vista previa';
    });
  }

  function bindModalCopies(pack, conn) {
    function copy(id, text) {
      var btn = document.getElementById(id);
      if (!btn || !text || !navigator.clipboard) return;
      btn.addEventListener('click', function () {
        navigator.clipboard.writeText(text).then(function () { flash('note', 'Copiado'); });
      });
    }
    copy('tg-m-copy-link', pack && pack.link);
    copy('tg-m-copy-html', pack && pack.html);
    copy('tg-m-copy-hook', conn && conn.webhookUrl);
    copy('tg-m-copy-verify', conn && conn.verifyToken);
  }

  function saveAccountIfNeeded(kind) {
    if (noServiceAccount(kind)) {
      return Promise.resolve();
    }
    var email = fieldVal('tg-m-email');
    if (!email) return Promise.resolve();
    return api('/public/portal/section', {
      method: 'PUT',
      body: { section: 'serviceAccount', kind: kind, email: email }
    }).then(function (out) {
      if (out.company) state.company = out.company;
    });
  }

  function testDropboxModal() {
    saveToolModal(true).then(function () {
      return api('/public/portal/dropbox/test', { method: 'POST', body: {} });
    }).then(function (out) {
      var minutes = Math.round(Number((out && out.expiresIn) || 0) / 60);
      flash('note', 'Dropbox renovó el token (~' + minutes + ' min). Carpeta: ' + ((out && out.folder) || '—') + '.');
    }).catch(onError);
  }

  function saveToolModal(keepOpen) {
    var kind = modalKind;
    var c = state.company || {};
    var next;
    if (kind === 'groq') {
      next = api('/public/portal/agent-tech', {
        method: 'PUT',
        body: {
          groqAccountEmail: fieldVal('tg-m-email'),
          groqKey: fieldVal('tg-m-groq-key'),
          groqEndpoint: fieldVal('tg-m-groq-ep'),
          groqModel: fieldVal('tg-m-groq-model'),
          groqReasoningEffort: fieldVal('tg-m-groq-effort'),
          groqRpmLimit: fieldVal('tg-m-groq-rpm'),
          groqTpmLimit: fieldVal('tg-m-groq-tpm'),
          groqDailyRequestLimit: fieldVal('tg-m-groq-dreq'),
          groqDailyTokenLimit: fieldVal('tg-m-groq-dtok'),
          groqInsecureTls: fieldChecked('tg-m-groq-tls')
        }
      });
    } else if (kind === 'dropbox') {
      next = api('/public/portal/dropbox', {
        method: 'PUT',
        body: {
          dropboxAccountEmail: fieldVal('tg-m-email'),
          dropboxAppKey: fieldVal('tg-m-dbx-key'),
          dropboxAppFolder: fieldVal('tg-m-dbx-folder'),
          dropboxAppSecret: fieldVal('tg-m-dbx-secret'),
          dropboxRefreshToken: fieldVal('tg-m-dbx-refresh')
        }
      });
    } else if (kind === 'whatsapp') {
      var waBody = {
        metaAppId: fieldVal('tg-m-wa-app'),
        wabaId: fieldVal('tg-m-wa-waba'),
        phoneNumberId: fieldVal('tg-m-wa-phone'),
        displayPhone: fieldVal('tg-m-wa-display')
      };
      var secret = fieldVal('tg-m-wa-secret');
      var tok = fieldVal('tg-m-wa-token');
      if (secret) waBody.appSecret = secret;
      if (tok) waBody.accessToken = tok;
      next = api('/public/portal/connection', { method: 'PUT', body: waBody });
    } else if (kind === 'atlas') {
      next = api('/public/portal/section', {
        method: 'PUT',
        body: { section: 'atlas', mongoUri: fieldVal('tg-m-mongo'), clear: fieldChecked('tg-m-mongo-clear') }
      });
    } else if (kind === 'geoapify') {
      next = api('/public/portal/section', {
        method: 'PUT',
        body: { section: 'geoapify', enabled: fieldChecked('tg-m-geo-on'), apiKey: fieldVal('tg-m-geo-key') }
      });
    } else if (kind === 'skill') {
      var parsed;
      try {
        parsed = JSON.parse((document.getElementById('tg-m-caps') || {}).value || '{"capabilities":[]}');
      } catch (e) {
        flash('err', 'Notas del inventario: JSON inválido');
        return Promise.reject(e);
      }
      var prevNotes = JSON.stringify((state.company && state.company.productCapabilities) || { capabilities: [] });
      next = api('/public/portal/section', {
        method: 'PUT',
        body: { section: 'skill', content: (document.getElementById('tg-m-skill') || {}).value || '' }
      }).then(function (out) {
        if (JSON.stringify(parsed) === prevNotes) return out;
        return api('/public/portal/section', { method: 'PUT', body: { section: 'capabilities', productCapabilities: parsed } });
      });
    } else if (kind === 'mobility') {
      next = api('/public/portal/section', {
        method: 'PUT',
        body: {
          section: 'mobility',
          enabled: fieldChecked('tg-m-mob-on'),
          requestUrl: fieldVal('tg-m-mob-req'),
          passengerWhiteLabelUrl: fieldVal('tg-m-mob-pass'),
          companyPanelWhiteLabelUrl: fieldVal('tg-m-mob-co')
        }
      });
    } else if (kind === 'cad') {
      var types = [];
      if (fieldChecked('tg-m-cad-panico')) types.push('panico');
      if (fieldChecked('tg-m-cad-dom')) types.push('domicilio');
      next = api('/public/portal/section', {
        method: 'PUT',
        body: { section: 'cad', enabled: fieldChecked('tg-m-cad-on'), panelUrl: fieldVal('tg-m-cad-url'), types: types }
      });
    } else if (kind === 'plans') {
      var planRows = [];
      var host = document.getElementById('tg-m-plans');
      if (host) {
        Array.prototype.forEach.call(host.children, function (row, i) {
          planRows.push({
            id: 'plan-' + (i + 1),
            name: (row.querySelector('[data-k="name"]') || {}).value || '',
            priceCop: Number((row.querySelector('[data-k="priceCop"]') || {}).value || 0),
            seats: (row.querySelector('[data-k="seats"]') || {}).value || '',
            text: (row.querySelector('[data-k="text"]') || {}).value || '',
            active: !!(row.querySelector('[data-k="active"]') || {}).checked
          });
        });
      }
      next = api('/public/portal/section', {
        method: 'PUT',
        body: { section: 'landingPlans', landingUrl: fieldVal('tg-m-landing-url'), landingPlans: planRows }
      });
    } else if (kind === 'areas') {
      var rowsAreas = readAreasDraft().map(function (a) {
        var out = { key: a.key || a.label, label: a.label, skillUrl: a.skillUrl, context: a.context, active: a.active !== false };
        if (a.profile) out.profile = a.profile;
        if (a.skillContent != null) out.skillContent = a.skillContent;
        return out;
      });
      if (rowsAreas.some(function (a) { return !String(a.key || '').trim(); })) {
        flash('err', 'Cada área necesita un nombre o una clave.');
        return Promise.resolve();
      }
      next = api('/public/portal/company', { method: 'PATCH', body: { areas: rowsAreas } });
    } else if (kind === 'analytics') {
      var mon = fieldVal('tg-m-monitor-url');
      if (mon && !sanitizePanelUrl(mon)) {
        flash('err', 'La URL de monitoreo debe empezar por https://');
        return Promise.resolve();
      }
      next = api('/public/portal/section', { method: 'PUT', body: { section: 'analytics', monitorUrl: mon } });
    } else if (isAssetKind(kind)) {
      var typed = fieldVal('tg-m-asset-url');
      var keep = fieldChecked('tg-m-asset-keep');
      if (keep && typed && !sanitizePanelUrl(typed)) {
        flash('err', 'La URL del panel debe empezar por https://');
        return Promise.resolve();
      }
      var rowsOut;
      try {
        rowsOut = mcpWithAsset(c, assetIdOf(kind), typed, keep);
      } catch (e) {
        flash('err', e.message);
        return Promise.resolve();
      }
      next = api('/public/portal/section', { method: 'PUT', body: { section: 'mcp', mcpServers: rowsOut } });
    } else {
      return Promise.resolve();
    }
    return saveAccountIfNeeded(kind)
      .then(function () { return next; })
      .then(function (out) {
        if (out && out.company) state.company = out.company;
        if (out && out.connection) state.connection = out.connection;
        if (keepOpen === true) return out;
        closeToolModal();
        afterSave(out || {});
        return out;
      })
      .catch(onError);
  }

  function measureEnterpriseThreads() {
    var board = document.getElementById('tg-comp-board');
    var svg = document.getElementById('tg-threads');
    if (!board || !svg || window.matchMedia('(max-width: 900px)').matches) {
      if (svg) svg.innerHTML = '';
      return;
    }
    var box = board.getBoundingClientRect();
    if (box.width < 80 || box.height < 80) return;
    var cards = enterpriseCards(state.company || {}, state.connection || {});
    var active = {};
    cards.services.forEach(function (card) {
      if (card.active) active[card.kind] = true;
    });
    function anchor(kind, edge) {
      var slot = board.querySelector('[data-kind="' + kind + '"] .tg-comp');
      if (!slot) return null;
      var r = slot.getBoundingClientRect();
      return {
        x: r.left + r.width / 2 - box.left,
        y: edge === 'bottom' ? r.bottom - box.top : r.top - box.top
      };
    }
    var rows = CARD_THREADS.map(function (link) {
      return { link: link, a: anchor(link.from, 'bottom'), b: anchor(link.to, 'top') };
    }).filter(function (row) { return row.a && row.b; });
    var fromCount = {};
    var toCount = {};
    rows.forEach(function (row) {
      fromCount[row.link.from] = (fromCount[row.link.from] || 0) + 1;
      toCount[row.link.to] = (toCount[row.link.to] || 0) + 1;
    });
    var fromSeen = {};
    var toSeen = {};
    var parts = rows.map(function (row) {
      var fi = fromSeen[row.link.from] || 0;
      var ti = toSeen[row.link.to] || 0;
      fromSeen[row.link.from] = fi + 1;
      toSeen[row.link.to] = ti + 1;
      var x1 = row.a.x + (fi - (fromCount[row.link.from] - 1) / 2) * 8;
      var x2 = row.b.x + (ti - (toCount[row.link.to] - 1) / 2) * 8;
      var y1 = row.a.y;
      var y2 = row.b.y;
      var muted = !active[row.link.from];
      return (
        '<g><title>' + esc(row.link.label) + '</title>' +
        '<path d="M ' + x1.toFixed(1) + ' ' + y1.toFixed(1) + ' L ' + x2.toFixed(1) + ' ' + y2.toFixed(1) + '"' +
        (muted ? ' class="is-idle"' : ' style="stroke:' + row.link.color + '"') + ' />' +
        '<circle cx="' + x1 + '" cy="' + y1 + '" r="3.5"' +
        (muted ? ' class="is-idle"' : ' style="fill:' + row.link.color + '"') + ' />' +
        '<circle cx="' + x2 + '" cy="' + y2 + '" r="3.5"' +
        (muted ? ' class="is-idle"' : ' style="fill:' + row.link.color + '"') + ' />' +
        '</g>'
      );
    }).join('');
    svg.setAttribute('width', String(box.width));
    svg.setAttribute('height', String(box.height));
    svg.setAttribute('viewBox', '0 0 ' + box.width + ' ' + box.height);
    svg.innerHTML = parts;
  }

  function bindEnterpriseBoard() {
    var board = document.getElementById('tg-comp-board');
    if (!board) return;
    board.addEventListener('click', function (ev) {
      var btn = ev.target.closest('[data-open]');
      if (!btn) return;
      var kind = btn.getAttribute('data-open');
      if (kind === 'aiUsage') {
        var tab = document.querySelector('.tg-co__tab[data-pane="ai"]');
        if (tab) tab.click();
        return;
      }
      if (CLUSTER_ONLY[kind]) {
        flash('note', CLUSTER_ONLY[kind] + ' se configura desde el Nitro Cluster (Componentes MCP · habilidades del plan).');
        return;
      }
      openToolModal(kind);
    });
    measureEnterpriseThreads();
    if (!bindEnterpriseBoard.boundResize) {
      bindEnterpriseBoard.boundResize = true;
      window.addEventListener('resize', function () {
        measureEnterpriseThreads();
      });
    }
  }

  /** Componentes que solo administra el Nitro Cluster (no se editan desde este panel). */
  var CLUSTER_ONLY = {
    skill: 'El skill del agente',
    capabilities: 'Las habilidades del agente',
    whatsapp: 'WhatsApp Cloud API (WABA)',
    dropbox: 'Dropbox'
  };

  /* Estado del agente en filas cortas (card de la primera línea del tablero). */
  function agentFactsHtml(c) {
    var conn = state.connection || {};
    var u = c.aiUsage || {};
    var areas = (Array.isArray(c.areas) ? c.areas : []).filter(function (a) { return a && a.active !== false && a.key; });
    var cap = capacityCount(c || {});
    var landing = landingUrlOf(c);
    var rows = [
      ['Landing', landing ? '<a href="' + esc(landing) + '" target="_blank" rel="noopener">' + esc(landingShort(landing)) + ' ↗</a>' : '<span class="tg-agent__off">sin landing</span>'],
      ['WhatsApp', conn.displayPhone ? esc(conn.displayPhone) + (sharedInfra() ? ' <small>· compartido de P2L</small>' : '') : '<span class="tg-agent__off">sin conectar</span>'],
      ['Modelo IA', u.model ? esc(u.model) + (u.groqEnabled === false ? ' <small>· sin clave</small>' : '') : '<span class="tg-agent__off">—</span>'],
      ['Áreas', areas.length ? areas.length + ' activa' + (areas.length === 1 ? '' : 's') + ' <small>· ' + esc(areas.map(function (a) { return a.label || a.key; }).slice(0, 3).join(', ')) + '</small>' : 'solo skill base'],
      ['Habilidades', cap.acquired + ' adquiridas']
    ];
    return '<dl class="tg-agent__facts">' + rows.map(function (r) { return '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>'; }).join('') + '</dl>';
  }

  function clusterOnlyNoteHtml() {
    var c = state.company || {};
    if (sharedInfra()) {
      var conn = state.connection || {};
      return (
        '<section class="tg-panel tg-board__cluster-note">' +
        '<div class="tg-panel__head"><h2>Configuración del agente</h2><span class="tg-chip">incluida en tu plan</span></div>' +
        agentFactsHtml(c) +
        '<p class="tg-muted">Listo: panel publicado, WhatsApp e IA conectados por P2L. Tú te concentras en tus clientes y tu marca.</p>' +
        /* Aviso compacto: la card queda a la altura de las otras tres de la primera línea. */
        '<p class="tg-upgrade tg-upgrade--compact">Número compartido de P2L: tus clientes ven el nombre de la cuenta de P2L. ' +
        'Con <strong>Growth</strong>, tu propia SIM y WABA con el nombre de tu empresa. ' +
        '<a class="tg-upgrade__cta" href="https://www.refactorii.com/whatsapp-ia-bot/#planes" target="_blank" rel="noopener">Ver planes →</a></p>' +
        '</section>'
      );
    }
    return (
      '<section class="tg-panel tg-board__cluster-note">' +
      '<div class="tg-panel__head"><h2>Configuración del agente</h2><span class="tg-chip">Nitro Cluster</span></div>' +
      agentFactsHtml(c) +
      '<p class="tg-muted">Skill, habilidades, WhatsApp Cloud API y Dropbox se configuran desde el <strong>Nitro Cluster</strong> ' +
      '(Componentes MCP según tu plan). Pide los cambios al administrador del cluster.</p>' +
      '</section>'
    );
  }

  function wrapPane(id, html) {
    if (!html) return '';
    if (!isEnterprise()) return html;
    var on = (state.panelPane || 'mcp') === id;
    return '<div class="tg-pane' + (on ? ' is-on' : '') + '" data-pane="' + id + '">' + html + '</div>';
  }

  function enterpriseMenuHtml(c) {
    var items = [
      ['mcp', 'Componentes MCP'],
      ['brand', 'Marca del bot'],
      ['ai', 'Consumo de IA']
    ];
    if (geoUsageHtml(c)) items.push(['geo', 'Consumo Geoapify']);
    items.push(['chats', 'Conversaciones']);
    items.push(['live', 'Usuarios en tiempo real']);
    return (
      '<nav class="tg-co__menu" aria-label="Secciones del panel">' +
      items.map(function (item) {
        var on = (state.panelPane || 'mcp') === item[0];
        return '<button type="button" class="tg-co__tab' + (on ? ' is-on' : '') + '" data-pane="' + item[0] + '">' + item[1] + '</button>';
      }).join('') +
      '</nav>'
    );
  }

  function bindEnterpriseMenu() {
    var menu = document.querySelector('.tg-co__menu');
    if (!menu) return;
    menu.addEventListener('click', function (ev) {
      var btn = ev.target.closest('[data-pane]');
      if (!btn || !menu.contains(btn)) return;
      var id = btn.getAttribute('data-pane');
      state.panelPane = id;
      menu.querySelectorAll('.tg-co__tab').forEach(function (tab) {
        tab.classList.toggle('is-on', tab.getAttribute('data-pane') === id);
      });
      document.querySelectorAll('.tg-pane').forEach(function (pane) {
        pane.classList.toggle('is-on', pane.getAttribute('data-pane') === id);
      });
      if (id === 'mcp') measureEnterpriseThreads();
    });
  }

  function renderPanel() {
    var c = state.company;
    document.title = (c.name || 'Empresa') + ' · Bot WhatsApp IA';
    var conn = state.connection;
    var b = c.brand || {};
    var root = $('#tg-root');
    root.className = 'tg-co';
    root.innerHTML =
      '<header class="tg-co__header">' +
      '<h1 class="tg-co__headline">' + companyHeadline(c) + '</h1>' +
      (isEnterprise() ? enterpriseMenuHtml(c) : '') +
      '<div class="tg-co__nav">' +
      (landingUrlOf(c)
        ? '<a class="tg-btn tg-landing-btn" href="' + esc(landingUrlOf(c)) + '" target="_blank" rel="noopener" title="Abre tu landing y prueba tu agente en vivo">Ver mi landing ↗</a>'
        : '') +
      '<button type="button" class="tg-btn ghost" id="tg-logout">Salir</button></div>' +
      '</header>' +
      '<p class="tg-err tg-hidden" id="tg-err"></p>' +
      '<p class="tg-note tg-hidden" id="tg-note"></p>' +
      '<div class="tg-board' + (isEnterprise() ? ' tg-board--panes' : '') + '">' +
      wrapPane('mcp', isEnterprise() ? toolsBoardHtml(c, conn) : '') +
      wrapPane('brand', '<section class="tg-panel tg-board__brand">' +
      '<div class="tg-panel__head"><h2>Marca del bot</h2>' +
      '<button type="button" class="tg-btn sm" id="tg-save-brand">Guardar marca</button></div>' +
      '<div class="tg-grid tg-grid--brand">' +
      '<label class="tg-field"><span>Nombre</span><input id="tg-b-name" value="' + esc(b.botName) + '" placeholder="Nombre del bot" /></label>' +
      '<label class="tg-field"><span>Tono</span><input id="tg-b-tone" value="' + esc(b.tone) + '" placeholder="Tono" /></label>' +
      '<label class="tg-field"><span>Idioma</span><input id="tg-b-lang" value="' + esc(b.language) + '" placeholder="es" /></label>' +
      '<label class="tg-field"><span>Horario</span><input id="tg-b-hours" value="' + esc(b.hours) + '" placeholder="Lun-Vie…" /></label>' +
      '<label class="tg-field tg-field--wide"><span>Disclaimer</span><input id="tg-b-disc" value="' + esc(b.disclaimer) + '" placeholder="Disclaimer" /></label>' +
      '</div></section>') +
      (isEnterprise() ? '' : clusterOnlyNoteHtml()) +
      wrapPane('areas', isEnterprise() ? '' : areasSectionHtml(c)) +
      wrapPane('ai', aiUsageHtml(c.aiUsage)) +
      wrapPane('geo', geoUsageHtml(c)) +
      wrapPane('chats', chatsSectionHtml()) +
      wrapPane('live', analyticsSectionHtml()) +
      (isEnterprise() ? clusterOnlyNoteHtml() : '') +
      /* Más adelante: Orquestador · RUNBOOK (OpenCode / Anomaly)
      '<section class="tg-panel tg-board__orch"><h2>RUNBOOK</h2>' +
      '<textarea class="tg-area tg-area--fill" id="tg-runbook" readonly></textarea></section>' +
      */
      '</div>';

    // textareas por valor, no por atributo, para no romper con < y &
    /* Skill, habilidades, WhatsApp y Dropbox se gestionan solo desde el Nitro Cluster:
       este panel ya no pinta esos campos. */
    // Más adelante: $('#tg-flows') / $('#tg-runbook')

    $('#tg-logout').addEventListener('click', function () {
      stopChatLive();
      saveToken('');
      state.token = '';
      state.conversations = [];
      state.selectedWaFrom = '';
      renderGate('');
    });
    $('#tg-save-brand').addEventListener('click', saveBrand);
    var openAreas = document.getElementById('tg-open-areas');
    if (openAreas) openAreas.addEventListener('click', function () { openToolModal('areas'); });
    var waBtn = $('#tg-save-wa');
    if (waBtn) waBtn.addEventListener('click', saveWa);
    var dbxBtn = $('#tg-save-dropbox');
    if (dbxBtn) dbxBtn.addEventListener('click', saveDropbox);
    bindCopy('#tg-copy-float', '#tg-float-html', 'HTML del botón flotante copiado');
    bindCopy('#tg-copy-webhook', '#tg-wa-webhook', 'Webhook copiado. Pégalo en «URL de devolución de llamada» en Meta');
    bindCopy('#tg-copy-verify', '#tg-wa-verify', 'Verify token copiado. Pégalo en el Paso 2 de developers.facebook.com');
    startChatLive();
    applyPlanLocks();
    mountP2lSupportChat();
    if (isEnterprise()) {
      bindEnterpriseBoard();
      bindEnterpriseMenu();
    }
  }

  function bindCopy(btnSel, inputSel, msg) {
    var btn = $(btnSel);
    var input = $(inputSel);
    if (!btn || !input) return;
    btn.addEventListener('click', function () {
      if (!input.value || !navigator.clipboard) return;
      navigator.clipboard.writeText(input.value).then(function () {
        flash('note', msg);
      });
    });
  }

  function flash(kind, msg) {
    var n = $('#tg-' + kind);
    if (!n) return;
    n.textContent = msg;
    n.classList.remove('tg-hidden');
    if (kind === 'note') setTimeout(function () { n.classList.add('tg-hidden'); }, 4000);
  }

  function afterSave(out) {
    if (out.company) state.company = out.company;
    if (out.connection) state.connection = out.connection;
    var keepFrom = state.selectedWaFrom;
    var keepRows = state.conversations.slice();
    renderPanel();
    state.selectedWaFrom = keepFrom;
    state.conversations = keepRows;
    renderChatPane();
    flash('note', 'Guardado');
  }

  function onError(e) {
    if (e.status === 401) {
      saveToken('');
      state.token = '';
      return renderGate('Tu sesión caducó. Vuelve a entrar con tu clave.');
    }
    flash('err', e.message || 'No se pudo guardar');
  }

  function saveBrand() {
    api('/public/portal/company', {
      method: 'PATCH',
      body: {
        brand: {
          botName: $('#tg-b-name').value.trim(),
          tone: $('#tg-b-tone').value.trim(),
          language: $('#tg-b-lang').value.trim(),
          hours: $('#tg-b-hours').value.trim(),
          disclaimer: $('#tg-b-disc').value.trim()
        }
      }
    }).then(afterSave).catch(onError);
  }

  function saveContext() {
    if (!planOn('skill')) return;
    var productCapabilities;
    // Más adelante: editar flujos en UI. Hoy se preservan desde state.company.
    var flows = Array.isArray(state.company && state.company.flows) ? state.company.flows : [];
    try {
      var capsInput = $('#tg-caps');
      productCapabilities = capsInput ? JSON.parse(capsInput.value || '{"capabilities":[]}') : (state.company && state.company.productCapabilities) || { capabilities: [] };
      if (!productCapabilities || typeof productCapabilities !== 'object' || Array.isArray(productCapabilities)) {
        throw new Error('debe ser un objeto con capabilities[]');
      }
      if (!Array.isArray(productCapabilities.capabilities)) {
        throw new Error('falta capabilities[]');
      }
    } catch (e) {
      return flash('err', 'Habilidades JSON inválido: ' + e.message);
    }
    var mcpEl = $('#tg-mcp');
    var payEl = $('#tg-pay');
    var mcp = mcpEl ? mcpEl.value.trim() : '';
    var pay = payEl ? payEl.value.trim() : '';
    var body = { flows: flows };
    if (planOn('skill')) body.skills = [{ path: 'negocio.md', content: $('#tg-skill').value }];
    if (planOn('skill')) {
      body.productCapabilities = productCapabilities;
      /* Conserva los paneles traspilados contratados (asset:*): la API reemplaza la lista completa. */
      body.mcpServers = (mcp ? [{ name: 'mcp', type: 'sse', url: mcp, kind: '' }] : []).concat(assetRowsToKeep(state.company)).slice(0, MAX_MCP_ROWS);
      body.paymentLinks = pay ? [{ label: 'Pago', url: pay }] : [];
    }
    api('/public/portal/company', {
      method: 'PATCH',
      body: body
    }).then(afterSave).catch(onError);
  }

  function saveDropbox() {
    if (!planOn('dropbox')) return flash('err', 'Tu plan no incluye Dropbox.');
    var body = {
      dropboxAppKey: $('#tg-dbx-key').value.trim(),
      dropboxAppFolder: $('#tg-dbx-folder').value.trim()
    };
    var secret = $('#tg-dbx-secret').value.trim();
    var refresh = $('#tg-dbx-refresh').value.trim();
    if (secret) body.dropboxAppSecret = secret;
    if (refresh) body.dropboxRefreshToken = refresh;
    api('/public/portal/dropbox', { method: 'PUT', body: body })
      .then(afterSave)
      .catch(onError);
  }

  function saveWa() {
    if (!planOn('whatsapp')) return flash('err', 'Tu plan no incluye WhatsApp.');
    var body = {
      metaAppId: $('#tg-wa-app').value.trim(),
      wabaId: $('#tg-wa-waba').value.trim(),
      phoneNumberId: $('#tg-wa-phone').value.trim(),
      displayPhone: $('#tg-wa-display').value.trim(),
      verifyToken: $('#tg-wa-verify').value.trim()
    };
    var secret = $('#tg-wa-secret').value.trim();
    var token = $('#tg-wa-token').value.trim();
    if (secret) body.appSecret = secret;
    if (token) body.accessToken = token;
    api('/public/portal/connection', { method: 'PUT', body: body })
      .then(afterSave)
      .catch(onError);
  }

  /* ── chat de soporte P2L (mismo canal chatMessage del Semantic IDE) ── */

  var P2L_SUPPORT_TO = 'jaalza@gmail.com';
  var p2lSupportRows = [];
  var p2lSupportOpen = false;
  var p2lSupportUnread = 0;

  function p2lSupportMe() {
    return 'tg-portal-' + (state.companyId || '');
  }

  function p2lSupportRoom() {
    return 'direct-' + [p2lSupportMe(), P2L_SUPPORT_TO].sort().join('_');
  }

  function devopsChatEnabled() {
    if (isEnterprise()) return true;
    var caps = state.company && state.company.planSpec && state.company.planSpec.agentCapabilities;
    return !!(caps && caps.devopsChat === true);
  }

  function p2lSupportStoreKey() {
    return 'p2l-support-chat-' + (state.companyId || 'x');
  }

  function loadP2lSupportRows() {
    try {
      var raw = sessionStorage.getItem(p2lSupportStoreKey());
      var parsed = raw ? JSON.parse(raw) : [];
      p2lSupportRows = Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      p2lSupportRows = [];
    }
  }

  function saveP2lSupportRows() {
    try {
      var slim = p2lSupportRows.slice(-80).map(function (r) {
        return { id: r.id, text: r.text, mine: !!r.mine };
      });
      sessionStorage.setItem(p2lSupportStoreKey(), JSON.stringify(slim));
    } catch (e) {}
  }

  function flushP2lSupport() {
    if (!chatSocket || !chatSocket.connected) return;
    p2lSupportRows.forEach(function (row) {
      if (!row.pending || !row.payload) return;
      chatSocket.emit('chatMessage', row.payload);
      row.pending = false;
      row.payload = null;
    });
  }

  function mountP2lSupportChat(force) {
    var oldFab = document.getElementById('p2l-support-fab');
    var oldBox = document.getElementById('p2l-support-box');
    if (force === false) {
      if (oldFab) oldFab.remove();
      if (oldBox) oldBox.remove();
      p2lSupportOpen = false;
      return;
    }
    var on = devopsChatEnabled();
    if (!on && oldBox) oldBox.remove();
    if (!on) p2lSupportOpen = false;
    if (oldFab) oldFab.remove();
    if (on && !p2lSupportRows.length) loadP2lSupportRows();
    var fab = document.createElement('button');
    fab.id = 'p2l-support-fab';
    fab.type = 'button';
    fab.setAttribute('aria-label', 'Chat de soporte P2L');
    fab.innerHTML = '<span class="p2l-support-fab__mark">P2L</span><span>Soporte</span>';
    if (!on) {
      fab.className = 'is-locked';
      fab.setAttribute('aria-disabled', 'true');
      fab.title = 'Contrata Soporte Devops panel empresa (desde Growth) para activar este chat';
    } else {
      fab.title = 'Chat de soporte P2L';
      fab.addEventListener('click', function () {
        p2lSupportOpen = !p2lSupportOpen;
        p2lSupportUnread = 0;
        renderP2lSupport();
      });
    }
    document.body.appendChild(fab);
    if (on) renderP2lSupport();
  }

  function renderP2lSupport() {
    var fab = document.getElementById('p2l-support-fab');
    if (fab) fab.classList.toggle('has-unread', p2lSupportUnread > 0 && !p2lSupportOpen);
    var box = document.getElementById('p2l-support-box');
    if (!p2lSupportOpen) {
      if (box) box.remove();
      return;
    }
    if (!box) {
      box = document.createElement('section');
      box.id = 'p2l-support-box';
      box.className = 'p2l-support';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', 'Chat de soporte P2L');
      document.body.appendChild(box);
    }
    var company = (state.company && state.company.name) || 'tu empresa';
    var rows = p2lSupportRows.map(function (m) {
      return '<div class="p2l-support__row ' + (m.mine ? 'is-mine' : 'is-theirs') + '"><p>' + esc(m.text) + '</p></div>';
    }).join('');
    box.innerHTML =
      '<header class="p2l-support__head"><div><strong>Soporte P2L</strong><span>Devops · ' + esc(company) + '</span></div>' +
      '<button type="button" id="p2l-support-close" aria-label="Cerrar">×</button></header>' +
      '<div class="p2l-support__log" id="p2l-support-log">' +
      (rows || '<p class="p2l-support__empty">Escribe a soporte P2L. La respuesta llega por el mismo chat del Semantic IDE.</p>') +
      '</div>' +
      '<form class="p2l-support__form" id="p2l-support-form">' +
      '<input id="p2l-support-input" maxlength="2000" placeholder="Mensaje para soporte P2L" autocomplete="off" />' +
      '<button type="submit">Enviar</button></form>';
    var log = document.getElementById('p2l-support-log');
    if (log) log.scrollTop = log.scrollHeight;
    document.getElementById('p2l-support-close').addEventListener('click', function () {
      p2lSupportOpen = false;
      renderP2lSupport();
    });
    document.getElementById('p2l-support-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var input = document.getElementById('p2l-support-input');
      var text = input && input.value ? input.value.trim() : '';
      if (!text) return;
      sendP2lSupport(text);
      input.value = '';
    });
    var input = document.getElementById('p2l-support-input');
    if (input) input.focus();
  }

  function sendP2lSupport(text) {
    var me = p2lSupportMe();
    var room = p2lSupportRoom();
    var company = (state.company && state.company.name) || 'Empresa';
    var message = {
      id: 'msg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      text: text,
      from: me,
      to: P2L_SUPPORT_TO,
      fromName: company,
      fromProfile: 'techguard-wa-portal',
      chatId: room,
      roomId: room,
      timestamp: new Date().toISOString()
    };
    var payload = {
      message: message,
      from: me,
      to: P2L_SUPPORT_TO,
      text: text,
      chatId: room,
      roomId: room
    };
    var row = { id: message.id, text: text, mine: true, pending: true, payload: payload };
    p2lSupportRows.push(row);
    saveP2lSupportRows();
    renderP2lSupport();
    flushP2lSupport();
  }

  function onP2lSupportMessage(data) {
    if (!devopsChatEnabled()) return;
    var msg = (data && data.message) || data || {};
    var me = p2lSupportMe();
    var from = String(msg.from || (data && data.from) || '');
    var to = String(msg.to || (data && data.to) || '');
    if (!from || from === me) return;
    if (to && to !== me) return;
    var text = String(msg.text || '').trim();
    if (!text) return;
    if (msg.id && p2lSupportRows.some(function (row) { return row.id === msg.id; })) return;
    p2lSupportRows.push({ id: msg.id || ('in_' + Date.now()), text: text, mine: false });
    saveP2lSupportRows();
    if (!p2lSupportOpen) p2lSupportUnread += 1;
    if (document.getElementById('p2l-support-fab')) renderP2lSupport();
  }

  /* ── arranque ────────────────────────────────────────────────────────── */

  function boot() {
    mountP2lSupportChat(false);
    state.companyId = readCompanyId();
    if (!state.companyId) {
      $('#tg-root').className = 'tg-co';
      $('#tg-root').innerHTML =
        '<div class="tg-gate"><div class="tg-gate__card">' +
        '<p class="tg-gate__brand">P2L</p>' +
        '<p class="tg-gate__eyebrow">Panel de empresa</p>' +
        '<p class="tg-gate__lead">Este enlace no trae el identificador de tu empresa. ' +
        'Abre el enlace completo que te envió el cluster.</p></div></div>';
      return;
    }
    state.token = loadToken();
    var fromSignup = (location.hash || '').match(/(?:^#|&)k=([^&]+)/);
    if (fromSignup) {
      /* Recién registrada desde la landing: la clave viaja en el fragmento (no llega a ningún servidor). */
      try { history.replaceState(null, '', location.pathname + location.search); } catch (_) { location.hash = ''; }
      $('#tg-root').innerHTML = '<p class="tg-loading">Entrando a tu panel…</p>';
      return api('/public/portal/login', {
        method: 'POST',
        body: { companyId: state.companyId, companyKey: decodeURIComponent(fromSignup[1]) }
      })
        .then(function (out) {
          state.token = out.token;
          saveToken(out.token);
          state.company = out.company;
          state.connection = out.connection;
          renderPanel();
        })
        .catch(function (e) {
          if (window.console) console.warn('[panel] entrada desde el registro:', e && (e.stack || e.message || e));
          renderGate(state.token ? '' : 'No pudimos entrar con la clave del registro: escríbela aquí.');
        });
    }
    if (!state.token) return renderGate('');
    $('#tg-root').innerHTML = '<p class="tg-loading">Cargando tu panel…</p>';
    api('/public/portal/session')
      .then(function (out) {
        state.company = out.company;
        state.connection = out.connection;
        renderPanel();
      })
      .catch(function () {
        saveToken('');
        state.token = '';
        renderGate('');
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
