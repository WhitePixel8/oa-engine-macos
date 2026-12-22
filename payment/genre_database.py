"""Offline 2 exchange format. The account server needs only the standard library."""
import ast
import base64
import gzip
import hashlib
import io
import json
import math
import os
import re
import struct
import tempfile
import zipfile
from pathlib import Path

FORMAT = "oa-genre-database"
LIMIT = 40 * 1024**2


def encode(raw):
    return {"sha256": hashlib.sha256(raw).hexdigest(), "data": base64.b64encode(raw).decode("ascii")}


def decode(block):
    raw = base64.b64decode(block["data"], validate=True)
    if not raw or hashlib.sha256(raw).hexdigest() != block["sha256"]:
        raise ValueError("Контрольная сумма базы не совпадает.")
    return raw


def inspect_model(raw):
    # Inspect NPY headers before any allocation by numpy. Never extract archive paths.
    shapes, arrays = {}, {}
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        files = archive.infolist()
        if len(files) != 21 or sum(f.file_size for f in files) > 96 * 1024**2:
            raise ValueError("Недопустимый размер модели.")
        for entry in files:
            if entry.compress_type not in (0, 8) or entry.flag_bits & 1:
                raise ValueError("Недопустимый архив.")
            name = entry.filename.removesuffix(".npy")
            buf = archive.read(entry)
            if entry.filename != name + ".npy" or buf[:8] != b"\x93NUMPY\x01\x00":
                raise ValueError("Неверный формат массива.")
            end = 10 + int.from_bytes(buf[8:10], "little")
            if end > 4096:
                raise ValueError("Неверный заголовок.")
            header = ast.literal_eval(buf[10:end].decode("ascii").strip())
            shape, dtype = header["shape"], header["descr"]
            if not isinstance(shape, tuple) or len(shape)>2 or any(type(x)!=int or not 0<=x<=50000 for x in shape):
                raise ValueError("Неверные размеры модели.")
            if name in {"classes","second","families","fingerprints","known","knownSub","sources","pairsText"}:
                if not re.fullmatch(r"<U[1-9]\d{0,2}", dtype):
                    raise ValueError("Неверный формат меток.")
                width = 4 * int(dtype[2:])
            else:
                expected = "<i8" if name in {"version","familyIndex"} else "<f4" if name=="contrasts" else "<f8"
                if dtype != expected:
                    raise ValueError("Неверный тип параметров.")
                width = int(dtype[2:])
            if end + math.prod(shape)*width != len(buf):
                raise ValueError("Неполный массив модели.")
            shapes[name] = shape
            if name in {"version","familyIndex","pairsText","fingerprints","std","contrastStd"}:
                arrays[name] = buf[end:]
    n,c,s,g,k,t = [shapes[key][0] for key in ("ref","classes","second","families","fingerprints","pairsText")]
    if not min(n,c,g,k,t) or shapes != dict(version=(),center=(512,),mean=(38,),std=(38,),ref=(n,512),
            aux=(n,38),classes=(c,),second=(s,),families=(g,),coef=(n,c+s+g),familyIndex=(c,),
            counts=(c,),pairs=(c,s),fingerprints=(k,),known=(k,),knownSub=(k,),sources=(k,),
            pairsText=(t,),contrasts=(t,512),contrastMean=(t,),contrastStd=(t,)):
        raise ValueError("Несовместимая структура модели.")
    if arrays["version"] != struct.pack("<q",2) or any(not 0<=i<g for i, in struct.iter_unpack("<q",arrays["familyIndex"])):
        raise ValueError("Несовместимая версия модели.")
    for key in ("std","contrastStd"):
        if any(not x>0 for x, in struct.iter_unpack("<d", arrays[key])):
            raise ValueError("Неверный масштаб модели.")
    def strings(key,count):
        data = arrays[key].decode("utf-32-le")
        size = len(data)//count
        return {data[i:i+size].rstrip("\0") for i in range(0,len(data),size)}
    ids = strings("fingerprints",k)
    if len(ids)!=k or any(not re.fullmatch("[0-9a-f]{64}", h) for h in ids) or not {"voice","choir","speech"} <= strings("pairsText",t):
        raise ValueError("Неверный каталог.")
    return dict(examples=n,styles=c,recordings=k), ids


def validate(doc):
    try:
        if doc.get("format") != FORMAT or doc["version"] != 2:
            raise ValueError("Выберите экспорт базы Offline 2.")
        examples = doc["examples"]
        if not isinstance(examples,list) or len(examples)>5000:
            raise ValueError("Неверное число правок.")
        from .genre_example import validate_example
        result = dict(format=FORMAT, version=2, examples=[validate_example(x) for x in examples])
        if "model" in doc:
            model = doc["model"]
            info, ids = inspect_model(decode(model))
            result["model"] = dict(**info,sha256=model["sha256"],data=model["data"])
            if "training" in doc:
                training = doc["training"]
                with gzip.GzipFile(fileobj=io.BytesIO(decode(training))) as stream:
                    data = stream.read(64*1024**2+1)
                if len(data)>64*1024**2:
                    raise ValueError("Слишком большой набор обучения.")
                rows = json.loads(data)
                if (rows["model"]!=model["sha256"] or len(rows["rows"])!=info["examples"]
                        or len({r["id"] for r in rows["rows"]})!=info["examples"]
                        or any(r["id"] not in ids or len(r["vector"])!=512 or not r["label"] for r in rows["rows"])):
                    raise ValueError("Набор обучения не соответствует модели.")
                result["training"] = dict(sha256=training["sha256"],data=training["data"])
        elif not examples or "training" in doc:
            raise ValueError("В базе нет модели или примеров.")
        return result
    except ValueError:
        raise
    except Exception as error:
        raise ValueError("Повреждён файл базы Offline 2.") from error


def save(path, doc, limit=LIMIT):
    data = json.dumps(doc, ensure_ascii=False, separators=(",",":"),allow_nan=False).encode()
    if len(data)>limit:
        raise ValueError("Превышен лимит размера файла базы.")
    path.parent.mkdir(parents=True,exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd,"wb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temp,path)
    finally:
        Path(temp).unlink(missing_ok=True)
