/**
 * F4: Multi-Track MIDI Chamber Mixer UI Module
 * Renders parsed SMF tracks dynamically inside the transport card with
 * per-track Mute (M), Solo (S), and Instrument Registry selector.
 */

import { listInstruments } from '../instruments/registry.js';

export class TrackMixerUI {
  constructor({
    detailsEl,
    listEl,
    countBadgeEl,
    resetBtnEl,
    onConfigChange,
    onReset
  } = {}) {
    this.detailsEl = detailsEl;
    this.listEl = listEl;
    this.countBadgeEl = countBadgeEl;
    this.resetBtnEl = resetBtnEl;
    this.onConfigChange = onConfigChange || (() => {});
    this.onReset = onReset || (() => {});

    this.tracks = [];
    this.configs = new Map(); // trackIndex -> { muted, solo, instrument }
    this.rowEls = new Map();  // trackIndex -> { row, muteBtn, soloBtn, instSelect }

    this.resetBtnEl?.addEventListener('click', () => {
      this.onReset();
    });
  }

  _normalizeConfig(cfg) {
    return {
      muted: !!cfg?.muted,
      solo: !!cfg?.solo,
      instrument: cfg?.instrument || '',
      audible: typeof cfg?.audible === 'boolean' ? cfg.audible : null
    };
  }

  _normalizeTrack(tr, fallbackIdx) {
    const index = typeof tr?.index === 'number' ? tr.index : (typeof tr?.trackIndex === 'number' ? tr.trackIndex : fallbackIdx);
    const noteCount = tr?.noteCount ?? tr?.count ?? 0;
    const rawName = (tr?.name || '').trim();
    const name = rawName || `音轨 ${index + 1}`;
    return {
      ...tr,
      index,
      name,
      noteCount
    };
  }

  setTracks(tracks = [], configs = []) {
    this.tracks = (tracks || []).map((t, i) => this._normalizeTrack(t, i));
    this.configs.clear();
    this.rowEls.clear();

    if (this.listEl) this.listEl.innerHTML = '';

    if (!this.tracks.length) {
      this.detailsEl?.classList.add('hidden');
      if (this.countBadgeEl) this.countBadgeEl.textContent = '0 轨';
      return;
    }

    const cfgMap = new Map();
    if (Array.isArray(configs)) {
      configs.forEach((c, i) => {
        const idx = typeof c?.index === 'number' ? c.index : (typeof c?.trackIndex === 'number' ? c.trackIndex : i);
        cfgMap.set(idx, this._normalizeConfig(c));
      });
    } else if (configs && typeof configs === 'object') {
      Object.entries(configs).forEach(([k, v]) => {
        cfgMap.set(Number(k), this._normalizeConfig(v));
      });
    }

    this.detailsEl?.classList.remove('hidden');
    if (this.countBadgeEl) this.countBadgeEl.textContent = `${this.tracks.length} 轨`;

    const instruments = listInstruments();

    this.tracks.forEach((tr) => {
      const cfg = cfgMap.get(tr.index) || this._normalizeConfig({});
      this.configs.set(tr.index, cfg);

      const row = document.createElement('div');
      row.className = 'mixer-row';
      row.dataset.trackIndex = String(tr.index);

      const head = document.createElement('div');
      head.className = 'mixer-row-head';

      const info = document.createElement('div');
      info.className = 'mixer-track-info';

      const nameEl = document.createElement('span');
      nameEl.className = 'mixer-track-name';
      nameEl.textContent = tr.name;
      nameEl.title = tr.name;

      const countEl = document.createElement('span');
      countEl.className = 'mixer-track-notes';
      countEl.textContent = `${tr.noteCount} 音`;

      info.appendChild(nameEl);
      info.appendChild(countEl);

      const msGroup = document.createElement('div');
      msGroup.className = 'mixer-ms-group';

      const muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.className = 'btn-mini mixer-btn';
      muteBtn.textContent = 'M';
      muteBtn.title = `静音 ${tr.name}`;
      muteBtn.setAttribute('aria-label', `静音 ${tr.name}`);
      muteBtn.addEventListener('click', () => {
        const cur = this.configs.get(tr.index) || this._normalizeConfig({});
        const nextMuted = !cur.muted;
        cur.muted = nextMuted;
        cur.audible = null;
        this.configs.set(tr.index, cur);
        this.onConfigChange(tr.index, { muted: nextMuted });
        this._refreshRowStates();
      });

      const soloBtn = document.createElement('button');
      soloBtn.type = 'button';
      soloBtn.className = 'btn-mini mixer-btn';
      soloBtn.textContent = 'S';
      soloBtn.title = `独奏 ${tr.name}`;
      soloBtn.setAttribute('aria-label', `独奏 ${tr.name}`);
      soloBtn.addEventListener('click', () => {
        const cur = this.configs.get(tr.index) || this._normalizeConfig({});
        const nextSolo = !cur.solo;
        cur.solo = nextSolo;
        cur.audible = null;
        this.configs.set(tr.index, cur);
        this.onConfigChange(tr.index, { solo: nextSolo });
        this._refreshRowStates();
      });

      msGroup.appendChild(muteBtn);
      msGroup.appendChild(soloBtn);

      head.appendChild(info);
      head.appendChild(msGroup);

      const instSelect = document.createElement('select');
      instSelect.className = 'brand-select mixer-inst-select';
      instSelect.setAttribute('aria-label', `${tr.name} 音色选择`);

      const defaultOpt = document.createElement('option');
      defaultOpt.value = '';
      defaultOpt.textContent = '默认音色 (跟随当前乐器)';
      instSelect.appendChild(defaultOpt);

      instruments.forEach((def) => {
        const opt = document.createElement('option');
        opt.value = def.id;
        opt.textContent = `${def.label} · ${def.short || def.name}`;
        instSelect.appendChild(opt);
      });
      instSelect.value = cfg.instrument || '';
      instSelect.addEventListener('change', (e) => {
        const nextInst = e.target.value || null;
        const cur = this.configs.get(tr.index) || this._normalizeConfig({});
        cur.instrument = nextInst || '';
        this.configs.set(tr.index, cur);
        this.onConfigChange(tr.index, { instrument: nextInst });
      });

      row.appendChild(head);
      row.appendChild(instSelect);
      this.listEl?.appendChild(row);
      this.rowEls.set(tr.index, { row, muteBtn, soloBtn, instSelect });
    });

    this._refreshRowStates();
  }

