/**
 * Web Audio API Procedural Sound Synthesizer for ROYAL SEVENS
 * Zero external audio files. Automatically unlocks on first user gesture on iOS Safari.
 */
(function () {
  class SoundManager {
    constructor() {
      this.ctx = null;
      this.muted = localStorage.getItem('sevens_muted') === '1';
      this._unlocked = false;
      this._bindUnlock();
    }

    _bindUnlock() {
      const unlock = () => {
        if (this.muted) return;
        this.ensureContext();
        if (this.ctx && this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
        if (this.ctx && this.ctx.state === 'running') {
          this._unlocked = true;
        }
      };
      ['pointerdown', 'touchstart', 'click', 'keydown'].forEach((ev) => {
        window.addEventListener(ev, unlock, { passive: true });
      });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && this.ctx && !this.muted) {
          this.ctx.resume().catch(() => {});
        }
      });
    }

    ensureContext() {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          try {
            this.ctx = new AC();
          } catch (_) {
            this.ctx = null;
          }
        }
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    setMuted(flag) {
      this.muted = !!flag;
      try {
        localStorage.setItem('sevens_muted', this.muted ? '1' : '0');
      } catch (_) {}
      if (!this.muted) {
        this.ensureContext();
        this.playTap();
      }
    }

    toggleMute() {
      this.setMuted(!this.muted);
      return this.muted;
    }

    _tone(freq, startOffset, duration, type = 'sine', gainPeak = 0.14, slideTo = null) {
      if (this.muted) return;
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime + startOffset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo) {
        osc.frequency.exponentialRampToValueAtTime(slideTo, now + duration);
      }
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(gainPeak, now + Math.min(0.015, duration * 0.25));
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    _noiseSnap(startOffset = 0, duration = 0.055, gainPeak = 0.12) {
      if (this.muted) return;
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime + startOffset;
      const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * duration));
      const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < sampleCount; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sampleCount * 0.3));
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1600, now);
      filter.Q.setValueAtTime(1.2, now);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(gainPeak, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      src.start(now);
    }

    playTap() {
      this._tone(680, 0, 0.045, 'triangle', 0.06, 840);
    }

    playCard() {
      this._noiseSnap(0, 0.05, 0.14);
      this._tone(520, 0.005, 0.09, 'triangle', 0.11, 780);
    }

    playJoker() {
      this._noiseSnap(0, 0.06, 0.12);
      const notes = [587.33, 739.99, 880, 1174.66];
      notes.forEach((n, idx) => {
        this._tone(n, idx * 0.045, 0.18, 'triangle', 0.12);
      });
    }

    playRecycle() {
      this._tone(659.25, 0, 0.1, 'sine', 0.11, 987.77);
      this._tone(987.77, 0.07, 0.14, 'triangle', 0.11, 1318.5);
    }

    playPass() {
      this._tone(360, 0, 0.11, 'sine', 0.1, 270);
      this._tone(270, 0.09, 0.14, 'sine', 0.09, 210);
    }

    playDobon() {
      this._noiseSnap(0, 0.12, 0.16);
      this._tone(220, 0, 0.18, 'sawtooth', 0.11, 130);
      this._tone(165, 0.12, 0.28, 'sawtooth', 0.12, 82.4);
    }

    playWin() {
      const fanfare = [
        [523.25, 0, 0.13],
        [659.25, 0.1, 0.13],
        [783.99, 0.2, 0.15],
        [1046.5, 0.32, 0.38]
      ];
      fanfare.forEach(([f, s, d]) => {
        this._tone(f, s, d, 'triangle', 0.14);
        this._tone(f * 0.5, s, d, 'sine', 0.07);
      });
    }
  }

  window.SevensAudio = new SoundManager();
})();
