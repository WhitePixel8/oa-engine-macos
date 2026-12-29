"""Private offline style model. No file paths, artists, source hints or folders as features."""
from functools import lru_cache
import threading
from pathlib import Path
import os
import numpy as np

VERSION = 2
EPS = 1e-8


def model_path():
    base = Path(os.getenv("LOCALAPPDATA") or Path.home() / "AppData/Local")
    return base / "THE ROLL" / "genre-v2.npz"


def features(profile, bpm=None):
    p = profile or {}
    values = [bpm or p.get("groove", {}).get("tempo")]
    for name, keys in (
        ("kick", "attackMs durationMs strength"), ("bass", "subShare offbeat onKick"),
        ("percussion", "syncopation tripletShare shakerActivity handDrumFlux"),
        ("groove", "pulse swingPhase kickLock"), ("melody", "prominence harmonicChange"),
        ("energy", "dynamicRangeDb rmsDb"), ("soundDesign", "brightness textureChange")
    ):
        values.extend(p.get(name, {}).get(key) for key in keys.split())
    values.extend(p.get("groove", {}).get("pattern", [None]*8))
    values.extend(p.get("soundDesign", {}).get("bandShares", [None]*7))
    events = p.get("structure", [])
    for kind in ("drop", "breakdown", "build-up"):
        values.append(sum(e["type"] == kind for e in events)/len(events) if events else None)
    return np.asarray(values, dtype=float)


def unit(x):
    return x / np.maximum(np.linalg.norm(x, axis=-1, keepdims=True), EPS)


def transform(model, audio, dsp):
    v = unit(audio-model["center"])
    z = np.clip((dsp-model["mean"])/model["std"], -3, 3)
    z = np.nan_to_num(z)
    return v, z


def kernel(v, z, ref, aux):
    # Tempo is reliable more often than the remaining acoustic descriptors.
    cos = np.clip(v @ ref.T, -1, 1)
    tempo = np.exp(-.5*((z[:, :1]-aux[:, 0])/.48)**2)
    rhythm = z[:, 1:] @ aux[:, 1:].T / (z.shape[1]-1)
    return .65*cos + .35*cos**2 + .11*tempo + .11*rhythm + .12*tempo*cos + .2


def fit(audio, dsp, labels, secondary, weights, families, *, mask_missing=True):
    from collections import Counter
    good = np.isfinite(dsp)
    mean = np.nansum(dsp, axis=0) / np.maximum(1, good.sum(0))
    std = np.sqrt(np.nansum((dsp-mean)**2, axis=0)/np.maximum(1, good.sum(0)))
    std[0] = max(4, std[0])
    model = dict(version=VERSION, center=audio.mean(0), mean=mean, std=np.maximum(std,.001))
    v,z = transform(model,audio,dsp)
    model.update(ref=v,aux=z)
    classes = np.unique(labels)
    # A second tag is learned from explicitly annotated pairs only.
    sec = np.array(sorted(k for k,n in Counter(secondary).items() if k and n>=3),dtype=str)
    groups = np.unique(families)
    y = np.equal.outer(labels,classes).astype(float)
    sy = np.equal.outer(secondary,sec).astype(float)
    fy = np.equal.outer(families,groups).astype(float)
    if len(v) > 2500:
        # Nyström ridge regression. All rows contribute, with bounded working memory.
        rng = np.random.default_rng(1476)
        indices = rng.choice(len(v), 1800, replace=False)
        ref, aux = v[indices], z[indices]
        model.update(ref=ref, aux=aux)
        prior = .48*kernel(ref,aux,ref,aux) + np.eye(len(ref))*1e-7
        def solve(rows, targets):
            lhs = prior.copy()
            rhs = np.zeros((len(ref),targets.shape[1]))
            for start in range(0,len(rows),512):
                j = rows[start:start+512]
                k = kernel(v[j],z[j],ref,aux)
                kt = k.T * weights[j]
                lhs += kt @ k
                rhs += kt @ targets[j]
            return np.linalg.solve(lhs,rhs)
        coef = solve(np.arange(len(v)),np.hstack((y,sy,fy)))
        if mask_missing and len(sec):
            annotated = np.flatnonzero([bool(s) for s in secondary])
            coef[:,len(classes):len(classes)+len(sec)] = solve(annotated,sy)
    else:
        gram = kernel(v,z,v,z)
        regularized = gram + np.diag(.48/weights)
        coef = np.linalg.solve(regularized,np.hstack((y,sy,fy)))
        if mask_missing and len(sec):
            # An absent annotation is unknown, not evidence against every subgenre.
            annotated = np.flatnonzero([bool(s) for s in secondary])
            block = coef[:,len(classes):len(classes)+len(sec)]
            block[:] = 0
            block[annotated] = np.linalg.solve(regularized[np.ix_(annotated,annotated)], sy[annotated])
    family_counts = y.T @ fy
    model.update(classes=classes, second=sec, families=groups, coef=coef,
                 familyIndex=np.argmax(family_counts,axis=1),
                 counts=y.sum(0),pairs=y.T @ sy)
    return model


def predict(model, audio, dsp):
    v,z=transform(model,audio,dsp)
    scores=kernel(v,z,model["ref"],model["aux"]) @ model["coef"]
    a=len(model["classes"])
    b=a+len(model["second"])
    primary=scores[:,:a]
    family=scores[:,b:][:,model["familyIndex"]]
    # Shrink the prior advantage of common styles, without excluding minority classes.
    primary=primary/(model["counts"]+6)**.13 + .07*family
    return primary,scores[:,a:b]


