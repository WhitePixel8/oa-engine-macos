import sys, numpy as np, torch
sys.path.insert(0, r"F:\Cloude code\APP FOR ANALYSE\ai-models\apollo\src")
import look2hear.models
from look2hear.models.apollo import Apollo
ck = r"F:\Cloude code\APP FOR ANALYSE\ai-models\apollo\pytorch_model.bin"
model = look2hear.models.BaseModel.from_pretrain(ck, sr=44100, win=20, feature_dim=256, layer=6).eval()

class Core(torch.nn.Module):
    """Everything between the STFT and the inverse STFT, in real arithmetic (ONNX friendly)."""
    def __init__(self, m):
        super().__init__(); self.m = m
    def forward(self, re, im):                       # (N, 442, T)
        m = self.m; feats = []; est = []; idx = 0; powers = []
        for i in range(m.nband):
            w = m.band_width[i]
            r, q = re[:, idx:idx + w], im[:, idx:idx + w]
            p = ((r * r + q * q).sum(1, keepdim=True) + m.eps).sqrt()
            feats.append(m.BN[i](torch.cat([r / p, q / p, torch.log(p)], 1)))
            idx += w
        f = m.net(torch.stack(feats, 1))
        for i in range(m.nband):
            ri = m.output[i](f[:, i]); n = ri.shape[0]
            est.append(ri.view(n, 2, m.band_width[i], -1))
        e = torch.cat(est, 2)
        return e[:, 0], e[:, 1]

core = Core(model).eval()
win = model.win; hop = model.stride
def stft(x):  # x (N, S)
    s = torch.stft(x, n_fft=win, hop_length=hop, window=torch.hann_window(win), return_complex=True)
    return s.real.contiguous(), s.imag.contiguous()
torch.manual_seed(0)
x = torch.randn(2, 44100 * 3) * 0.1
re, im = stft(x)
with torch.no_grad():
    a = model(x.view(1, 2, -1))
    er, ei = core(re, im)
    b = torch.istft(torch.complex(er, ei), n_fft=win, hop_length=hop, window=torch.hann_window(win), length=x.shape[1]).view(1, 2, -1)
print("core vs full max diff", (a - b).abs().max().item(), "win/hop", win, hop, re.shape)
torch.onnx.export(core, (re, im), r"F:\Cloude code\APP FOR ANALYSE\ai-models\apollo\apollo_core.onnx",
    input_names=["re", "im"], output_names=["out_re", "out_im"], dynamic_axes={"re": {0: "n", 2: "t"}, "im": {0: "n", 2: "t"}, "out_re": {0: "n", 2: "t"}, "out_im": {0: "n", 2: "t"}},
    opset_version=17, dynamo=False)
print("exported")
