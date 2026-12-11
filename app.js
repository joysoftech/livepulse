/**
 * LivePulse main application controller.
 */
(function () {
  const {
    createHostTransport,
    createParticipantTransport,
    hasSupabaseConfig,
    generateRoomCode,
    generatePasscode,
    generateClientId,
  } = window.LivePulseTransport;
  const { renderVisualization, escapeHtml } = window.LivePulseCharts;

  const STORAGE_KEY = 'livepulse_deck_v1';

  const TYPE_LABELS = {
    poll: '📊 Poll',
    wordcloud: '☁️ Word Cloud',
    oneword: '🔤 One Word',
    short_answer: '💬 Short Answer',
    scale: '⭐ Rating Scale',
  };

  function defaultDeck() {
    return [
      {
        id: 'q_' + Math.random().toString(36).slice(2, 8),
        type: 'poll',
        prompt: 'Which topic should we focus on first today?',
        subtitle: 'Select one option',
        options: ['Product Roadmap', 'Live Demo & Q&A', 'Team Retro', 'Architecture Deep Dive'],
        multiSelect: false,
      },
      {
        id: 'q_' + Math.random().toString(36).slice(2, 8),
        type: 'wordcloud',
        prompt: 'What words come to mind when you think about this project?',
        subtitle: 'Submit up to 3 words or short phrases',
        maxEntries: 3,
      },
      {
        id: 'q_' + Math.random().toString(36).slice(2, 8),
        type: 'oneword',
        prompt: 'Describe your current energy level in ONE word',
        subtitle: 'Single word only (no spaces)',
        maxEntries: 1,
      },
      {
        id: 'q_' + Math.random().toString(36).slice(2, 8),
        type: 'short_answer',
        prompt: 'What is one question you hope we answer today?',
        subtitle: 'Short answer (up to 200 characters)',
      },
      {
        id: 'q_' + Math.random().toString(36).slice(2, 8),
        type: 'scale',
        prompt: 'How confident do you feel about our upcoming launch?',
        subtitle: 'Rate from 1 to 5',
        scaleMax: 5,
        scaleLow: 'Not confident',
        scaleHigh: 'Very confident',
      },
    ];
  }

  // Application State
  const state = {
    view: 'landing', // 'landing' | 'host' | 'participant'
    deck: loadDeck(),
    activeIndex: 0,
    hostTab: 'edit', // 'edit' | 'present'
    presenterUnlocked: !window.LIVEPULSE_CONFIG?.presenterPinHash || sessionStorage.getItem('lp_presenter_unlocked') === '1',
    isLive: false,
    roomCode: '',
    passcode: '',
    peerCount: 0,
    showResults: true,
    locked: false,
    responsesByQuestion: {}, // questionId -> Array<{ clientId, name, answer, timestamp }>
    hostTransport: null,

    // Participant state
    pTransport: null,
    pRoomCode: '',
    pName: '',
    pClientId: localStorage.getItem('livepulse_client_id') || generateClientId(),
    pCurrentQuestion: null,
    pLocked: false,
    pSubmittedIds: new Set(),
    pSelectedPoll: new Set(),
    pSelectedScale: null,
  };

  localStorage.setItem('livepulse_client_id', state.pClientId);

  function loadDeck() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (_) {}
    return defaultDeck();
  }

  function saveDeck() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.deck));
    } catch (_) {}
  }

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function showToast(message) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    $('toast-container').appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  function switchView(viewName) {
    state.view = viewName;
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    $(`view-${viewName}`).classList.add('active');
  }

  function getJoinUrl(roomCode) {
    const url = new URL(window.location.href);
    url.search = `?join=${encodeURIComponent(roomCode)}`;
    url.hash = '';
    return url.toString();
  }

  // ---------------- HOST / PRESENTER ----------------
  function getActiveQuestion() {
    return state.deck[state.activeIndex] || state.deck[0];
  }

  function getResponses(questionId) {
    if (!state.responsesByQuestion[questionId]) {
      state.responsesByQuestion[questionId] = [];
    }
    return state.responsesByQuestion[questionId];
  }

  function renderDeckSidebar() {
    const list = $('question-list');
    list.innerHTML = state.deck
      .map((q, idx) => {
        const count = getResponses(q.id).length;
        const active = idx === state.activeIndex ? 'active' : '';
        return `
          <div class="q-item ${active}" data-index="${idx}">
            <div class="q-item-top">
              <span>${idx + 1}. ${TYPE_LABELS[q.type] || q.type}</span>
              <span>${count} resp</span>
            </div>
            <div class="q-item-title">${escapeHtml(q.prompt || 'Untitled question')}</div>
          </div>
        `;
      })
      .join('');

    list.querySelectorAll('.q-item').forEach((item) => {
      item.addEventListener('click', () => {
        state.activeIndex = Number(item.dataset.index);
        renderHost();
        broadcastCurrentState();
      });
    });
  }

  function renderEditor() {
    const q = getActiveQuestion();
    if (!q) return;

    document.querySelectorAll('#editor-type-selector .type-chip').forEach((chip) => {
      chip.classList.toggle('active', chip.dataset.type === q.type);
    });

    $('editor-prompt').value = q.prompt || '';
    $('editor-subtitle').value = q.subtitle || '';

    $('editor-poll-section').classList.toggle('hidden', q.type !== 'poll');
    $('editor-word-section').classList.toggle('hidden', q.type !== 'wordcloud' && q.type !== 'oneword');
    $('editor-scale-section').classList.toggle('hidden', q.type !== 'scale');

    if (q.type === 'poll') {
      const opts = q.options && q.options.length ? q.options : ['Option 1', 'Option 2'];
      q.options = opts;
      const container = $('editor-options-list');
      container.innerHTML = opts
        .map(
          (opt, idx) => `
          <div class="option-editor-row">
            <input type="text" class="input option-input" data-opt-idx="${idx}" value="${escapeHtml(opt)}" placeholder="Option ${idx + 1}" maxlength="80" />
            <button type="button" class="btn btn-sm btn-ghost btn-remove-opt" data-opt-idx="${idx}" ${opts.length <= 2 ? 'disabled' : ''}>✕</button>
          </div>
        `
        )
        .join('');

      container.querySelectorAll('.option-input').forEach((inp) => {
        inp.addEventListener('input', (e) => {
          const i = Number(e.target.dataset.optIdx);
          q.options[i] = e.target.value;
          saveDeck();
        });
      });

      container.querySelectorAll('.btn-remove-opt').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (q.options.length <= 2) return;
          q.options.splice(Number(btn.dataset.optIdx), 1);
          saveDeck();
          renderEditor();
        });
      });

      $('editor-multi-select').checked = Boolean(q.multiSelect);
    }

    if (q.type === 'wordcloud' || q.type === 'oneword') {
      $('editor-max-entries').value = String(q.maxEntries || (q.type === 'wordcloud' ? 3 : 1));
    }

    if (q.type === 'scale') {
      $('editor-scale-max').value = String(q.scaleMax || 5);
      $('editor-scale-low').value = q.scaleLow || '';
      $('editor-scale-high').value = q.scaleHigh || '';
    }

    $('btn-delete-question').disabled = state.deck.length <= 1;
  }

  function renderStage() {
    const q = getActiveQuestion();
    if (!q) return;

    const responses = getResponses(q.id);
    $('stage-q-index').textContent = `Question ${state.activeIndex + 1} of ${state.deck.length} • ${TYPE_LABELS[q.type] || q.type}`;
    $('stage-response-count').textContent = `${responses.length} response${responses.length === 1 ? '' : 's'}`;
    $('stage-prompt').textContent = q.prompt || 'Untitled Question';
    $('stage-subtitle').textContent = q.subtitle || '';

    const joinUrlDisplay = state.isLive ? window.location.host + window.location.pathname : 'Click "Go Live" to start';
    $('stage-join-url').textContent = joinUrlDisplay;
    $('stage-room-code').textContent = state.isLive ? state.roomCode : 'OFFLINE';
    $('stage-passcode').textContent = state.isLive ? (state.passcode || 'NONE') : '----';

    $('btn-toggle-results').textContent = state.showResults ? '👁️ Hide Results' : '👁️ Show Results';
    $('btn-toggle-lock').textContent = state.locked ? '🔒 Locked' : '🔓 Open';

    renderVisualization($('stage-viz'), q, responses, state.showResults);

    // Slide dots & nav buttons
    $('btn-prev-slide').disabled = state.activeIndex === 0;
    $('btn-next-slide').disabled = state.activeIndex >= state.deck.length - 1;
    $('stage-dots').innerHTML = state.deck
      .map((_, i) => `<span class="stage-dot ${i === state.activeIndex ? 'active' : ''}" data-dot="${i}"></span>`)
      .join('');
    $('stage-dots')
      .querySelectorAll('.stage-dot')
      .forEach((dot) => {
        dot.addEventListener('click', () => {
          state.activeIndex = Number(dot.dataset.dot);
          renderHost();
          broadcastCurrentState();
        });
      });
  }

  function renderHost() {
    renderDeckSidebar();
    renderEditor();
    renderStage();

    $('tab-edit').classList.toggle('active', state.hostTab === 'edit');
    $('tab-present').classList.toggle('active', state.hostTab === 'present');
    $('panel-edit').classList.toggle('active', state.hostTab === 'edit');
    $('panel-present').classList.toggle('active', state.hostTab === 'present');

    $('btn-go-live').classList.toggle('hidden', state.isLive);
    $('btn-end-live').classList.toggle('hidden', !state.isLive);
    $('host-room-badge').classList.toggle('hidden', !state.isLive);
    $('host-peer-count').classList.toggle('hidden', !state.isLive);
    $('host-room-code').textContent = state.roomCode || '------';
    $('peer-count-num').textContent = String(state.peerCount);
  }

  function broadcastCurrentState() {
    if (!state.isLive || !state.hostTransport) return;
    const q = getActiveQuestion();
    state.hostTransport.broadcastState({
      roomCode: state.roomCode,
      question: q,
      locked: state.locked,
      questionIndex: state.activeIndex,
      totalQuestions: state.deck.length,
    });
  }

  function handleIncomingHostMessage(msg, senderId) {
    if (!msg || msg.type !== 'submit_response') return;
    if (state.locked) return;

    const q = state.deck.find((item) => item.id === msg.questionId);
    if (!q) return;

    const list = getResponses(q.id);
    const clientKey = msg.clientId || senderId;

    // Replace previous response from same participant for this question so they don't spam duplicates
    const existingIdx = list.findIndex((r) => r.clientId === clientKey);
    const record = {
      clientId: clientKey,
      name: String(msg.name || '').slice(0, 24),
      answer: msg.answer,
      timestamp: msg.timestamp || Date.now(),
    };

    if (existingIdx >= 0) {
      list[existingIdx] = record;
    } else {
      list.push(record);
    }

    renderDeckSidebar();
    if (q.id === getActiveQuestion().id) {
      renderStage();
    }
  }

  function renderQrCode() {
    if (!state.isLive) return;
    const container = $('qr-code-container');
    container.innerHTML = '';
    const joinUrl = getJoinUrl(state.roomCode);
    if (typeof QRCode !== 'undefined') {
      new QRCode(container, { text: joinUrl, width: 180, height: 180 });
    } else {
      container.textContent = joinUrl;
    }
    $('qr-room-code').textContent = state.roomCode;
    $('qr-passcode').textContent = state.passcode || 'None';
  }

  async function sha256Hex(text) {
    const data = new TextEncoder().encode(text);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  function openPresenterStudio() {
    if (!state.presenterUnlocked) {
      $('presenter-login-error').classList.add('hidden');
      $('input-presenter-password').value = '';
      $('modal-presenter-login').classList.remove('hidden');
      setTimeout(() => $('input-presenter-password').focus(), 50);
      return;
    }
    switchView('host');
    renderHost();
  }

  function startLiveSession() {
    if (!state.presenterUnlocked) {
      openPresenterStudio();
      return;
    }
    if (state.isLive) return;
    const code = generateRoomCode();
    const passcode = generatePasscode();
    state.roomCode = code;
    state.passcode = passcode;
    state.hostTab = 'present';

    state.hostTransport = createHostTransport({
      roomCode: code,
      passcode,
      onReady: (_, info) => {
        state.isLive = true;
        renderHost();
        renderQrCode();
        $('qr-popover').classList.remove('hidden');
        broadcastCurrentState();
        showToast(info.p2p ? `Live! Code: ${code} • Passcode: ${passcode}` : `Live (local tab mode): ${code}`);
      },
      onPeerCountChange: (count) => {
        state.peerCount = count;
        $('peer-count-num').textContent = String(count);
      },
      onMessage: handleIncomingHostMessage,
      onError: (err) => {
        showToast(`Network notice: ${err.type || err.message || 'PeerJS error'}`);
      },
    });

    state.hostTransport.start();
    state.isLive = true;
    renderHost();
    renderQrCode();
    $('qr-popover').classList.remove('hidden');
  }

  function endLiveSession() {
    if (state.hostTransport) {
      state.hostTransport.destroy();
      state.hostTransport = null;
    }
    state.isLive = false;
    state.peerCount = 0;
    $('qr-popover').classList.add('hidden');
    renderHost();
    showToast('Live session ended.');
  }

  function simulateTenParticipants() {
    const q = getActiveQuestion();
    const names = ['Alex', 'Priya', 'Jordan', 'Maya', 'Sam', 'Elena', 'Liam', 'Zoe', 'Noah', 'Kira'];
    const sampleWords = ['Innovative', 'Fast', 'Simple', 'Collaborative', 'Clean', 'Scalable', 'Fun', 'Focused', 'Agile', 'Bold'];
    const sampleAnswers = [
      'How do we handle offline fallback?',
      'Can we export results to CSV?',
      'Works great on mobile!',
      'Love the instant word cloud.',
      'What is the max participant limit?',
      'Can we customize the theme?',
      'How do we share the QR code?',
      'Super smooth experience.',
      'Will this run on GitHub Pages?',
      'Great for team retros!',
    ];

    for (let i = 0; i < 10; i++) {
      let answer;
      if (q.type === 'poll') {
        const maxOpts = (q.options || []).length || 2;
        answer = Math.floor(Math.random() * maxOpts);
      } else if (q.type === 'wordcloud') {
        const w1 = sampleWords[(i + Math.floor(Math.random() * 4)) % sampleWords.length];
        const w2 = sampleWords[(i + 3) % sampleWords.length];
        answer = [w1, w2];
      } else if (q.type === 'oneword') {
        answer = sampleWords[i % 5];
      } else if (q.type === 'short_answer') {
        answer = sampleAnswers[i % sampleAnswers.length];
      } else if (q.type === 'scale') {
        const max = Number(q.scaleMax) || 5;
        answer = Math.min(max, Math.max(1, Math.ceil(Math.random() * max)));
      }

      handleIncomingHostMessage(
        {
          type: 'submit_response',
          clientId: `sim_user_${i + 1}`,
          name: names[i],
          questionId: q.id,
          answer,
          timestamp: Date.now(),
        },
        `sim_user_${i + 1}`
      );
    }
    showToast('Simulated 10 participant responses!');
  }

  function exportResultsCsv() {
    const rows = [['Question #', 'Question Type', 'Question Prompt', 'Participant', 'Response', 'Timestamp']];
    state.deck.forEach((q, idx) => {
      const list = getResponses(q.id);
      list.forEach((r) => {
        let formatted = r.answer;
        if (q.type === 'poll') {
          const picks = Array.isArray(r.answer) ? r.answer : [r.answer];
          formatted = picks.map((i) => (q.options && q.options[i]) || `Option ${i + 1}`).join('; ');
        } else if (Array.isArray(r.answer)) {
          formatted = r.answer.join('; ');
        }
        rows.push([
          idx + 1,
          q.type,
          q.prompt,
          r.name || 'Anonymous',
          String(formatted),
          new Date(r.timestamp).toISOString(),
        ]);
      });
    });

    const csv = rows
      .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `livepulse-results-${state.roomCode || 'session'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ---------------- PARTICIPANT ----------------
  function joinRoom(roomCode, name, passcode) {
    const cleanCode = (roomCode || '').trim().toUpperCase();
    if (!cleanCode || cleanCode.length < 4) {
      $('join-error').textContent = 'Please enter a valid room code.';
      $('join-error').classList.remove('hidden');
      return;
    }

    $('join-error').classList.add('hidden');
    state.pRoomCode = cleanCode;
    state.pName = (name || '').trim();
    state.pCurrentQuestion = null;

    if (state.pTransport) {
      state.pTransport.destroy();
    }

    switchView('participant');
    $('p-room-badge').textContent = `Room: ${cleanCode}`;
    $('p-conn-status').textContent = 'Connecting...';
    $('p-conn-status').classList.remove('connected');
    showParticipantState('p-waiting');

    state.pTransport = createParticipantTransport({
      roomCode: cleanCode,
      passcode: passcode || '',
      clientId: state.pClientId,
      name: state.pName,
      onStatusChange: (status) => {
        if (status === 'connected') {
          $('p-conn-status').textContent = 'Connected';
          $('p-conn-status').classList.add('connected');
        }
      },
      onAuthRequired: (message) => {
        $('p-passcode-msg').textContent = message || 'Enter the passcode shown on the presenter screen.';
        $('p-passcode-input').value = '';
        showParticipantState('p-passcode-prompt');
      },
      onStateSync: (payload) => {
        state.pLocked = Boolean(payload.locked);
        const newQ = payload.question;
        const changed = !state.pCurrentQuestion || state.pCurrentQuestion.id !== newQ?.id;
        state.pCurrentQuestion = newQ;
        if (changed) {
          state.pSelectedPoll.clear();
          state.pSelectedScale = null;
        }
        renderParticipantQuestion();
      },
      onDisconnect: (reason) => {
        $('p-conn-status').textContent = 'Disconnected';
        $('p-conn-status').classList.remove('connected');
        $('p-disconnect-reason').textContent = reason || 'Session ended.';
        showParticipantState('p-disconnected');
      },
    });

    state.pTransport.connect();
  }

  function showParticipantState(activeId) {
    ['p-waiting', 'p-passcode-prompt', 'p-question-area', 'p-disconnected'].forEach((id) => {
      $(id).classList.toggle('hidden', id !== activeId);
    });
  }

  function renderParticipantQuestion() {
    const q = state.pCurrentQuestion;
    if (!q) {
      showParticipantState('p-waiting');
      return;
    }

    showParticipantState('p-question-area');
    $('p-q-type').textContent = TYPE_LABELS[q.type] || q.type;
    $('p-prompt').textContent = q.prompt || 'Question';
    $('p-subtitle').textContent = q.subtitle || '';

    const alreadySubmitted = state.pSubmittedIds.has(q.id);
    $('p-submitted-banner').classList.toggle('hidden', !alreadySubmitted);
    $('p-locked-banner').classList.toggle('hidden', !state.pLocked);
    $('p-response-form').classList.toggle('hidden', alreadySubmitted || state.pLocked);

    if (alreadySubmitted || state.pLocked) return;

    const container = $('p-input-container');
    container.innerHTML = '';

    if (q.type === 'poll') {
      const list = document.createElement('div');
      list.className = 'p-options-list';
      (q.options || []).forEach((opt, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'p-option-btn' + (state.pSelectedPoll.has(idx) ? ' selected' : '');
        btn.textContent = opt;
        btn.addEventListener('click', () => {
          if (!q.multiSelect) {
            state.pSelectedPoll.clear();
          }
          if (state.pSelectedPoll.has(idx)) {
            state.pSelectedPoll.delete(idx);
          } else {
            state.pSelectedPoll.add(idx);
          }
          list.querySelectorAll('.p-option-btn').forEach((b, i) => {
            b.classList.toggle('selected', state.pSelectedPoll.has(i));
          });
        });
        list.appendChild(btn);
      });
      container.appendChild(list);
    } else if (q.type === 'wordcloud' || q.type === 'oneword') {
      const count = q.type === 'oneword' ? 1 : Number(q.maxEntries) || 3;
      const wrap = document.createElement('div');
      wrap.className = 'p-word-inputs';
      for (let i = 0; i < count; i++) {
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'input p-word-field';
        inp.maxLength = q.type === 'oneword' ? 28 : 40;
        inp.placeholder = q.type === 'oneword' ? 'Enter a single word (no spaces)' : `Word or phrase ${i + 1}${i === 0 ? ' (required)' : ' (optional)'}`;
        if (q.type === 'oneword') {
          inp.addEventListener('input', () => {
            inp.value = inp.value.replace(/\s+/g, '');
          });
        }
        wrap.appendChild(inp);
      }
      container.appendChild(wrap);
    } else if (q.type === 'short_answer') {
      const ta = document.createElement('textarea');
      ta.className = 'input';
      ta.id = 'p-short-answer-input';
      ta.rows = 4;
      ta.maxLength = 200;
      ta.placeholder = 'Type your response (max 200 characters)...';
      ta.style.margin = '12px 0 18px';
      container.appendChild(ta);
    } else if (q.type === 'scale') {
      const max = Number(q.scaleMax) || 5;
      const grid = document.createElement('div');
      grid.className = 'p-scale-buttons';
      grid.style.gridTemplateColumns = `repeat(${max <= 5 ? max : 5}, 1fr)`;
      for (let v = 1; v <= max; v++) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'p-scale-btn' + (state.pSelectedScale === v ? ' selected' : '');
        btn.textContent = String(v);
        btn.addEventListener('click', () => {
          state.pSelectedScale = v;
          grid.querySelectorAll('.p-scale-btn').forEach((b, idx) => {
            b.classList.toggle('selected', idx + 1 === v);
          });
        });
        grid.appendChild(btn);
      }
      container.appendChild(grid);
      const ends = document.createElement('div');
      ends.className = 'scale-endpoints';
      ends.style.marginBottom = '16px';
      ends.innerHTML = `<span>1: ${escapeHtml(q.scaleLow || 'Low')}</span><span>${max}: ${escapeHtml(q.scaleHigh || 'High')}</span>`;
      container.appendChild(ends);
    }
  }

  function handleParticipantSubmit(e) {
    e.preventDefault();
    const q = state.pCurrentQuestion;
    if (!q || state.pLocked || !state.pTransport) return;

    let answer = null;
    if (q.type === 'poll') {
      if (state.pSelectedPoll.size === 0) {
        showToast('Please select an option first.');
        return;
      }
      const arr = Array.from(state.pSelectedPoll);
      answer = q.multiSelect ? arr : arr[0];
    } else if (q.type === 'wordcloud' || q.type === 'oneword') {
      const values = Array.from(document.querySelectorAll('.p-word-field'))
        .map((inp) => inp.value.trim())
        .filter(Boolean);
      if (values.length === 0) {
        showToast('Please enter at least one word.');
        return;
      }
      answer = q.type === 'oneword' ? values[0] : values;
    } else if (q.type === 'short_answer') {
      const text = ($('p-short-answer-input')?.value || '').trim();
      if (!text) {
        showToast('Please enter a response.');
        return;
      }
      answer = text;
    } else if (q.type === 'scale') {
      if (!state.pSelectedScale) {
        showToast('Please pick a rating.');
        return;
      }
      answer = state.pSelectedScale;
    }

    state.pTransport.sendResponse(q.id, answer);
    state.pSubmittedIds.add(q.id);
    renderParticipantQuestion();
    showToast('Response sent!');
  }

  // ---------------- EVENT WIRING ----------------
  function bindEvents() {
    $('brand-home').addEventListener('click', () => {
      if (state.pTransport) {
        state.pTransport.destroy();
        state.pTransport = null;
      }
      switchView('landing');
    });

    $('btn-start-host').addEventListener('click', openPresenterStudio);

    $('btn-cancel-presenter-login').addEventListener('click', () => {
      $('modal-presenter-login').classList.add('hidden');
    });

    $('form-presenter-login').addEventListener('submit', async (e) => {
      e.preventDefault();
      const expectedHash = (window.LIVEPULSE_CONFIG?.presenterPinHash || '').trim().toLowerCase();
      const entered = $('input-presenter-password').value;
      const enteredHash = await sha256Hex(entered);
      if (!expectedHash || enteredHash === expectedHash) {
        state.presenterUnlocked = true;
        sessionStorage.setItem('lp_presenter_unlocked', '1');
        $('modal-presenter-login').classList.add('hidden');
        switchView('host');
        renderHost();
      } else {
        $('presenter-login-error').textContent = 'Incorrect presenter password.';
        $('presenter-login-error').classList.remove('hidden');
      }
    });

    $('form-join-landing').addEventListener('submit', (e) => {
      e.preventDefault();
      joinRoom(
        $('input-room-code').value,
        $('input-participant-name').value,
        $('input-passcode').value
      );
    });

    // Host mode tabs
    $('tab-edit').addEventListener('click', () => {
      state.hostTab = 'edit';
      renderHost();
    });
    $('tab-present').addEventListener('click', () => {
      state.hostTab = 'present';
      renderHost();
    });

    $('btn-go-live').addEventListener('click', startLiveSession);
    $('btn-end-live').addEventListener('click', endLiveSession);

    // Deck actions
    $('btn-add-question').addEventListener('click', () => {
      state.deck.push({
        id: 'q_' + Math.random().toString(36).slice(2, 8),
        type: 'poll',
        prompt: 'New Question',
        subtitle: '',
        options: ['Option A', 'Option B'],
        multiSelect: false,
      });
      state.activeIndex = state.deck.length - 1;
      state.hostTab = 'edit';
      saveDeck();
      renderHost();
    });

    $('btn-duplicate-question').addEventListener('click', () => {
      const copy = JSON.parse(JSON.stringify(getActiveQuestion()));
      copy.id = 'q_' + Math.random().toString(36).slice(2, 8);
      copy.prompt = `${copy.prompt} (Copy)`;
      state.deck.splice(state.activeIndex + 1, 0, copy);
      state.activeIndex += 1;
      saveDeck();
      renderHost();
    });

    $('btn-delete-question').addEventListener('click', () => {
      if (state.deck.length <= 1) return;
      state.deck.splice(state.activeIndex, 1);
      state.activeIndex = Math.max(0, state.activeIndex - 1);
      saveDeck();
      renderHost();
      broadcastCurrentState();
    });

    // Editor inputs
    document.querySelectorAll('#editor-type-selector .type-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const q = getActiveQuestion();
        q.type = chip.dataset.type;
        if (q.type === 'poll' && (!q.options || q.options.length < 2)) {
          q.options = ['Option 1', 'Option 2'];
        }
        if (q.type === 'scale' && !q.scaleMax) {
          q.scaleMax = 5;
        }
        saveDeck();
        renderHost();
        broadcastCurrentState();
      });
    });

    $('editor-prompt').addEventListener('input', (e) => {
      getActiveQuestion().prompt = e.target.value;
      saveDeck();
      renderDeckSidebar();
      renderStage();
    });

    $('editor-subtitle').addEventListener('input', (e) => {
      getActiveQuestion().subtitle = e.target.value;
      saveDeck();
      renderStage();
    });

    $('btn-add-option').addEventListener('click', () => {
      const q = getActiveQuestion();
      q.options = q.options || [];
      if (q.options.length >= 8) {
        showToast('Maximum 8 poll options.');
        return;
      }
      q.options.push(`Option ${q.options.length + 1}`);
      saveDeck();
      renderEditor();
    });

    $('editor-multi-select').addEventListener('change', (e) => {
      getActiveQuestion().multiSelect = e.target.checked;
      saveDeck();
    });

    $('editor-max-entries').addEventListener('change', (e) => {
      getActiveQuestion().maxEntries = Number(e.target.value);
      saveDeck();
    });

    $('editor-scale-max').addEventListener('change', (e) => {
      getActiveQuestion().scaleMax = Number(e.target.value);
      saveDeck();
    });
    $('editor-scale-low').addEventListener('input', (e) => {
      getActiveQuestion().scaleLow = e.target.value;
      saveDeck();
    });
    $('editor-scale-high').addEventListener('input', (e) => {
      getActiveQuestion().scaleHigh = e.target.value;
      saveDeck();
    });

    // Export / Import deck
    $('btn-export-deck').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state.deck, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'livepulse-deck.json';
      a.click();
      URL.revokeObjectURL(url);
    });

    $('input-import-deck').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('Invalid deck');
          state.deck = parsed;
          state.activeIndex = 0;
          saveDeck();
          renderHost();
          showToast('Deck imported!');
        } catch (_) {
          showToast('Invalid JSON deck file.');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    // Stage controls
    $('btn-prev-slide').addEventListener('click', () => {
      if (state.activeIndex > 0) {
        state.activeIndex--;
        renderHost();
        broadcastCurrentState();
      }
    });

    $('btn-next-slide').addEventListener('click', () => {
      if (state.activeIndex < state.deck.length - 1) {
        state.activeIndex++;
        renderHost();
        broadcastCurrentState();
      }
    });

    $('btn-toggle-results').addEventListener('click', () => {
      state.showResults = !state.showResults;
      renderStage();
    });

    $('btn-toggle-lock').addEventListener('click', () => {
      state.locked = !state.locked;
      renderStage();
      broadcastCurrentState();
    });

    $('btn-clear-responses').addEventListener('click', () => {
      const q = getActiveQuestion();
      state.responsesByQuestion[q.id] = [];
      renderHost();
      showToast('Cleared responses for this question.');
    });

    $('btn-simulate').addEventListener('click', simulateTenParticipants);
    $('btn-export-results').addEventListener('click', exportResultsCsv);

    $('btn-copy-link').addEventListener('click', async () => {
      if (!state.isLive) {
        showToast('Click "Go Live" first to generate a join link.');
        return;
      }
      const link = getJoinUrl(state.roomCode);
      try {
        await navigator.clipboard.writeText(link);
        showToast('Join link copied!');
      } catch (_) {
        showToast(link);
      }
    });

    $('btn-regen-passcode').addEventListener('click', () => {
      if (!state.isLive || !state.hostTransport) {
        showToast('Click "Go Live" first.');
        return;
      }
      state.passcode = generatePasscode();
      state.hostTransport.setPasscode(state.passcode);
      renderStage();
      renderQrCode();
      showToast(`New passcode: ${state.passcode}`);
    });

    $('btn-toggle-qr').addEventListener('click', () => {
      if (!state.isLive) {
        showToast('Click "Go Live" first to generate a QR code.');
        return;
      }
      const pop = $('qr-popover');
      pop.classList.toggle('hidden');
      if (!pop.classList.contains('hidden')) {
        renderQrCode();
      }
    });

    $('btn-close-qr').addEventListener('click', () => {
      $('qr-popover').classList.add('hidden');
    });

    // Participant events
    $('p-passcode-form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!state.pTransport) return;
      state.pTransport.submitPasscode($('p-passcode-input').value);
    });
    $('p-response-form').addEventListener('submit', handleParticipantSubmit);
    $('btn-p-reconnect').addEventListener('click', () => {
      joinRoom(state.pRoomCode, state.pName, $('input-passcode')?.value || '');
    });
    $('btn-p-leave').addEventListener('click', () => {
      if (state.pTransport) state.pTransport.destroy();
      switchView('landing');
    });
  }

  function init() {
    bindEvents();

    $('topbar-status').textContent = hasSupabaseConfig()
      ? '⚡ Supabase Realtime (70–200+ participants)'
      : '🔗 PeerJS P2P Mode (10–30 participants)';

    // Check URL for ?join=CODE or #join=CODE
    const params = new URLSearchParams(window.location.search);
    const joinParam = params.get('join');
    if (joinParam) {
      $('input-room-code').value = joinParam.toUpperCase();
      joinRoom(joinParam, '');
    }
  }

  init();
})();