def rank(model, scores, secondary):
    order=np.argsort(-scores)
    strengths=np.exp((scores-scores.max())*9)
    strengths/=strengths.sum()
    best=order[0]
    top=[dict(genre=str(model["classes"][i]),score=round(float(strengths[i]),5),votes=1)
         for i in order[:5]]
    sub=""
    if len(secondary):
        pairs=model["pairs"][best]
        options=np.argsort(-(secondary+.06*pairs/max(1,model["counts"][best])))
        for i in options:
            if model["second"][i]!=top[0]["genre"] and pairs[i]>=1 and secondary[i]>.14:
                sub=str(model["second"][i])
                break
    margin=top[0]["score"]-(top[1]["score"] if len(top)>1 else 0)
    return dict(top=top,secondaryGenre=sub,relativeMargin=round(margin,5),
                confidence="medium" if margin>=.18 and model["counts"][best]>=8 else "low")


def describe(model, vector, profile):
    scores=(model["contrasts"] @ vector-model["contrastMean"])/model["contrastStd"]
    tags={str(k):round(float(x),2) for k,x in zip(model["pairsText"],scores)}
    profile["semanticZ"]=tags
    profile["vocals"].update(presence="likely" if tags["voice"]>1 else "unlikely" if tags["voice"]< -1 else "unknown")
    if tags["voice"]>1:
        profile["vocals"]["character"]="group" if tags["choir"]>1 else "spoken" if tags["speech"]>1 else "sung"


def read_model(path):
    with np.load(path,allow_pickle=False) as f:
        if int(f["version"])!=VERSION:
            raise ValueError("Incompatible genre model")
        model = {k:f[k] for k in f.files}
        if any(not np.isfinite(a).all() for a in model.values() if a.dtype.kind=="f"):
            raise ValueError("Недопустимые числа в модели.")
        return model


def analyze(samples, result, bpm=None, fingerprint=""):
    from .genre_acoustics import acoustic_profile
    profile=acoustic_profile(samples)
    if not profile or not result.get("embedding"):
        return
    result["acousticProfile"]=profile
    result["acousticFeatures"]=[float(x) if np.isfinite(x) else None for x in features(profile,bpm)]


def apply_model(model,result,bpm=None,fingerprint=""):
    profile=result["acousticProfile"]
    vector=np.asarray(result["embedding"])
    if "contrasts" in model:
        describe(model,vector,profile)
    windows=result.get("windowEmbeddings",[])
    audio=np.vstack([vector,*windows])
    dsp=np.tile(features(profile,bpm),(len(audio),1))
    primary,secondary=predict(model,audio,dsp)
    prediction=rank(model,primary[0],secondary[0])
    votes=np.argmax(primary[1:],axis=1)
    for item in prediction["top"]:
        item["votes"]=int(np.sum(model["classes"][votes]==item["genre"]))
    prediction["agreement"]=prediction["top"][0]["votes"]/max(1,len(votes))
    prediction["windows"]=len(windows)
    prediction["examples"]=len(model["ref"])
    if fingerprint and "fingerprints" in model:
        match=np.flatnonzero(model["fingerprints"]==fingerprint.split(":")[-1])
        if len(match):
            i=match[0]
            prediction["reference"]=dict(genre=str(model["known"][i]),
                secondary=str(model["knownSub"][i]), source=str(model["sources"][i]))
    result["offlineV2"]=prediction


def enrich(samples, result, bpm=None, fingerprint=""):
    """An absent or unreadable optional model cannot discard the base CLAP result."""
    import zipfile
    try:
        analyze(samples, result, bpm, fingerprint)
    except (ValueError, KeyError, OSError, IndexError, TypeError, EOFError, zipfile.BadZipFile) as error:
        result["offlineError"] = str(error)[:180]


_fit_lock = threading.Lock()


@lru_cache(maxsize=2)
def personal_model(store, stamp):
    rows = [x for x in store.load() if x.get("embedding") and x["kind"] in ("accepted","corrected")]
    if len(set(x["primary"] for x in rows)) < 2:
        return None
    labels = [x["primary"] for x in rows]
    dsp = np.array([x.get("features") or [x.get("bpm")]+[None]*37 for x in rows],dtype=float)
    return fit(unit(np.asarray([x["embedding"] for x in rows])),dsp,labels,
               [x.get("secondary","") for x in rows],np.ones(len(rows)),labels)


def classify(result, store, agent, bpm=None, fingerprint=""):
    """Both CLAP paths use this decision layer. Neither worker nor browser sees weights."""
    if not isinstance(result, dict) or not result.get("embedding") or not result.get("acousticProfile"):
        return result
    from payment.author_model import current
    import copy
    result=copy.deepcopy(result)
    author=current(agent)
    if author is not None:
        apply_model(author,result,bpm,fingerprint)
    if store.path.exists():
        try:
            with _fit_lock:
                own=personal_model(store,store.path.stat().st_mtime_ns)
        except (ValueError,OSError,KeyError,np.linalg.LinAlgError):
            own=None
        if own is not None:
            local=dict(result)
            apply_model(own,local,bpm,fingerprint)
            personal=local["offlineV2"]
            base=result.get("offlineV2")
            if not base or (not base.get("reference") and personal["confidence"]=="medium"):
                result["offlineV2"]=personal
    return result


def classify_job(snapshot, store, agent):
    track=snapshot.get("result")
    if not isinstance(track,dict) or not track.get("genreResult"):
        return snapshot
    result=classify(track["genreResult"],store,agent,(track.get("bpm") or {}).get("bpm"),track.get("fingerprint",""))
    updated={**track,"genreResult":result}
    events=[{**event,"result":updated} if event.get("result") and event.get("type")=="track_done" else event
            for event in snapshot.get("events",[])]
    return {**snapshot,"result":updated,"events":events}
