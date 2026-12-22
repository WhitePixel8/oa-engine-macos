"""The only exchange format exposed by the app is the user's own feedback."""
from payment.genre_database import save
from payment.genre_example import validate_example

FORMAT = "oa-personal-genres"


def export_database(store):
    rows = store.load()
    if not rows:
        raise ValueError("Нет личных примеров для экспорта.")
    path = store.path.parent / "oa-personal-genres.json"
    save(path,dict(format=FORMAT, version=1, examples=rows),100*1024**2)
    return {"path":str(path), "count":len(rows)}


def install_database(store, payload):
    if (not isinstance(payload,dict) or payload.get("format") not in (None,FORMAT)
            or payload.get("version",1)!=1 or set(payload)-{"format","version","examples"}):
        raise ValueError("Выберите файл личного обучения.")
    rows = payload.get("examples")
    if not isinstance(rows,list) or not 1<=len(rows)<=5000:
        raise ValueError("Неверное количество личных примеров.")
    clean = [validate_example(row) for row in rows]
    return {"changed":store.merge(clean,importing=True)}
