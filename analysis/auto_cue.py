"""Auto Cue: hot cue points a DJ program can load, placed from the music itself.

1. Beat grid. Beat This! (JKU Linz, MIT; the verified ONNX export in ai-models/beat-this/) finds every beat and downbeat from a log-mel
   spectrogram. A straight line fitted through the beats gives the tempo with decimals and the first downbeat: the grid Rekordbox uses.
2. Up to eight cues. Rank changes in drums, bass and sustained pitched sounds alongside the learned phrase score.
   Do not create filler points when there is no audible transition.
"""
from __future__ import annotations

from functools import lru_cache
import math
import os
import re
import sys
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote, urlsplit
from xml.etree import ElementTree

import numpy as np
from . import metal_dsp

SAMPLE_RATE = 22050
N_FFT, HOP, MELS, FPS = 1024, 441, 128, 50
CHUNK, BORDER = 1500, 6           # the model's 30 s window and the frames dropped at its seams (as the authors' split_piece)
PHRASE_BARS = 8
MIN_GAP_BARS = 8
VERSION = 10  # raise when the grid or the cue rules change: tracks with older cues are scanned again
MODEL_LAG = 0.012  # Beat This! marks a beat about 12 ms after the attack of the kick (measured against Rekordbox's grid on 250 WAV/AIFF tracks)
MAX_CUES = 8
PHRASE_MIN = .14
PAD_MIN = .22
# Rekordbox hot cue colours
COLORS = {"lead": (230, 95, 245), "intro": (40, 226, 20), "beatin": (48, 90, 255), "bassin": (0, 200, 200), "break": (230, 180, 0), "build": (255, 120, 0), "drop": (230, 40, 40),
          "outro": (165, 60, 255), "lift": (255, 80, 160), "down": (200, 160, 60), "phrase": (170, 175, 195)}
NAMES = {"lead": "Vox/Lead", "intro": "Intro", "beatin": "Beat In", "bassin": "Bass In", "break": "Break", "build": "Build", "drop": "Drop", "outro": "Outro", "lift": "Lift",
         "down": "Down", "phrase": "Phrase"}
# The structure rules. Thresholds were searched on 337 of the owner's tracks and checked on 169 others against Rekordbox's phrase
# analysis and the energy steps of Mixed In Key's cues; the bar counts are a DJ's (a break is 4 bars or more, a build its last 8).
ROLE = {"kick_on": 0.655, "bass_on": 0.466, "hit_on": 0.4, "ref_pct": 81.2, "min_run": 2, "min_on": 7, "min_break": 4, "build_bars": 8, "long_break": 14,
        "bass_share": 0.213, "min_outro": 4}
ROLE_WEIGHT = {"intro": 100, "drop": 90, "bassin": 84, "outro": 80, "beatin": 76, "break": 70, "build": 50}  # which cues keep a pad when there are more than 8


def model_directory() -> Path:
    """`ai-models/beat-this` next to the program (OA_AI_MODELS overrides the `ai-models` folder, as for the restoration model)."""
    if os.environ.get("OA_AI_MODELS"):
        return Path(os.environ["OA_AI_MODELS"]) / "beat-this"
    if getattr(sys, "frozen", False):
        from app_paths import resource  # ai-models ships inside _internal in the built app
        return resource("ai-models") / "beat-this"
    return Path(__file__).resolve().parent.parent / "ai-models" / "beat-this"


def _slaney_mel(hz: np.ndarray) -> np.ndarray:
    hz = np.asarray(hz, dtype=np.float64)
    return np.where(hz >= 1000, 15 + np.log(np.maximum(hz, 1e-9) / 1000) / (np.log(6.4) / 27), 3 * hz / 200)


def _slaney_hz(mel: np.ndarray) -> np.ndarray:
    mel = np.asarray(mel, dtype=np.float64)
    return np.where(mel >= 15, 1000 * np.exp(np.log(6.4) / 27 * (mel - 15)), 200 * mel / 3)


