"""Local dense vectors on this computer, for the pilot: one JSON line of texts in, one JSON line of vectors out.

Uses SentenceTransformer so pooling and dense projection layers (e.g. EmbeddingGemma 2) match the published model.
Started by local-embedder.mjs; needs torch and sentence-transformers.
"""
import base64
import json
import sys

import numpy as np
import torch
from sentence_transformers import SentenceTransformer


def main() -> None:
    model_dir = sys.argv[1]
    device = "cuda" if torch.cuda.is_available() else "cpu"
    dtype = torch.bfloat16 if device == "cuda" and torch.cuda.is_bf16_supported() else (torch.float16 if device == "cuda" else torch.float32)
    model = SentenceTransformer(
        model_dir,
        device=device,
        local_files_only=True,
        model_kwargs={"torch_dtype": dtype},
    )
    dims = int(model.get_sentence_embedding_dimension())
    print(json.dumps({"ready": True, "device": device, "dims": dims}), flush=True)
    for line in sys.stdin:
        texts = json.loads(line)["texts"]
        tokens = sum(len(model.tokenizer.encode(t, truncation=True)) for t in texts)
        if texts:
            vecs = model.encode(
                texts,
                batch_size=32,
                convert_to_numpy=True,
                normalize_embeddings=True,
                show_progress_bar=False,
            ).astype("<f4", copy=False)
            data = vecs.tobytes()
            out_dims = int(vecs.shape[-1])
        else:
            data = b""
            out_dims = dims
        print(json.dumps({"tokens": tokens, "dims": out_dims, "data": base64.b64encode(data).decode()}), flush=True)


if __name__ == "__main__":
    main()
