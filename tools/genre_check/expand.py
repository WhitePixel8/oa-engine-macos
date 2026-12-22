import html, re, unicodedata
from pathlib import Path

def get_tempo(name,tag):
    match=re.search(r' - (\d{2,3})(?:\.\d+)?\.\w+$',name)
    value=match[1] if match else str(tag.get('bpm') or '')
    return int(value) if value.isdigit() and 40<=int(value)<=260 else None

def norm(s):
    s = unicodedata.normalize('NFKD', s.casefold().replace('æ', 'ae'))
    return ''.join(c for c in s if c.isalnum())

def matches(name, tag, x, *, unmarked=False):
    title = x['title'].split(' | Music')[0].split(' [')[0]
    local = re.sub(r'^(?:#\d+\s+|\d+[.-]\s*)', '', html.unescape(Path(name).stem))
    local = re.sub(r' - \d+[AB] - \d+$', '', local)
    local = re.sub(r'\s*\[[^\]]+\](?:\.aiff?|\.wav|\.mp3)?\s*$', '', local, flags=re.I)
    local = re.sub(r'(?:\.aiff?|\.wav|\.mp3| \(1\))\s*$', '', local, flags=re.I)
    if ' - ' not in title:
        return False
    local = local.replace('_',' ').replace(' – ',' - ')
    if ' - ' in local and unmarked:
        left,right = local.split(' - ',1)
        if tag.get('title') and norm(tag['title'])==norm(left):
            local = right+' - '+left
    # A numeric export suffix is ignored only if the embedded pair agrees.
    if tag.get('artist') and tag.get('title'):
        tagged = tag['artist']+' - '+tag['title']
        stripped = re.sub(r'\s+\d{6,10}\s*$', '', local)
        if norm(stripped)==norm(tagged) and norm(tagged)==norm(title):
            local = tagged
    # Some releases are exported as Artist_Title_Original_Mix_Label.
    # Require the whole string including any trailing label, never a prefix.
    compact = re.sub(r'^\d{1,2}\s+', '', local)
    label = re.search(r' \[([^\]]+)\]', x['title'])
    if ' - ' not in local and re.search(r'\b(?:original|extended)(?: mix)?\)?$', title, re.I):
        title = re.sub(r'\b(extended|original)\)$', r'\1 Mix)', title, flags=re.I)
        variants = {norm(title)}
        if label:
            variants.add(norm(title + ' ' + label[1]))
        if norm(local) in variants or norm(compact) in variants:
            local = title
    def identity(s):
        artists, mix = s.split(' - ', 1)
        names = set(map(norm, re.split(r',| & | [xX] | (?:feat|ft)\.? ', artists, flags=re.I)))
        def credit(match):
            names.add(norm(match[1]))
            return ''
        mix = re.sub(r'\((?:feat|ft)\.?\s+([^()]+)\)', credit, mix, flags=re.I)
        mix = re.sub(r'\b(extended|original)(?: mix)?\)?\s*$', r'\1 mix', mix, flags=re.I)
        return sorted(names), norm(mix)
    minute, second = map(int, x['length'].split(':'))
    bpm = get_tempo(name, tag)
    if ' - ' not in local:
        artist, track = tag.get('artist'), tag.get('title')
        if not artist or not track or not re.search(r'(?:mix|extended)\)$',track,re.I):
            return False
        tagged = artist+' - '+track
        if norm(local) not in {norm(track),norm(tagged)} or identity(title)!=identity(tagged):
            return False
        local = tagged
    if identity(title) != identity(local):
        # A bare filename can match only a standard Original Mix at the same
        # tempo and within one second. Never infer an Extended Mix or remix.
        if not (unmarked and re.search(r' \(Original Mix\)$',title,re.I)
                and identity(title)==identity(local.strip()+' (Original Mix)')
                and bpm==int(x['bpm']) and abs(minute*60+second-tag['duration'])<=1):
            return False
    return (bpm and abs(bpm-int(x['bpm'])) <= 2 and
            abs(minute*60+second-tag['duration']) <= 3 and
            re.fullmatch(r'https://www\.beatport\.com/track/[^/]+/\d+/?(?:\?.*)?', x['url']))

