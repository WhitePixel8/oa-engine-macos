// Play ordinary tracks through the media element. Keep one decoded track for
// sample-addressed cue jumps. Both paths feed the same output and meter.
export class CuePlayer extends EventTarget {
  constructor(media = new Audio()) {
    super();
    this.media = media;
    this.media.preload = "metadata";
    this.resetCue();
    for (const type of ["play", "pause", "ended", "seeking", "seeked", "timeupdate", "durationchange", "loadedmetadata", "emptied", "error"]) {
      media.addEventListener(type, () => {
        if (!this.bufferMode || type === "emptied") this.notify(type);
      });
    }
  }

  notify(type) { this.dispatchEvent(new Event(type)); }
  get src() { return this.media.src; }
  set src(url) { this.resetCue(); this.media.src = url; }
  get currentSrc() { return this.media.currentSrc; }
  get error() { return this.media.error; }
  get readyState() { return this.media.readyState; }
  get duration() { return this.bufferMode ? this.buffer.duration : this.media.duration; }
  get paused() { return this.bufferMode ? !this.node : this.media.paused; }
  get ended() { return this.bufferMode ? this.position >= this.duration && !this.node : this.media.ended; }
  get seeking() { return !this.bufferMode && this.media.seeking; }
  get volume() { return this.media.volume; }
  set volume(value) {
    this.media.volume = value;
    if (this.level) this.level.gain.value = value;
  }
  removeAttribute(name) {
    if (name === "src") this.resetCue();
    this.media.removeAttribute(name);
  }
  load() { this.media.load(); }

  attachAudio(audio) {
    const mix = audio.createGain();
    const level = audio.createGain();
    level.gain.value = this.volume;
    level.connect(mix);
    const native = audio.createMediaElementSource(this.media);
    native.connect(mix);
    this.audio = audio;
    this.level = level;
    this.native = native;
    this.mix = mix;
    return mix;
  }

  resetCue() {
    this.pending?.abort();
    this.pending = null;
    this.stopNode();
    this.buffer = null;
    if (this.bufferMode) this.native.connect(this.mix);
    this.bufferMode = false;
    this.position = 0;
  }

  async prepare(decode) {
    if (this.pending || this.buffer) return;
    const job = this.pending = new AbortController();
    try {
      const buffer = await decode(job.signal);
      if (!job.signal.aborted && buffer?.duration > 0) this.buffer = buffer;
    } catch {
      // Unsupported or cancelled decodes leave the native player available.
    }
  }

  get currentTime() {
    if (!this.bufferMode) return this.media.currentTime;
    if (!this.node) return this.position;
    return Math.min(this.duration, this.position + Math.max(0, this.audio.currentTime - this.started));
  }
  set currentTime(time) {
    if (!this.bufferMode) { this.media.currentTime = time; return; }
    const resume = !this.paused;
    this.stopNode();
    this.position = Math.max(0, Math.min(this.duration, time));
    if (resume) this.startNode();
    this.notify("seeking");
    this.notify("seeked");
  }

  stopNode() {
    clearInterval(this.timer);
    if (!this.node) return;
    this.node.onended = null;
    this.node.stop();
    this.node.disconnect();
    this.node = null;
  }

  startNode() {
    const node = this.audio.createBufferSource();
    node.buffer = this.buffer;
    node.connect(this.level);
    this.node = node;
    node.onended = () => {
      if (this.node !== node) return;
      this.position = this.duration;
      this.stopNode();
      this.notify("ended");
    };
    this.started = this.audio.currentTime;
    node.start(0, this.position);
    this.timer = setInterval(() => this.notify("timeupdate"), 125);
  }

  cue(time) {
    this.unlock?.();
    if (!this.buffer || (!this.bufferMode && this.audio?.state !== "running")) {
      this.media.currentTime = time;
      return this.media.paused ? this.media.play() : Promise.resolve();
    }
    const wasPaused = this.paused;
    if (!this.bufferMode) this.native.disconnect();
    this.bufferMode = true;
    this.media.pause();
    this.stopNode();
    this.position = Math.max(0, Math.min(this.duration, time));
    this.startNode();
    if (wasPaused) this.notify("play");
    this.notify("seeking");
    return Promise.resolve();
  }

  pause() {
    if (!this.bufferMode) return this.media.pause();
    if (!this.node) return;
    this.position = this.currentTime;
    this.stopNode();
    this.notify("pause");
  }

  play() {
    if (!this.bufferMode) return this.media.play();
    this.unlock?.();
    if (!this.node) {
      if (this.ended) this.position = 0;
      this.startNode();
      this.notify("play");
    }
    return Promise.resolve();
  }
}

export function bindCuePad(button, fire) {
  button.addEventListener("pointerdown", event => {
    if (event.button === 0 && event.isPrimary) fire();
  });
  // Native keyboard, accessibility and programmatic clicks have no pointer press.
  button.addEventListener("click", event => {
    if (event.detail === 0 || (typeof window !== "undefined" && !window.PointerEvent)) fire();
  });
}