  syncConfigs(configs = []) {
    if (Array.isArray(configs)) {
      configs.forEach((c, i) => {
        const idx = typeof c?.index === 'number' ? c.index : (typeof c?.trackIndex === 'number' ? c.trackIndex : i);
        if (this.configs.has(idx)) {
          this.configs.set(idx, this._normalizeConfig(c));
        }
      });
    } else if (configs && typeof configs === 'object') {
      Object.entries(configs).forEach(([k, v]) => {
        const idx = Number(k);
        if (this.configs.has(idx)) {
          this.configs.set(idx, this._normalizeConfig(v));
        }
      });
    }
    this._refreshRowStates();
  }

  _refreshRowStates() {
    let anySolo = false;
    for (const cfg of this.configs.values()) {
      if (cfg.solo) { anySolo = true; break; }
    }
    for (const [idx, refs] of this.rowEls.entries()) {
      const cfg = this.configs.get(idx) || this._normalizeConfig({});
      const silenced = typeof cfg.audible === 'boolean'
        ? !cfg.audible
        : (cfg.muted || (anySolo && !cfg.solo));
      refs.row.classList.toggle('is-silenced', silenced);
      refs.row.classList.toggle('is-solo', cfg.solo);
      refs.muteBtn.classList.toggle('is-muted', cfg.muted);
      refs.muteBtn.setAttribute('aria-pressed', cfg.muted ? 'true' : 'false');
      refs.soloBtn.classList.toggle('is-solo', cfg.solo);
      refs.soloBtn.setAttribute('aria-pressed', cfg.solo ? 'true' : 'false');
      if (refs.instSelect.value !== (cfg.instrument || '')) {
        refs.instSelect.value = cfg.instrument || '';
      }
    }
  }

  clear() {
    this.tracks = [];
    this.configs.clear();
    this.rowEls.clear();
    if (this.listEl) this.listEl.innerHTML = '';
    this.detailsEl?.classList.add('hidden');
    if (this.countBadgeEl) this.countBadgeEl.textContent = '0 轨';
  }
}