def _filterbank() -> np.ndarray:
    """torchaudio's MelScale filters (slaney scale, no norm, 30-11000 Hz), the front end Beat This! was trained with: [513, 128]."""
    freqs = np.linspace(0, SAMPLE_RATE // 2, N_FFT // 2 + 1)
    points = _slaney_hz(np.linspace(_slaney_mel(30), _slaney_mel(11000), MELS + 2))
    widths = np.diff(points)
    slopes = points[None, :] - freqs[:, None]
    return np.maximum(0, np.minimum(-slopes[:, :-2] / widths[:-1], slopes[:, 2:] / widths[1:])).astype(np.float32)


_FILTERS = _filterbank()


def log_mel(samples: np.ndarray) -> np.ndarray:
    """Mono 22050 Hz -> [frames, 128] at 50 frames a second: periodic Hann, centred reflect padding, |STFT| / sqrt(n_fft), log1p(1000 x)."""
    padded = np.pad(np.asarray(samples, dtype=np.float32), (N_FFT // 2, N_FFT // 2), mode="reflect")
    window = (0.5 - 0.5 * np.cos(2 * np.pi * np.arange(N_FFT) / N_FFT)).astype(np.float32)
    frames = np.lib.stride_tricks.sliding_window_view(padded, N_FFT)[::HOP]
    if metal_dsp.active.get():
        return metal_dsp.spectra(frames, window, _FILTERS)
    spect = np.empty((frames.shape[0], MELS), dtype=np.float32)
    for start in range(0, frames.shape[0], 4096):  # in slices: a long track would need gigabytes at once
        magnitude = np.abs(np.fft.rfft(frames[start:start + 4096] * window, axis=1)).astype(np.float32) / np.sqrt(N_FFT)
        spect[start:start + 4096] = np.log1p(1000 * (magnitude @ _FILTERS))
    return spect


def track_logits(session, spect: np.ndarray, cancel=None) -> tuple[np.ndarray, np.ndarray]:
    """Beat and downbeat logits for the whole track, window by window (keep_first at the seams, last window flush with the end)."""
    frames = spect.shape[0]
    beat, downbeat = np.full(frames, -10.0, np.float32), np.full(frames, -10.0, np.float32)
    filled = np.zeros(frames, dtype=bool)
    starts = list(range(-BORDER, frames - BORDER, CHUNK - 2 * BORDER))
    if frames > CHUNK - 2 * BORDER:
        starts[-1] = frames - CHUNK + BORDER
    for start in starts:
        if cancel:
            cancel()
        low, high = max(start, 0), min(start + CHUNK, frames)
        window = np.zeros((CHUNK, MELS), dtype=np.float32)
        window[low - start:high - start] = spect[low:high]
        beat_out, down_out = session.run(None, {"spect": window[None]})
        keep_low, keep_high = max(start + BORDER, 0), min(start + CHUNK - BORDER, frames)
        take = ~filled[keep_low:keep_high]
        beat[keep_low:keep_high][take] = beat_out[0][keep_low - start:keep_high - start][take]
        downbeat[keep_low:keep_high][take] = down_out[0][keep_low - start:keep_high - start][take]
        filled[keep_low:keep_high] = True
    return beat, downbeat


def pick_peaks(logits: np.ndarray) -> np.ndarray:
    """Seconds of the frames that are the highest within ±3 frames and above 0 (the authors' "minimal" postprocessing)."""
    padded = np.pad(logits, 3, constant_values=-np.inf)
    local_max = np.lib.stride_tricks.sliding_window_view(padded, 7).max(axis=1)
    index = np.flatnonzero((logits == local_max) & (logits > 0))
    if index.size:
        index = index[np.concatenate(([True], np.diff(index) > 1))]
    return index / FPS


def fit_grid(beats: np.ndarray, downbeats: np.ndarray, beats_per_bar: int | None = None) -> dict[str, float] | None:
    """A constant grid through the beats: tempo with decimals, the meter (4/4, or 3/4 when the model's downbeats come every 3 beats)
    and the first downbeat at or after 0 s."""
    if beats.size < 8:
        return None
    period = float(np.median(np.diff(beats)))
    if not 60 / 220 <= period <= 60 / 50:
        return None
    kept = [beats[0]]
    for time in beats[1:]:  # an extra beat between two real ones (an off-beat hit) is not a step of the grid
        if time - kept[-1] >= 0.6 * period:
            kept.append(time)
    beats = np.asarray(kept)
    all_beats = beats
    steps = np.diff(beats)
    # beats sit on 20 ms frames, so one step is off by up to 10 ms: the mean of the ordinary steps is closer than the median,
    # and numbering the beats step by step (a skipped beat counts as two) never drifts the way (t - t0) / period does
    period = float(steps[np.abs(steps - period) < 0.1 * period].mean())
    count = np.concatenate(([0], np.cumsum(np.maximum(1, np.round(steps / period)))))
    slope, offset = np.polyfit(count, beats, 1)
    for _ in range(2):  # drop beats more than 40 ms off the line and fit again
        keep = np.abs(beats - (offset + slope * count)) < 0.04
        if keep.sum() < 8:
            break
        count, beats = count[keep], beats[keep]
        slope, offset = np.polyfit(count, beats, 1)
    # The line through the beats drifts when a break makes the tracker drop or add beats (125.25 instead of 125.00 moves the grid
    # half a bar over 5 minutes). So the tempo is the one that puts the most of all the beats on its grid (within 25 ms), searched in
    # 0.01 BPM steps around the line's value; a whole tempo wins when it is as good (club tracks are made at whole tempi).
    def on_grid(candidate: float) -> tuple[int, float]:
        phase = float(np.angle(np.mean(np.exp(2j * np.pi * all_beats / candidate))))
        start = phase / (2 * np.pi) * candidate
        residual = all_beats - start
        residual -= np.round(residual / candidate) * candidate
        return int(np.sum(np.abs(residual) < 0.025)), start % candidate

    fitted_bpm = 60 / float(slope)
    scores = {bpm: on_grid(60 / bpm) for bpm in np.round(np.arange(fitted_bpm * 0.994, fitted_bpm * 1.006, 0.01), 2)}
    for whole in {math.floor(fitted_bpm), math.ceil(fitted_bpm)}:
        if abs(whole - fitted_bpm) / fitted_bpm < 0.006:
            scores[float(whole)] = on_grid(60 / whole)
    best = max(count for count, _ in scores.values())
    wholes = [bpm for bpm, (count, _) in scores.items() if float(bpm).is_integer() and count >= 0.97 * best]
    chosen = min(wholes, key=lambda bpm: abs(bpm - fitted_bpm)) if wholes else max(scores, key=lambda bpm: scores[bpm][0])
    period, offset = 60 / float(chosen), scores[chosen][1]
    # polish on the beats that sit on that grid: the start (and, for a tempo that is not whole, the tempo) by least squares
    index = np.round((all_beats - offset) / period)
    near = np.abs(all_beats - (offset + index * period)) < 0.025
    if near.sum() >= 8:
        if float(chosen).is_integer():
            offset = float(np.mean(all_beats[near] - index[near] * period))
        else:
            period, offset = (float(value) for value in np.polyfit(index[near], all_beats[near], 1))
    # A cappellas and changing tempi can give a plausible average BPM but a useless
    # straight grid. A scan should leave those tracks to the DJ.
    residual = all_beats - (offset + index * period)
    if np.mean(np.abs(residual) <= .045) < .55:
        return None
    offset -= MODEL_LAG  # onto the start of the kick, where Rekordbox and the ear put the beat
    if beats_per_bar is None:
        spacing = np.round(np.diff(downbeats) / period) if downbeats.size >= 8 else np.array([4.0])
        # 3/4 only when most downbeats really come every 3 beats (a waltz, a 6/8 ballad); anything unclear stays 4/4
        beats_per_bar = 3 if float(np.mean(spacing == 3)) >= 0.6 and float(np.mean(spacing == 4)) < 0.2 else 4
    # how many downbeats land on each beat of the bar, counted from the line's first beat
    votes = np.zeros(beats_per_bar)
    if downbeats.size:
        nearest = np.round((downbeats - offset) / period).astype(int)
        votes = np.bincount(nearest % beats_per_bar, minlength=beats_per_bar).astype(float)
    return {"bpm": round(60 / period, 2), "firstBeat": round(float(offset % period), 3), "beatsPerBar": beats_per_bar, "votes": votes.tolist(), "offset": float(offset)}


def first_downbeat(grid: dict[str, Any], beats: np.ndarray, spect: np.ndarray) -> dict[str, Any]:
    """The first beat of the track is "one", and the first cue sits on it. Measured against Rekordbox's own grid on the owner's club
    tracks this is right far more often than the model's downbeat votes: dance tracks start on the first beat of a bar.
    The first beat that has sound: the model sometimes marks a beat in the silence before the music starts."""
    period = 60 / grid["bpm"]
    level = np.asarray([float(spect[int(t * FPS):int(t * FPS) + 5].mean()) if int(t * FPS) < spect.shape[0] else 0.0 for t in beats])
    audible = np.flatnonzero(level >= 0.25 * float(np.median(level))) if level.size else np.array([0])
    start = float(beats[int(audible[0])]) if audible.size else float(beats[0])
    # A vocal pickup may precede the first kick. Keep long beatless intros.
    low = spect[:, :8].mean(axis=1) if spect.shape[1] == MELS else spect[:, 0]
    kick = np.asarray([float(low[int(t * FPS):int(t * FPS) + 6].max()) if int(t * FPS) < low.shape[0] else 0.0 for t in beats])
    if kick.size >= 8:
        kicking = np.flatnonzero(kick >= 0.75 * float(np.median(kick)))
        if kicking.size:
            first_kick = float(beats[int(kicking[0])])
            # a pickup: up to 3 beats of vocal or pad, clearly without a kick, before the beat comes in
            skipped = kick[(beats >= start - 0.01) & (beats < first_kick - 0.01)]
            if start < first_kick <= start + 3.5 * period and skipped.size and skipped.max() < 0.6 * float(np.median(kick)):
                start = first_kick
    # Look for a repeated kick the tracker missed at the start (especially beat zero).
    # Require a rise on successive beats: a sustained pad alone is not a kick.
    aligned = grid["offset"] + round((start - grid["offset"]) / period) * period
    if aligned > .7 * period and kick.size >= 8:
        typical = np.median(kick)
        def attack(t, *, opening=False):
            frame = max(0, round(t * FPS))
            if frame + 5 > len(low) or t < -.025:
                return False
            peak = low[frame:frame + 5].max()
            before = low[max(0, frame - 4):frame].min() if frame else 0
            if opening:
                # Beat one can be softer than the following kicks. Require a
                # short bass transient so a pad already sounding at 0 cannot win.
                tail = low[frame + 5:frame + round(.75 * period * FPS)]
                return (tail.size > 0 and peak > max(1.5, .50 * typical)
                        and peak - before > 1.0 and peak - np.median(tail) > .75)
            return peak > .85 * typical and peak - before > 1.0
        for step in range(min(16, round(aligned / period)), 0, -1):
            earlier = aligned - step * period
            if earlier < -.025:
                continue
            # Recover an opening hit even when the second beat is syncopated.
            # Test audio on our grid only. No cue tags or external downbeat votes.
            opening = attack(earlier, opening=True)
            if opening and sum(attack(earlier + k * period) for k in range(1, 5)) >= 2:
                start = earlier
                break
            if earlier > .1 and all(attack(earlier + k * period) for k in range(3)):
                start = earlier
                break
    first = grid["offset"] + round((start - grid["offset"]) / period) * period
    return {"bpm": grid["bpm"], "firstBeat": round(max(0.0, float(first)), 3), "beatsPerBar": grid["beatsPerBar"]}


def _attack_grid(grid: dict[str, Any], indices: np.ndarray, windows: np.ndarray) -> dict[str, Any]:
    """Refine a straight grid from repeated attacks between bar lines."""
    # 22 samples per bin, with the coarse beat at bin 40. Ignore busy or
    # silent backgrounds and isolated clicks without a sustained hit.
    if len(indices) < 16:
        return grid
    level = np.sqrt(np.mean(windows.reshape(len(indices), 80, 22) ** 2, axis=2))
    noise = np.max(level[:, :15], axis=1)
    peak = np.max(level[:, 20:65], axis=1)
    threshold = np.maximum(1.6 * noise, .18 * peak)
    active = level > threshold[:, None]
    counts = np.cumsum(active, axis=1)
    sustained = active[:, 15:65] & (counts[:, 21:71] - counts[:, 15:65] >= 3)
    delta = sustained.argmax(axis=1) - 25
    good = sustained.any(axis=1) & (peak > .025) & (noise < .4 * peak) & (np.abs(delta) <= 22)
    if good.sum() < max(16, .08 * len(indices)):
        return grid
    x, y = indices[good], delta[good]
    shift = np.median(y)
    drift = 0.
    # Change tempo only for a consistent trend spanning most of the song.
    if len(x) >= 40 and np.ptp(x) >= .7 * indices[-1]:
        centers = np.array([(np.median(x[g]), np.median(y[g])) for g in np.array_split(np.arange(len(x)), 6)])
        slope, intercept = np.polyfit(*centers.T, 1)
        error = abs(centers[:, 1] - intercept - slope * centers[:, 0])
        if abs(slope * indices[-1]) >= 4 and error.max() <= 1.5:
            shift, drift = intercept, slope
    if (max(abs(shift), abs(shift + drift * indices[-1])) > 22
            or np.mean(abs(y - shift - drift * x) <= 3) < .6):
        return grid
    unit = 22 / SAMPLE_RATE
    bpm = round(60 / (60 / grid["bpm"] + float(drift) * unit), 3)
    first = max(0., grid["firstBeat"] + float(shift) * unit)
    return {**grid, "firstBeat": round(first, 3), "bpm": bpm}


def refine_grid(samples: np.ndarray, grid: dict[str, Any], bars: int) -> dict[str, Any]:
    # Reserve bar starts (including all cue positions) for independent checks.
    meter = grid["beatsPerBar"]
    indices = (np.arange(bars)[:, None] * meter + np.arange(1, meter)).ravel()
    frames = np.rint((grid["firstBeat"] + indices * (60 / grid["bpm"])) * SAMPLE_RATE).astype(int)
    valid = (frames >= 880) & (frames + 880 <= len(samples))
    if valid.sum() < 16:
        return grid
    # Bound memory for long mixes. Keep the sampled beats spread across the track.
    selected = np.flatnonzero(valid)
    if len(selected) > 2048:
        selected = selected[np.linspace(0, len(selected) - 1, 2048, dtype=int)]
    windows = np.lib.stride_tricks.sliding_window_view(samples, 1760)[frames[selected] - 880]
    return _attack_grid(grid, indices[selected], windows)


def bar_bands(spect: np.ndarray, grid: dict[str, Any], duration: float) -> tuple[np.ndarray, np.ndarray]:
    """Bar starts on the grid and, per bar, the mean of 16 bands of the log-mel spectrogram (8 mel bins each, low to high)."""
    bar = grid["beatsPerBar"] * 60 / grid["bpm"]
    starts = np.arange(grid["firstBeat"], duration - bar / 2, bar)
    bands = spect.reshape(spect.shape[0], 16, MELS // 16).mean(axis=2) if spect.shape[1] == MELS else spect
    feats = np.zeros((starts.size, bands.shape[1]), np.float32)
    for index, start in enumerate(starts):
        chunk = bands[int(start * FPS):int((start + bar) * FPS)]
        if chunk.size:
            feats[index] = chunk.mean(axis=0)
    return starts, feats


def boundary_features(feats: np.ndarray, at: int, span: int = PHRASE_BARS) -> np.ndarray:
    """How the sound changes across bar `at`: the 8 bars after minus the 8 before, per band, plus levels, the low end and the position."""
    before = feats[max(0, at - span):at].mean(axis=0) if at > 0 else np.zeros(feats.shape[1], np.float32)
    after = feats[at:at + span].mean(axis=0)
    diff = after - before
    extra = np.array([diff.mean(), np.abs(diff).mean(), after.mean(), before.mean(), diff[0], diff[1], diff[-4:].mean(), at / max(1, len(feats))])
    return np.concatenate([diff, np.abs(diff), extra, _rich_features(feats, at)])


def _rich_features(feats: np.ndarray, at: int) -> np.ndarray:
    """More of the same view: the change over 4 and 16 bars, how unlike the next 8 bars sound from the last 8, a dip in the bar just
    before (a fill or a riser that stops), and whether the boundary starts a 16- or 32-bar block. +2 points against Mixed In Key."""
    parts = []
    for span in (4, 16):
        before = feats[max(0, at - span):at].mean(axis=0) if at > 0 else np.zeros(feats.shape[1], np.float32)
        diff = feats[at:at + span].mean(axis=0) - before
        parts.append(np.array([diff.mean(), np.abs(diff).mean(), diff[0], diff[-4:].mean()]))
    before = feats[max(0, at - PHRASE_BARS):at].mean(axis=0) if at > 0 else np.zeros(feats.shape[1], np.float32)
    after = feats[at:at + PHRASE_BARS].mean(axis=0)
    similarity = float(after @ before / (np.linalg.norm(after) * np.linalg.norm(before) + 1e-6))
    dip = float(feats[at - 1].mean() - feats[max(0, at - 4):at - 1].mean()) if at >= 4 else 0.0
    parts.append(np.array([1 - similarity, dip, float(at % 16 == 0), float(at % 32 == 0)]))
    return np.concatenate(parts)


def bar_roles(spect: np.ndarray, grid: dict[str, Any], duration: float) -> np.ndarray:
    """What the low end does in every bar, in linear loudness (the log of the spectrogram hides a kick under a loud bass):
    [kick, bass, hit] = how much the band under 235 Hz jumps on each beat, its level between the beats, and the jump of 235-850 Hz
    on each beat (a kick's body, a clap: drums that are heard even when a bass fills the low band)."""
    beat = 60 / grid["bpm"]
    per_bar = grid["beatsPerBar"]
    starts = np.arange(grid["firstBeat"], duration - per_bar * beat / 2, per_bar * beat)
    bands = spect.reshape(spect.shape[0], 16, MELS // 16).mean(axis=2) if spect.shape[1] == MELS else spect
    linear = np.expm1(bands[:, :4])
    low, mids = linear[:, 0], linear[:, 1:4].mean(axis=1)
    roles = np.zeros((starts.size, 3), np.float32)
    for index, start in enumerate(starts):
        rise, between, hit = [], [], []
        for number in range(per_bar):
            at = int(round((start + number * beat) * FPS))
            if at - 4 < 0 or at + 3 > len(low):
                continue
            rise.append(max(0.0, float(low[at:at + 3].max() - low[at - 4:at - 1].min())))
            hit.append(max(0.0, float(mids[at:at + 3].max() - mids[at - 4:at - 1].min())))
            first, last = int(round((start + (number + 0.35) * beat) * FPS)), int(round((start + (number + 0.9) * beat) * FPS))
            if first < last <= len(low):
                between.append(float(np.median(low[first:last])))
        roles[index] = [np.mean(rise) if rise else 0, np.mean(between) if between else 0, np.mean(hit) if hit else 0]
    return roles


def _runs(flags: np.ndarray) -> list[tuple[int, int, int]]:
    """(start, length, value) of every stretch of equal values."""
    runs, start = [], 0
    for index in range(1, len(flags) + 1):
        if index == len(flags) or flags[index] != flags[start]:
            runs.append((start, index - start, int(flags[start])))
            start = index
    return runs


def _without_fills(flags: np.ndarray) -> np.ndarray:
    """A stretch shorter than min_run bars is a fill, not a section: it takes the value of the bars before it."""
    flags = flags.copy()
    for start, length, _ in _runs(flags.astype(int)):
        if length < ROLE["min_run"] and start > 0:
            flags[start:start + length] = flags[start - 1]
    return flags


def structure(roles: np.ndarray) -> list[tuple[int, str, int]]:
    """The track's sections as cues (bar, kind, weight). The groove is bass with drums (drums alone in a track with little bass).
    Beat In: drums start in a bassless intro. Bass In: the groove starts (Beat In when nothing had a beat before). Break: the groove
    stops for 4 bars or more and comes back; Drop: it is back; Build: the last 8 bars of a long break. Outro: the groove stops for the
    last time (what is left is the beat or the melody to mix out on). A longer break outweighs a shorter one."""
    kick, bass, hit = roles[:, 0], roles[:, 1], roles[:, 2]
    bass_on = (bass > 0) & (bass >= ROLE["bass_on"] * np.percentile(bass, ROLE["ref_pct"]))
    quiet = ~bass_on
    kick_level = max(np.percentile(kick[quiet], 90) if quiet.sum() >= 8 else 0.0, 0.25 * np.percentile(kick, 90))
    drums_on = ((hit > 0) & (hit >= ROLE["hit_on"] * np.percentile(hit, ROLE["ref_pct"]))) | (quiet & (kick > 0) & (kick >= ROLE["kick_on"] * kick_level))
    bass_on, drums_on = _without_fills(bass_on), _without_fills(drums_on)
    bars = len(roles)
    groove = bass_on & drums_on
    # If one instrument drops out for just the last bar before a full break,
    # keep the fill with the groove and mark the actual silence.
    if groove.sum() >= ROLE["bass_share"] * bars:
        single = bass_on ^ drums_on
        fills = np.flatnonzero(groove[:-2] & single[1:-1] & ~bass_on[2:] & ~drums_on[2:]) + 1
        groove[fills] = True
    else:
        groove = drums_on
    on = [(start, length) for start, length, value in _runs(groove.astype(int)) if value and length >= ROLE["min_on"]]
    cues = [(0, "intro", ROLE_WEIGHT["intro"])]
    if not on:
        return cues
    first = on[0][0]
    drums_first = next((start for start, length, value in _runs(drums_on.astype(int)) if value and length >= 4 and start <= first - 4), None)
    if drums_first:
        cues.append((drums_first, "beatin", ROLE_WEIGHT["beatin"]))
    if first > 0:
        cues.append((first, "bassin" if drums_first or drums_on[:first].mean() > 0.6 else "beatin", ROLE_WEIGHT["bassin"]))
    for (start, length), (back, _) in zip(on, on[1:]):
        stop = start + length
        if back - stop >= ROLE["min_break"]:
            longer = min(9, (back - stop) // 4)
            cues.append((stop, "break", ROLE_WEIGHT["break"] + longer))
            if back - stop >= ROLE["long_break"]:
                cues.append((back - ROLE["build_bars"], "build", ROLE_WEIGHT["build"] + longer))
            cues.append((back, "drop", ROLE_WEIGHT["drop"] + longer))
    end = on[-1][0] + on[-1][1]
    if bars - end >= ROLE["min_outro"] and end > 0.5 * bars:
        cues.append((end, "outro", ROLE_WEIGHT["outro"]))
    return cues


def _changes(values: np.ndarray, span: int) -> np.ndarray:
    """Mean after minus mean before each bar. Keep the two windows equally long at the edges."""
    at = np.arange(len(values))
    width = np.minimum(np.minimum(at, len(values) - at), span)
    totals = np.vstack([np.zeros(values.shape[1]), values.cumsum(axis=0, dtype=float)])
    return (totals[at + width] + totals[at - width] - 2 * totals[at]) / np.maximum(1, width[:, None])


def lead_profile(spect: np.ndarray, starts: np.ndarray, bar: float) -> np.ndarray:
    """Sustained, narrow midrange peaks between drum attacks. Voices and pitched leads can both produce these."""
    middle = spect[:, 10:75]
    peaks = np.maximum(0, middle[:, 3:-3] - (middle[:, :-6] + middle[:, 6:]) * 0.5)
    # A transient can be loud but rarely stays tonal for the majority of the bar.
    pitched = np.partition(peaks, -4, axis=1)[:, -4:].mean(axis=1)
    return np.array([np.median(pitched[int(t * FPS):int((t + bar) * FPS)]) for t in starts])


def _phrase_phase(contrast: np.ndarray, peaks: np.ndarray, scale: float) -> np.ndarray:
    n = len(contrast)
    # Four extra bars in an intro or break can shift the rest of the phrases.
    # Neighbouring strong transitions vote for the eight-bar phase locally.
    votes = np.zeros((n, 8))
    for peak in peaks:
        lo, hi = max(0, peak - 63), min(n, peak + 64)
        distance = np.abs(np.arange(lo, hi) - peak)
        votes[lo:hi, peak % 8] += (1 - distance / 64) * min(contrast[peak] / scale, 2)
    votes[:, 0] += 1.6
    return np.argmax(votes, axis=1)


def _pad_features(feats: np.ndarray, scaled: np.ndarray, lead: np.ndarray, bar_seconds: float) -> np.ndarray:
    """Rank bars for the eight pads independently of phrase labels. No tags or metadata at inference."""

    n = len(feats)
    idx = np.arange(n)
    columns = [idx, n - idx, idx / n, idx % 8 == 0, idx % 4 == 0,
               idx % 16 == 0, idx % 32 == 0, np.full(n, n)]
    for width in (1, 2, 4, 8, 16):
        delta = _changes(feats, width)
        strength = np.abs(delta).mean(axis=1)
        columns.extend([strength, delta.mean(axis=1), delta[:, 0], delta[:, -4:].mean(axis=1),
                        strength / (strength.mean() + .001), np.roll(strength, 1), np.roll(strength, -1)])
        columns.extend(_changes(scaled, width).T)
        columns.append(_changes(lead[:, None], width)[:, 0])
        # Strong transitions one or two phrases apart reinforce one another.
        for distance in (8, 16):
            support = np.zeros(n)
            for gap in (distance, 2 * distance):
                support[gap:] += strength[:-gap]
                support[:-gap] += strength[gap:]
            columns.append(support)
    columns.extend(scaled.T)
    columns.extend([feats.mean(axis=1), lead])

    # Adapt to the tempo, rhythmic density and tonal balance of the actual mix.
    # Paths, genre labels, cue tags and the DJ's edits are never inputs.
    columns.extend(np.full(n, value) for value in
                   (bar_seconds, *scaled.mean(axis=0), *scaled.std(axis=0), lead.std()))
    bands = np.column_stack([feats[:, 0], feats[:, 1:4].mean(axis=1), feats[:, 4:10].mean(axis=1),
                             feats[:, 10:].mean(axis=1), scaled, lead])
    normalized = (bands - bands.mean(axis=0)) / np.maximum(bands.std(axis=0), .05)
    columns.extend(normalized.T)
    for width in (1, 4, 8):
        change = _changes(normalized, width)
        amount = np.abs(change).mean(axis=1)
        columns.extend([amount, np.abs(change[:, 4:7]).mean(axis=1), np.abs(change[:, :4]).mean(axis=1)])
        # Compare this transition against other candidates in the same track.
        columns.append(np.searchsorted(np.sort(amount), amount) / n)
        columns.append(np.maximum(0, amount - np.maximum(np.roll(amount, 1), np.roll(amount, -1))))
    # A return of a familiar passage is a useful mix point. Compare four-bar
    # windows over both rhythm and tone, excluding neighbouring / partial ones.
    span = 4
    windows = np.lib.stride_tricks.sliding_window_view(normalized, span, axis=0)
    windows = windows.reshape(len(windows), -1)
    distances = np.full(n, np.inf)
    for gap in (8, 16, 24, 32, 48, 64, 80, 96):
        if gap >= len(windows):
            continue
        error = np.abs(windows[gap:] - windows[:-gap]).mean(axis=1)
        distances[gap:len(windows)] = np.minimum(distances[gap:len(windows)], error)
        distances[:len(error)] = np.minimum(distances[:len(error)], error)
    distances[~np.isfinite(distances)] = 1.
    columns.extend([distances, _changes(distances[:, None], span)[:, 0]])
    return np.column_stack(columns)


@lru_cache(maxsize=1)
def _sequence_weights():
    with np.load(Path(__file__).with_name("cue_sequence.npz"), allow_pickle=False) as weights:
        return dict(weights)


def _sequence_logits(rows: np.ndarray) -> np.ndarray:
    """Evaluate the temporal convolutions offline. No torch runtime in the player."""
    model = _sequence_weights()
    x = np.clip((rows.astype(np.float32) - model["mean"]) / model["std"], -5, 5)
    for i, gap in enumerate((0, 1, 2, 4, 8, 16)):
        kernels = model[f"w{i}"]
        y = x @ kernels[len(kernels) // 2] + model[f"b{i}"]
        if gap:
            y[gap:] += x[:-gap] @ kernels[0]
            y[:-gap] += x[gap:] @ kernels[2]
        np.maximum(y, 0, out=y)
        x = x + y if gap else y
    return x @ model["out"] + model["bias"]


def _pad_scores(feats: np.ndarray, scaled: np.ndarray, lead: np.ndarray, bar_seconds: float) -> np.ndarray:
    from .cue_rank_weights import BASE, TREES

    rows = _pad_features(feats, scaled, lead, bar_seconds)
    logits = np.full(len(rows), BASE)
    for i, row in enumerate(rows):
        for tree in TREES:
            node = tree[0]
            while isinstance(node, tuple):
                feature, threshold, left, right = node
                node = tree[left if row[feature] <= threshold else right]
            logits[i] += node
    sequence = _sequence_logits(rows)
    combined = .65 * sequence + .35 * logits
    return 1 / (1 + np.exp(-np.clip(combined, -40, 40)))


def _rank_boundaries(starts: np.ndarray, feats: np.ndarray, duration: float,
                     roles: np.ndarray | None, lead: np.ndarray | None) -> list[tuple[float, int, str]]:
    from .auto_cue_weights import MODEL

    n = len(starts)
    # Compare the actual bar with the surrounding phrase. An isolated fill tends to cancel
    # across the longer windows, while a sustained change stays visible at all three scales.
    short, medium, long = (_changes(feats, span) for span in (2, 4, 8))
    contrast = np.abs(short).mean(axis=1) * .45 + np.abs(medium).mean(axis=1) * .35 + np.abs(long).mean(axis=1) * .20
    sections = {}
    if roles is not None and n >= 16:
        scaled = np.clip(roles / np.maximum(np.percentile(roles, 90, axis=0), 1e-5), 0, 1.5)
        role_delta = _changes(scaled, 4)
        rhythm = np.abs(role_delta).mean(axis=1)
        contrast += .65 * rhythm
        # A sustained loss/return of kicks also matters when the bass or claps
        # continue through the breakdown. Ignore fills lasting less than four bars.
        events = structure(roles)[1:]
        pulse = _without_fills(scaled[:, 0] >= .32)
        for start, length, value in _runs(pulse):
            back = start + length
            if value or length < 4 or start < 4 or back + 4 > n:
                continue
            if pulse[start-4:start].sum() < 3 or pulse[back:back+4].sum() < 3:
                continue
            for edge, label in ((start, "break"), (back, "drop")):
                if not any(abs(edge - i) < 4 for i, _, _ in events):
                    events.append((edge, label, ROLE_WEIGHT[label] - 6))
        for at, kind, weight in events:
            # A fill may shift the drum detector. Only move if a nearby transition is stronger.
            if kind in ("outro", "break"):
                nearby = range(max(2, at - 2), min(n - 2, at + 3))
                # Prefer a sustained loss of rhythm over a short fill.
                delta = role_delta.mean(axis=1)
                evidence = contrast - delta
                origin = at
                at = max(nearby, key=lambda i: evidence[i] * (1 + .12 * (i % 4 == 0) + .15 * (i == origin)), default=at)
            # Prefer the neighbouring phrase line if the transition is already
            # audible there. A clean off-phrase onset keeps its original bar.
            target = round(at / PHRASE_BARS) * PHRASE_BARS
            if 4 <= target < n - 3 and 0 < abs(at - target) <= 2:
                band = 1 if kind in ("bassin", "drop", "outro") else 0
                sign = -1 if kind in ("break", "outro") else 1
                jump = sign * np.diff(scaled[:, band], prepend=scaled[0, band])
                sharp = jump[at] > .45 and jump[at] > jump[target] + .25
                if not sharp and (contrast[target] >= .72 * contrast[at] or jump[target] > .22):
                    at = target
            if weight > sections.get(at, ("", 0))[1]:
                sections[at] = (kind, weight)
    lead_in = np.zeros(n, dtype=bool)
    if lead is not None:
        rise = _changes(lead[:, None], 4)[:, 0]
        lead_in = (rise > max(.26, 1.05 * lead.std())) & (_changes(lead[:, None], 2)[:, 0] > .12)
        contrast += .35 * np.maximum(0, rise)
    scale = max(float(np.percentile(contrast, 85)), .12)
    peaks = np.flatnonzero((contrast >= np.roll(contrast, 1)) & (contrast >= np.roll(contrast, -1)) & (contrast > scale * .65))
    phase = _phrase_phase(contrast, peaks, scale)
    options = set(range(4, n - 3, 4)) | set(sections) | set(peaks.tolist())
    pad = None
    if n >= 32 and roles is not None and lead is not None:
        pad = _pad_scores(feats, scaled, lead, float(starts[1] - starts[0]))
        options.update(np.flatnonzero(pad >= PHRASE_MIN).tolist())
    options = sorted(i for i in options if 2 <= i <= n - (4 if pad is not None else min(8, max(4, n // 20))) and starts[i] < duration)
    if not options:
        return []
    features = np.array([boundary_features(feats, i) for i in options])
    logits = ((features - MODEL["mean"]) / MODEL["std"]) @ MODEL["w"] + MODEL["b"]
    ranked = []
    for at, logit in zip(options, logits):
        kind, weight = sections.get(at, (None, 0))
        strength = contrast[at] / scale
        likely = pad is not None and pad[at] >= PHRASE_MIN
        if (strength < .30 and not likely) or contrast[at] < .055:
            continue
        # The learned model was trained on eight-bar lines. Other positions need
        # more local evidence, especially inside fills and the final fade.
        score = np.clip(logit, -3, 3) + 1.35 * min(strength, 2)
        score += 1.3 if at % 8 == phase[at] else -.65 if at % 4 == 0 else -2.2
        if at % 8 == 0:
            score += .85
        elif at % 8 != phase[at]:
            score -= .7
        if at % 8 and at % 8 != phase[at] and strength < .8 and kind is None and not likely:
            continue
        if kind in ("beatin", "bassin", "drop", "break", "outro"):
            score += (weight - 55) / 18
            # The first sustained pulse or bassline is useful even on an
            # irregular phrase. Do not let a generic nearby pad displace it.
            if kind in ("beatin", "bassin") and strength >= .55:
                score = max(score, 4.5)
            elif kind == "drop" and role_delta[at].mean() > .3:
                score = max(score, 2.8)
        elif kind == "build" and medium[at].mean() <= 0:
            kind = None
        if lead_in[at] and kind in (None, "build"):
            kind = "lead"
            score += .8
        # A one-bar pickup can peak just before the new phrase. Prefer the
        # phrase onset if it also carries the change. Keep isolated entries.
        line = round(at / PHRASE_BARS) * PHRASE_BARS
        if not likely and kind in (None, "lead") and abs(line - at) == 1 and 0 < line < n - 3:
            if contrast[line] >= .55 * contrast[at] and (kind is None or lead_in[line]):
                continue
        if not likely and kind in (None, "lead") and any(abs(at - i) < 4 and sections[i][0] != "build" and
                                        contrast[i] >= .75 * contrast[at] for i in sections):
            continue
        if kind in ("break", "drop") and at % PHRASE_BARS == 0:
            score = max(score, 2.2)
        if not likely and (score < .45 or (kind is None and strength < .45)):
            continue
        if kind is None:
            kind = "lift" if medium[at].mean() > .08 else "down" if medium[at].mean() < -.08 else "phrase"
        if pad is not None:
            priority = float(pad[at])
            # An entry can use a spare pad, but its label alone should never
            # outrank a more confident transition. Other sections stay visible
            # on the phrase strip even when the model would leave the pad free.
            if ((kind in ("beatin", "bassin") and strength >= .55)
                    or (kind == "lead" and rise[at] > .5)
                    or (kind == "outro" and strength >= 1 and score >= 2.2)):
                priority = max(priority, PAD_MIN)
            score = priority if priority >= PAD_MIN else -.5 + .02 * min(float(score), 10)
        ranked.append((score, at, kind))
    return sorted(ranked, reverse=True)


def phrase_map(starts: np.ndarray, feats: np.ndarray, duration: float, roles: np.ndarray | None = None,
               lead: np.ndarray | None = None) -> list[dict[str, Any]]:
    """Contiguous musical sections. All boundaries are useful for navigation, only eight get pads."""
    n = len(starts)
    if not n:
        return []
    chosen = {0: ("intro", 100.)}
    if n >= 8:
        for score, at, kind in _rank_boundaries(starts, feats, duration, roles, lead):
            if kind == "lead" and any(k == "lead" and abs(at - i) < 16 for i, (k, _) in chosen.items()):
                continue
            gap = MIN_GAP_BARS
            if kind in ("beatin", "bassin"):
                gap = 2
            elif kind in ("break", "drop", "lead", "outro") or (roles is not None and lead is not None and score >= 0):
                gap = 4
            if all(abs(at - other) >= gap for other in chosen):
                chosen[at] = (kind, float(score))
    pads = set(sorted((i for i in chosen if chosen[i][1] >= 0), key=lambda i: -chosen[i][1])[:MAX_CUES])
    cuts = sorted(chosen)
    phrases = []
    for at, end in zip(cuts, cuts[1:] + [n]):
        kind = chosen[at][0]
        if phrases and kind == phrases[-1]["kind"] and kind in ("break", "drop"):
            kind = "down" if kind == "break" else "lift"
        phrases.append({"kind": kind, "start": round(float(starts[at]), 3),
                        "end": round(float(starts[end] if end < n else duration), 3),
                        "bars": end - at, "pad": at in pads})
    return phrases


def cues_from_phrases(phrases: list[dict[str, Any]]) -> list[dict[str, Any]]:
    cues = []
    for phrase in phrases:
        if phrase["pad"]:
            kind = phrase["kind"]
            cues.append({"num": len(cues), "kind": kind, "name": NAMES[kind], "time": phrase["start"], "color": list(COLORS[kind])})
    return cues


def place_cues(starts: np.ndarray, feats: np.ndarray, duration: float, roles: np.ndarray | None = None,
               lead: np.ndarray | None = None) -> list[dict[str, Any]]:
    return cues_from_phrases(phrase_map(starts, feats, duration, roles, lead))


def analyze(session, samples: np.ndarray, cancel=None, *, tempo_only=False, peak_cache=None) -> dict[str, Any] | None:
    """Mono 22050 Hz samples -> grid and cues; None when the track has no steady beat to build on."""
    duration = samples.size / SAMPLE_RATE
    spect = log_mel(samples)
    def detect():
        beat_logits, downbeat_logits = track_logits(session, spect, cancel)
        return pick_peaks(beat_logits), pick_peaks(downbeat_logits)

    beats, downbeats = peak_cache(detect) if peak_cache else detect()
    if cancel:
        cancel()
    grid = fit_grid(beats, downbeats)
    if not grid:
        return None
    grid = first_downbeat(grid, beats, spect)
    if tempo_only:
        bar = grid["beatsPerBar"] * 60 / grid["bpm"]
        count = len(np.arange(grid["firstBeat"], duration - bar / 2, bar))
        return refine_grid(samples, grid, count)
    starts, feats = bar_bands(spect, grid, duration)
    if cancel:
        cancel()
    lead = lead_profile(spect, starts, grid["beatsPerBar"] * 60 / grid["bpm"])
    # Keep the feature windows on the model's original 20 ms frame grid.
    # Apply the finer PCM timing to all output positions together.
    roles = bar_roles(spect, grid, duration)
    grid = refine_grid(samples, grid, len(starts))
    starts = grid["firstBeat"] + np.arange(len(starts)) * (grid["beatsPerBar"] * 60 / grid["bpm"])
    phrases = phrase_map(starts, feats, duration, roles, lead)
    return {**grid, "cues": cues_from_phrases(phrases), "phrases": phrases, "beats": int(beats.size), "version": VERSION}


# ---- Rekordbox XML --------------------------------------------------------------------------------------------------------------
def rekordbox_location(path: str) -> str:
    """C:\\Music\\a b.mp3 -> file://localhost/C:/Music/a%20b.mp3 (the form Rekordbox writes and reads)."""
    normalized = str(path).replace(chr(92), "/")
    if normalized[1:3] != ":/":
        normalized = str(Path(normalized).resolve())
    return "file://localhost/" + quote(normalized.lstrip("/"), safe="/:")


# Rekordbox writes the key as a note with sharps ("C#m", "F#"); Mixed In Key's Camelot code goes into the comment instead
_CAMELOT_NOTES = {
    "1A": "G#m", "2A": "D#m", "3A": "A#m", "4A": "Fm", "5A": "Cm", "6A": "Gm", "7A": "Dm", "8A": "Am", "9A": "Em", "10A": "Bm", "11A": "F#m", "12A": "C#m",
    "1B": "B", "2B": "F#", "3B": "C#", "4B": "G#", "5B": "D#", "6B": "A#", "7B": "F", "8B": "C", "9B": "G", "10B": "D", "11B": "A", "12B": "E",
}


def camelot_to_note(key: str) -> str:
    return _CAMELOT_NOTES.get(key.strip().upper().replace(" ", ""), key)


_MIK_COMMENT = re.compile(r"^\s*(?:1[0-2]|[1-9])[AB](?:\s*-\s*Energy\s*\d{1,2})?\s*(?:-\s*)?", re.IGNORECASE)


def _apply_track(node: ElementTree.Element, track: dict[str, Any], memory_cues: bool) -> None:
    """What the program knows about a track goes into its Rekordbox entry the way Mixed In Key writes it:
    BPM, key (Camelot, also at the start of the comment with the energy), genre, beat grid, hot cues A-H and memory cues."""
    bpm = track.get("bpm")
    if bpm:
        tempo = f"{float(bpm):.3f}".removesuffix("0")
        node.set("AverageBpm", tempo)
    if track.get("key"):
        node.set("Tonality", camelot_to_note(str(track["key"])))
    if track.get("genre"):
        node.set("Genre", str(track["genre"]))
    if track.get("key") or track.get("energy") is not None:
        head = str(track.get("key") or "")
        if track.get("energy") is not None:
            head = (head + " - " if head else "") + "Energy " + str(int(track["energy"]))
        rest = _MIK_COMMENT.sub("", node.get("Comments", "")).strip()
        node.set("Comments", head + (" - " + rest if rest else ""))
    if bpm and track.get("firstBeat") is not None and node.find("TEMPO") is None:  # a grid Rekordbox already has (maybe fixed by hand) stays
        node.insert(0, ElementTree.Element("TEMPO", Inizio="%.3f" % float(track["firstBeat"]), Bpm=tempo,
                                           Metro="%d/4" % int(track.get("beatsPerBar") or 4), Battito="1"))
    cues = track.get("cues") or []
    if not cues:
        return
    times = [float(cue["time"]) for cue in cues[:MAX_CUES]]
    for mark in node.findall("POSITION_MARK"):
        number = int(mark.get("Num", "-1"))
        # hot cues are replaced; a memory cue is replaced only where ours lands, the DJ's own memory cues stay
        if number >= 0 or (memory_cues and any(abs(float(mark.get("Start", "-9")) - time) < 0.05 for time in times)):
            node.remove(mark)
    for cue in cues[:MAX_CUES]:
        red, green, blue = (int(part) for part in cue.get("color") or (40, 226, 20))
        mark = {"Name": str(cue.get("name") or ""), "Type": "0", "Start": "%.3f" % float(cue["time"])}
        ElementTree.SubElement(node, "POSITION_MARK", {**mark, "Num": str(int(cue["num"])), "Red": str(red), "Green": str(green), "Blue": str(blue)})
        if memory_cues:
            ElementTree.SubElement(node, "POSITION_MARK", {**mark, "Num": "-1"})


# Control characters XML 1.0 forbids. Rekordbox and exporters (rbxport) let them through from track tags (a BEL, \x07, sat in a comment
# of the owner's 9,574-track collection) and a strict parser then refused the whole file; they carry no text, so they are dropped.
XML_FORBIDDEN_BYTES = re.compile(rb"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def update_rekordbox_xml(xml: bytes | None, tracks: list[dict[str, Any]], memory_cues: bool = True) -> tuple[bytes, int, int]:
    """One Rekordbox XML for everything: a new collection when xml is None, otherwise the given collection (exported by Rekordbox,
    or written by the program before) with each of our tracks updated in place. A track is found by its file path, or by its size and
    format; a track the collection does not have yet is added. Playlists and everything we do not know stay as they are.
    Returns the new file, how many tracks were updated and how many added."""
    if xml:
        root = ElementTree.fromstring(XML_FORBIDDEN_BYTES.sub(b"", xml))
        if root.tag != "DJ_PLAYLISTS" or root.find("COLLECTION") is None:
            raise ValueError("Это не файл коллекции Rekordbox (нет DJ_PLAYLISTS / COLLECTION).")
    else:
        root = ElementTree.Element("DJ_PLAYLISTS", Version="1.0.0")
        ElementTree.SubElement(root, "PRODUCT", Name="O.A. Engine", Version="1.0", Company="O.A. Engine")
        ElementTree.SubElement(root, "COLLECTION", Entries="0")
        playlists = ElementTree.SubElement(root, "PLAYLISTS")
        ElementTree.SubElement(playlists, "NODE", Type="0", Name="ROOT", Count="0")
    collection = root.find("COLLECTION")
    nodes = collection.findall("TRACK")
    by_path = {rekordbox_path(node.get("Location", "")): node for node in nodes}
    by_size: dict[tuple[int, str], list[ElementTree.Element]] = {}
    for node in nodes:
        by_size.setdefault((int(node.get("Size") or 0), Path(rekordbox_path(node.get("Location", ""))).suffix), []).append(node)
    next_id = max([int(node.get("TrackID") or 0) for node in nodes] + [0]) + 1
    updated = added = 0
    for track in tracks:
        own = rekordbox_path(rekordbox_location(track["path"]))
        # the original first when the collection has it: the DJ database copy (server.py) is meant only for tracks Rekordbox does not know
        node = by_path.get(rekordbox_path(rekordbox_location(track["original"]))) if track.get("original") else None
        node = node if node is not None else by_path.get(own)
        size = int(track.get("size") or 0)
        if node is None and size > 0:
            same = by_size.get((size, Path(own).suffix), [])
            node = same[0] if len(same) == 1 else None
        if node is None:
            attrs = {"TrackID": str(next_id), "Name": str(track.get("title") or Path(track["path"]).stem), "Artist": str(track.get("artist") or ""),
                     "Kind": Path(track["path"]).suffix.lstrip(".").upper() + " File", "Location": rekordbox_location(track["path"])}
            if size:
                attrs["Size"] = str(size)
            if track.get("duration"):
                attrs["TotalTime"] = str(int(float(track["duration"])))
            node = ElementTree.SubElement(collection, "TRACK", attrs)
            by_path[own] = node
            next_id += 1
            added += 1
        else:
            updated += 1
        _apply_track(node, track, memory_cues)
    collection.set("Entries", str(len(collection.findall("TRACK"))))
    ElementTree.indent(root)
    return b'<?xml version="1.0" encoding="UTF-8"?>\n' + XML_FORBIDDEN_BYTES.sub(b"", ElementTree.tostring(root, encoding="utf-8")), updated, added


def rekordbox_path(location: str) -> str:
    """file://localhost/C:/Music/a%20b.mp3 -> c:/music/a b.mp3 as a Windows path (lower case, for comparing; Windows paths ignore case)."""
    parts = urlsplit(location)
    path = unquote(parts.path or "")
    if len(path) > 2 and path[0] == "/" and path[2] == ":":  # /C:/Music -> C:/Music
        path = path[1:]
    return str(Path(path)).lower()
