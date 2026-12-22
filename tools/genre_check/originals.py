import re
from expand import norm

def key(s):
    return norm(re.sub(r'^(?:the )| \(\d+\)', '', s.strip(), flags=re.I))

def base(s):
    return key(re.split(r'\s+\(?(?:ft|feat|featuring)\b',s,flags=re.I)[0])

def artist_ok(a,b):
    return base(a.split(',')[0]) in {base(x) for x in re.split(r',| & | featuring | feat\.? ',b,flags=re.I)} or base(a)==base(b)

def recording(answers, artist, title, duration):
    hits={}
    conflicts=[]
    for answer in answers:
        if answer['score'] < .9:
            continue
        for r in answer.get('recordings',[]):
            if not r.get('duration') or abs(duration-r['duration'])>3:
                continue
            if not any(artist_ok(artist,a['name']) for a in r.get('artists',[])):
                continue
            name=r.get('title','')
            if re.search(r'\b(?:remix|edit|live|bootleg|instrumental|mashup|dub|extended|rework|karaoke|remaster\w*)\b',name,re.I):
                conflicts.append(name)
                continue
            plain=re.sub(r'\s*\((?:album|original|lp) (?:version|mix)\)$','',name,flags=re.I)
            plain=re.split(r' \(with ',plain,flags=re.I)[0]
            if base(plain)==base(title):
                hits[r['id']]=answer['score']
    if not hits or conflicts:
        return '',conflicts
    return max(hits,key=hits.get),[]

