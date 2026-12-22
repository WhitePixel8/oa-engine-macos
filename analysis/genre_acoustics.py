"""Offline, mono 11.025 kHz. Instrument and section descriptors are estimates."""
import numpy as np

RATE = 11025
HOP = 256
FPS = RATE / HOP
EPS = 1e-9


def _ratio(a, b):
    return float(a / (b + EPS))


def _round(x):
    return round(float(x), 4)


def _rhythm(bands):
    # Phase is relative to the strongest recurring bass transient, not a bar marker.
    env = np.sqrt(bands[:, :2].sum(axis=1))
    attack = np.maximum(0, np.diff(env, prepend=env[0]))
    high = np.sqrt(bands[:, -1])
    hits = np.maximum(0, np.diff(high, prepend=high[0]))
    flux = attack / (attack.std()+EPS) + .35 * hits / (hits.std()+EPS)
    flux -= flux.mean()
    lags = np.arange(13, 36)
    corr = np.array([(flux[k:] * flux[:-k]).sum() for k in lags]) / ((flux**2).sum()+EPS)
    best = int(np.argmax(corr))
    lag = float(lags[best])
    if 0 < best < len(corr)-1:
        a, b, c = corr[best-1:best+2]
        lag += float(np.clip(.5*(a-c)/(a-2*b+c+EPS), -.5, .5))
    peaks = np.flatnonzero((attack > np.roll(attack,1)) & (attack >= np.roll(attack,-1))
                           & (attack > np.percentile(attack, 94)))
    peaks = peaks[(peaks > 4) & (peaks+12 < len(env))]
    if peaks.size:
        shapes = env[peaks[:,None] + np.arange(-3,13)]
        rise = np.argmax(shapes[:,3:7],axis=1)+1
        width = (shapes[:,3:] > .5*shapes[:,3:].max(axis=1)[:,None]).sum(axis=1)
        kick = dict(attackMs=_round(np.median(rise)*1000/FPS),
                    durationMs=_round(np.median(width)*1000/FPS),strength=_round(attack[peaks].mean()/(env.mean()+EPS)))
    else:
        kick = dict(attackMs=None,durationMs=None,strength=0)
    # Re-align every eight beats so an imprecise tempo does not smear offbeats.
    span = round(8*lag)
    size = len(env)//span
    if not size:
        return kick, {}, {}, {}
    def fold(values):
        return values[:size*span].reshape(size,span)
    phase = np.arange(span) % lag / lag
    angle = np.angle(fold(attack) @ np.exp(2j*np.pi*phase)) / (2*np.pi)
    pos = (phase[None,:]-angle[:,None])%1
    def share(v, mask):
        return _round(_ratio((fold(v)*mask).sum(),fold(v).sum()))
    off = (pos>.34)&(pos<.69)
    bass = dict(subShare=_round(_ratio(bands[:,0].sum(),bands[:,:3].sum())),
                offbeat=share(env,off),onKick=share(env,(pos<.14)|(pos>.86)))
    swing = _ratio((pos*off*fold(hits)).sum(),(off*fold(hits)).sum())
    percussion = dict(syncopation=share(hits,(pos>.14)&(pos<.86)),
                      tripletShare=share(hits,(abs(pos-1/3)<.05)|(abs(pos-2/3)<.05)),
                      shakerActivity=_round(_ratio(hits.mean(),high.mean())),
                      handDrumFlux=_round(_ratio(np.abs(np.diff(np.sqrt(bands[:,2]))).mean(),np.sqrt(bands[:,2]).mean())))
    groove = dict(tempo=_round(60*FPS/lag),pulse=_round(max(0,corr[best])),
                  swingPhase=_round(swing),kickLock=share(attack,(pos<.12)|(pos>.88)),
                  pattern=[_round(x) for x in np.histogram(pos,8,(0,1),weights=fold(hits))[0]/(fold(hits).sum()+EPS)])
    return kick,bass,percussion,groove


def _sections(bands):
    span = round(6*FPS)
    starts = np.arange(0,len(bands),span)
    means = np.add.reduceat(bands,starts,axis=0) / np.diff(np.r_[starts,len(bands)])[:,None]
    level = 10*np.log10(means.sum(axis=1)+EPS)
    low = 10*np.log10(means[:,:2].sum(axis=1)+EPS)
    quiet = np.median(low)-6
    result = []
    for i,s in enumerate(starts):
        if i == 0: kind='intro'
        elif i == len(starts)-1: kind='outro'
        elif low[i]-low[i-1]>5 and low[i]>=quiet: kind='drop'
        elif low[i+1]-low[i]>5 and level[i]>=level[i-1]: kind='build-up'
        elif low[i]<quiet: kind='breakdown'
        else: kind='groove'
        if not result or kind!=result[-1]['type']:
            result.append(dict(start=_round(s/FPS),type=kind))
    return result


def acoustic_profile(samples):
    x=np.asarray(samples,dtype=np.float32)
    if x.size<2*RATE or not np.isfinite(x).all() or np.max(abs(x))<1e-5:
        return None
    frames=np.lib.stride_tricks.sliding_window_view(x,512)[::HOP]
    window=np.hanning(512).astype('f')
    chunks=[]
    for i in range(0,len(frames),2048):
        power=abs(np.fft.rfft(frames[i:i+2048]*window))**2
        chunks.append(np.add.reduceat(power,[1,3,6,13,32,80,150],axis=1))
    bands=np.concatenate(chunks).astype(float)
    kick,bass,percussion,groove=_rhythm(bands)
    # Pitch-class motion over ~190 ms. A vocal-range ratio alone cannot identify a singer.
    tonal=x[:len(x)//2048*2048].reshape(-1,2048)
    bins=np.arange(24,300)
    pcs=np.round(69+12*np.log2(bins*RATE/2048/440)).astype(int)%12
    chroma=[]
    for i in range(0,len(tonal),512):
        mag=abs(np.fft.rfft(tonal[i:i+512]*np.hanning(2048)))[:,bins]
        chroma.append(np.stack([mag[:,pcs==p].sum(1) for p in range(12)],axis=1))
    ch=np.concatenate(chroma)
    ch/=ch.sum(1,keepdims=True)+EPS
    total=bands.sum(1)
    share=bands.sum(0)/(total.sum()+EPS)
    db=10*np.log10(total+EPS)
    return dict(version=1,kick=kick,bass=bass,percussion=percussion,groove=groove,
                melody=dict(prominence=_round(ch.max(1).mean()),harmonicChange=_round(abs(np.diff(ch,axis=0)).sum(1).mean())),
                vocals=dict(midrangeShare=_round(share[3:6].sum()),presence='unknown'),
                energy=dict(dynamicRangeDb=_round(np.percentile(db,90)-np.percentile(db,10)),
                            rmsDb=_round(10*np.log10(np.mean(x*x)+EPS))),
                structure=_sections(bands),
                soundDesign=dict(bandShares=[_round(y) for y in share],brightness=_round(share[-2:].sum()),
                                 textureChange=_round(abs(np.diff(bands/(total[:,None]+EPS),axis=0)).sum(1).mean())))
