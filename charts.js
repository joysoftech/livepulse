/**
 * Visualization renderers for LivePulse question formats.
 */
(function (global) {
  const PALETTE = [
    '#6366f1',
    '#10b981',
    '#f59e0b',
    '#ec4899',
    '#3b82f6',
    '#8b5cf6',
    '#14b8a6',
    '#f97316',
  ];

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderVisualization(container, question, responses, showResults) {
    if (!showResults) {
      container.innerHTML = `
        <div class="viz-empty">
          <h3>Results are hidden</h3>
          <p>${responses.length} response${responses.length === 1 ? '' : 's'} received so far. Click "Show Results" to reveal!</p>
        </div>
      `;
      return;
    }

    if (responses.length === 0 && question.type !== 'poll' && question.type !== 'scale') {
      container.innerHTML = `
        <div class="viz-empty">
          <h3>Waiting for responses...</h3>
          <p>Responses from participants will appear here live.</p>
        </div>
      `;
      return;
    }

    switch (question.type) {
      case 'poll':
        renderPoll(container, question, responses);
        break;
      case 'wordcloud':
        renderWordCloud(container, responses);
        break;
      case 'oneword':
        renderOneWord(container, responses);
        break;
      case 'short_answer':
        renderShortAnswer(container, responses);
        break;
      case 'scale':
        renderScale(container, question, responses);
        break;
      default:
        container.innerHTML = '<div class="viz-empty">Unsupported question type</div>';
    }
  }

  function renderPoll(container, question, responses) {
    const options = question.options || [];
    const counts = new Array(options.length).fill(0);
    let totalSelections = 0;

    for (const r of responses) {
      const picks = Array.isArray(r.answer) ? r.answer : [r.answer];
      for (const idx of picks) {
        if (typeof idx === 'number' && idx >= 0 && idx < counts.length) {
          counts[idx]++;
          totalSelections++;
        }
      }
    }

    const denom = totalSelections || 1;
    const html = options
      .map((opt, idx) => {
        const count = counts[idx];
        const pct = totalSelections === 0 ? 0 : Math.round((count / denom) * 100);
        const color = PALETTE[idx % PALETTE.length];
        return `
          <div class="poll-bar-row">
            <div class="poll-bar-meta">
              <span>${escapeHtml(opt || `Option ${idx + 1}`)}</span>
              <span>${count} (${pct}%)</span>
            </div>
            <div class="poll-bar-track">
              <div class="poll-bar-fill" style="width: ${pct}%; background: ${color};"></div>
            </div>
          </div>
        `;
      })
      .join('');

    container.innerHTML = `<div class="poll-bars">${html}</div>`;
  }

  function collectWordFrequencies(responses) {
    const freq = new Map();
    for (const r of responses) {
      const items = Array.isArray(r.answer) ? r.answer : [r.answer];
      for (const raw of items) {
        const word = String(raw || '').trim();
        if (!word) continue;
        const key = word.toLowerCase();
        const existing = freq.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          freq.set(key, { label: word, count: 1 });
        }
      }
    }
    return Array.from(freq.values()).sort((a, b) => b.count - a.count);
  }

  function renderWordCloud(container, responses) {
    const words = collectWordFrequencies(responses);
    if (words.length === 0) {
      container.innerHTML = '<div class="viz-empty">Waiting for words...</div>';
      return;
    }

    const maxCount = words[0].count;
    const minCount = words[words.length - 1].count;
    const spread = Math.max(1, maxCount - minCount);

    // Interleave high and medium frequency words so largest words sit near center
    const arranged = [];
    words.slice(0, 60).forEach((item, i) => {
      if (i % 2 === 0) arranged.push(item);
      else arranged.unshift(item);
    });

    const html = arranged
      .map((item, i) => {
        const ratio = (item.count - minCount) / spread;
        const fontSize = (1.1 + ratio * 2.4).toFixed(2);
        const color = PALETTE[i % PALETTE.length];
        return `<span class="wc-word" style="font-size: ${fontSize}rem; color: ${color};" title="${item.count} mention(s)">${escapeHtml(item.label)}</span>`;
      })
      .join('');

    container.innerHTML = `<div class="wordcloud-canvas">${html}</div>`;
  }

  function renderOneWord(container, responses) {
    const words = collectWordFrequencies(responses);
    if (words.length === 0) {
      container.innerHTML = '<div class="viz-empty">Waiting for one-word responses...</div>';
      return;
    }

    const html = words
      .map((item, idx) => {
        const scale = Math.min(1.35, 1 + (item.count - 1) * 0.1);
        const color = PALETTE[idx % PALETTE.length];
        return `
          <div class="oneword-pill" style="border-color: ${color}; font-size: ${scale.toFixed(2)}rem;">
            <span>${escapeHtml(item.label)}</span>
            <span class="oneword-count" style="background: ${color};">${item.count}</span>
          </div>
        `;
      })
      .join('');

    container.innerHTML = `<div class="oneword-pills">${html}</div>`;
  }

  function renderShortAnswer(container, responses) {
    const cards = [...responses]
      .reverse()
      .map((r) => {
        const text = String(r.answer || '').trim();
        if (!text) return '';
        const author = r.name ? escapeHtml(r.name) : 'Anonymous';
        return `
          <div class="answer-card">
            <div class="answer-text">${escapeHtml(text)}</div>
            <div class="answer-author">— ${author}</div>
          </div>
        `;
      })
      .join('');

    container.innerHTML = `<div class="answer-wall">${cards}</div>`;
  }

  function renderScale(container, question, responses) {
    const max = Number(question.scaleMax) || 5;
    const counts = new Array(max).fill(0);
    let sum = 0;
    let total = 0;

    for (const r of responses) {
      const val = Number(r.answer);
      if (val >= 1 && val <= max) {
        counts[val - 1]++;
        sum += val;
        total++;
      }
    }

    const avg = total > 0 ? (sum / total).toFixed(1) : '—';
    const peak = Math.max(1, ...counts);

    const cols = counts
      .map((count, i) => {
        const heightPct = total === 0 ? 4 : Math.max(6, Math.round((count / peak) * 100));
        return `
          <div class="scale-col">
            <span class="scale-col-count">${count}</span>
            <div class="scale-col-bar" style="height: ${heightPct}%;"></div>
            <span class="scale-col-label">${i + 1}</span>
          </div>
        `;
      })
      .join('');

    container.innerHTML = `
      <div class="scale-viz">
        <div class="scale-summary">
          <span class="scale-avg">${avg}</span>
          <span style="color: var(--text-muted);">average out of ${max} (${total} vote${total === 1 ? '' : 's'})</span>
        </div>
        <div class="scale-bars" style="grid-template-columns: repeat(${max}, 1fr);">
          ${cols}
        </div>
        <div class="scale-endpoints">
          <span>${escapeHtml(question.scaleLow || 'Low')}</span>
          <span>${escapeHtml(question.scaleHigh || 'High')}</span>
        </div>
      </div>
    `;
  }

  global.LivePulseCharts = {
    renderVisualization,
    escapeHtml,
  };
})(window);
