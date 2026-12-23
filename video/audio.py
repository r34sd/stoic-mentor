"""Synthesises the intro's soundtrack (original, no samples). python audio.py out.wav"""
import sys, wave
import numpy as np
SR, D = 48000, 31
n = SR * D
t = np.arange(n) / SR
rng = np.random.default_rng(3)
mix = np.zeros((2, n))
ramp = lambda a, b: np.clip((t - a) / (b - a), 0, 1)
hz = lambda m: 440 * 2 ** ((m - 69) / 12)
# pad chords: start, end, midi notes, loudness
for a, b, notes, g in [(0, 7.9, [38, 45, 53, 57, 64], .6), (7.9, 11.7, [34, 46, 53, 57, 62], 1), (11.7, 15, [41, 48, 55, 57, 64], .6),
                       (15, 21.2, [36, 48, 52, 55, 62], .6), (21.2, 26.4, [34, 46, 53, 57, 60], .8), (26.4, 31, [41, 48, 53, 57, 67], 1)]:
    i, j = int(max(0, a - .5) * SR), int(min(D, b + 1.2) * SR)
    s = t[i:j]; env = np.clip((s - s[0]) / 1.4, 0, 1) ** 1.5 * np.clip((s[-1] - s) / 1.7, 0, 1)
    for k, m in enumerate(notes):
        for ch in (0, 1):
            for det in (-.0018, .0016):
                f, p = hz(m) * (1 + det * (1 + .4 * ch)), rng.uniform(0, 6.28)
                v = sum(np.sin(2 * np.pi * f * h * s + p * h) / h ** 2.1 for h in range(1, 6))
                mix[ch, i:j] += v * env * g * .035 * (1 + .25 * np.sin(s * .7 + k + ch))
# wind for the storm: band-shaped noise, calming as the second line lands
storm = ramp(.2, 2) * (1 - ramp(4.2, 7.2)) ** 1.5
fr = np.fft.rfftfreq(n, 1 / SR)
for ch in (0, 1):
    for c, w, r in ((320, 200, .5), (900, 500, 1.1)):
        w_ = np.fft.irfft(np.fft.rfft(rng.standard_normal(n)) * np.exp(-((fr - c) / w) ** 2), n)
        mix[ch] += w_ / w_.std() * storm * (.6 + .4 * np.sin(t * r + ch)) * .035
# soft bells and low hits on the cuts
def hit(at, m, g, decay, harm=((1, 1), (2.01, .35), (3.9, .12))):
    s = t[int(at * SR):] - at
    v = sum(a * np.sin(2 * np.pi * hz(m) * h * s) * np.exp(-s / decay * h ** .5) for h, a in harm) * np.clip(s / .006, 0, 1)
    pan = rng.uniform(.4, .6); mix[0, -len(s):] += v * g * (1 - pan) * 2; mix[1, -len(s):] += v * g * pan * 2
for at, m, g in [(4.4, 69, .05), (8, 74, .07), (8.35, 81, .04), (12.4, 72, .04), (15.05, 76, .04), (21.7, 65, .06), (22.7, 69, .06), (23.7, 72, .06), (26.6, 77, .07), (27.2, 72, .045), (28, 81, .04)]:
    hit(at, m, g, 1.3)
for at, m in [(7.95, 34), (26.5, 29)]:
    hit(at, m, .3, 1.1, ((1, 1), (2, .25)))
# reverb
L = int(2.8 * SR); size = 2 ** int(np.ceil(np.log2(n + L)))
for ch in (0, 1):
    ir = rng.standard_normal(L) * np.exp(-np.arange(L) / SR / .6); ir = np.convolve(ir, np.ones(12) / 12, 'same'); ir /= np.sqrt((ir ** 2).sum())
    mix[ch] += .4 * np.fft.irfft(np.fft.rfft(mix[ch], size) * np.fft.rfft(ir, size), size)[:n]
mix *= ramp(0, .4) * (1 - ramp(29.2, 30.95)) ** 1.3
mix *= .8 / np.abs(mix).max()
with wave.open(sys.argv[1], "wb") as f:
    f.setnchannels(2); f.setsampwidth(2); f.setframerate(SR)
    f.writeframes((mix.T * 32767).astype("<i2").tobytes())
