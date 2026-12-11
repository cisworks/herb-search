"""한글(HWPX) 문서에 끼워 넣은 OLE 개체(BinData/oleN.ole)에서 화면에 보이는 그림(WMF/EMF)을 꺼낸다.

OLE 개체는 복합 문서(CFB) 형식이고, 마지막으로 그려 둔 모습이 "\\x02OlePres000" 흐름에 메타파일로 들어 있다.
외부 라이브러리 없이(PythonAnywhere 에서도 돌아가게) 필요한 만큼만 읽는다."""
import struct

_FREE, _END = 0xFFFFFFFF, 0xFFFFFFFE


class _Cfb:
    def __init__(self, data):
        if data[:8] != b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
            raise ValueError("복합 문서가 아닙니다")
        self.d = data
        self.ss = 1 << struct.unpack_from("<H", data, 30)[0]
        self.mss = 1 << struct.unpack_from("<H", data, 32)[0]
        n_fat, first_dir, _tx, cutoff, first_mini, n_mini, first_dif, n_dif = struct.unpack_from("<IIIIIIII", data, 44)
        self.cutoff = cutoff
        difat = list(struct.unpack_from("<109I", data, 76))
        sec = first_dif
        for _ in range(n_dif):
            if sec in (_FREE, _END):
                break
            vals = struct.unpack_from("<%dI" % (self.ss // 4), data, self._off(sec))
            difat += list(vals[:-1])
            sec = vals[-1]
        self.fat = []
        for s in difat[:n_fat]:
            if s in (_FREE, _END):
                continue
            self.fat += struct.unpack_from("<%dI" % (self.ss // 4), data, self._off(s))
        self.dir = self._read_dir(first_dir)
        self.mini_fat = []
        if n_mini and first_mini not in (_FREE, _END):
            raw = self._chain_bytes(first_mini)
            self.mini_fat = list(struct.unpack_from("<%dI" % (len(raw) // 4), raw, 0))
        root = self.dir[0]
        self.mini_stream = self._chain_bytes(root["start"], root["size"]) if root["start"] not in (_FREE, _END) else b""

    def _off(self, sec):
        return (sec + 1) * self.ss

    def _chain_bytes(self, start, size=None):
        out, sec, guard = [], start, 0
        while sec not in (_FREE, _END) and guard < len(self.fat) + 8:
            off = self._off(sec)
            out.append(self.d[off : off + self.ss])
            sec = self.fat[sec] if sec < len(self.fat) else _END
            guard += 1
        b = b"".join(out)
        return b if size is None else b[:size]

    def _read_dir(self, first):
        raw = self._chain_bytes(first)
        ents = []
        for i in range(len(raw) // 128):
            e = raw[i * 128 : (i + 1) * 128]
            nlen = struct.unpack_from("<H", e, 64)[0]
            name = e[: max(0, nlen - 2)].decode("utf-16le", errors="ignore")
            typ = e[66]
            start = struct.unpack_from("<I", e, 116)[0]
            size = struct.unpack_from("<Q", e, 120)[0] & 0xFFFFFFFF
            ents.append({"name": name, "type": typ, "start": start, "size": size})
        return ents

    def stream(self, name):
        for e in self.dir:
            if e["type"] == 2 and e["name"] == name:
                if e["size"] < self.cutoff:
                    out, sec, guard = [], e["start"], 0
                    while sec not in (_FREE, _END) and guard < len(self.mini_fat) + 8:
                        out.append(self.mini_stream[sec * self.mss : (sec + 1) * self.mss])
                        sec = self.mini_fat[sec] if sec < len(self.mini_fat) else _END
                        guard += 1
                    return b"".join(out)[: e["size"]]
                return self._chain_bytes(e["start"], e["size"])
        return None

    def names(self):
        return [e["name"] for e in self.dir if e["type"] == 2]


def presentation_metafile(ole_bytes):
    """HWPX 의 BinData/oleN.ole 바이트 -> (메타파일 바이트, 'wmf'|'emf'). 그림이 없으면 None."""
    data = ole_bytes
    k = data.find(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1")
    if k < 0:
        return None
    cfb = _Cfb(data[k:])
    for nm in cfb.names():
        if nm.startswith("\x02OlePres"):
            raw = cfb.stream(nm)
            if not raw:
                continue
            i = raw.find(b" EMF")
            if i >= 40 and raw[i - 40 : i - 36] == b"\x01\x00\x00\x00":
                return raw[i - 40 :], "emf"
            for sig in (b"\xd7\xcd\xc6\x9a", b"\x01\x00\x09\x00\x00\x03", b"\x02\x00\x09\x00\x00\x03"):
                j = raw.find(sig)
                if j >= 0:
                    return raw[j:], "wmf"
    return None
